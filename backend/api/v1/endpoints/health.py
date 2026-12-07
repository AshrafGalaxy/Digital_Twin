"""
health.py

Deep health check, readiness, and data quarantine endpoints for the digital twin platform (D-11, P3-B).
Monitors database connectivity, dynamic schema table counts, ML model availability, simulation engine readiness,
scenario template registry, active advisory counts, and the ingestion dead-letter quarantine queue.
"""

import asyncio
from pathlib import Path
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import text

from backend.core.config import settings
from backend.core.database import AsyncSessionLocal, check_db_health, get_persistence_info
from backend.ingestion.quarantine import quarantine_manager
from backend.services.rule_engine import REFERENCE_STUDY_AREA_ID, rule_engine
from backend.services.scenario_service import scenario_service

router = APIRouter(tags=["Health"])


class SubsystemHealth(BaseModel):
    database: bool
    databaseBackend: str = "sqlite"
    databaseMode: str = "RESILIENT_SQLITE"
    databaseTablesCount: int = 0
    mlTrafficModel: bool
    mlEnergyModel: bool
    trainedHorizonsSummary: str = "Offline"
    simulationEngine: bool
    scenarioTemplatesCount: int
    activeAdvisoriesCount: int
    quarantinedEventsCount: int = 0
    telemetryStreamerActive: bool = False
    telemetryStreamerPaused: bool = False
    telemetryStreamerTicks: int = 0
    telemetryStreamerLastTickAt: Optional[str] = None
    historyWriteFailuresCount: int = 0
    mqttBrokerHost: str = "127.0.0.1:1883"
    mqttBrokerConnected: bool = False
    schemaCompliancePct: float = 100.0
    activeRoadSegmentsCount: int = 0
    activeSensorsCount: int = 0
    activeLiveFeedsCount: int = 0


class HealthResponse(BaseModel):
    status: str
    environment: str
    version: str
    studyAreaId: Optional[str] = None
    subsystems: SubsystemHealth
    governanceMode: str = "HUMAN_ADVISORY"


class QuarantineRecord(BaseModel):
    id: int
    quarantinedAt: str
    entityId: Optional[str] = None
    entityType: Optional[str] = None
    sourceMode: Optional[str] = None
    observedAt: Optional[str] = None
    rejectionReason: str
    rawPayload: Dict[str, Any]
    validationDetails: Dict[str, Any]


class QuarantineQueueResponse(BaseModel):
    totalQuarantined: int
    reasonsBreakdown: Dict[str, int]
    lastQuarantinedAt: Optional[str] = None
    dataHonestyStatus: str
    records: List[QuarantineRecord]


async def _check_tcp_reachable(host: str, port: int, timeout_sec: float = 0.15) -> bool:
    """Non-blocking probe for external MQTT broker connectivity."""
    try:
        reader_writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout_sec)
        _, writer = reader_writer
        writer.close()
        await writer.wait_closed()
        return True
    except Exception:
        return False


@router.get("/health", response_model=HealthResponse)
async def get_health(
    study_area_id: Optional[str] = Query(default=None, description="Optional active study_area_id filter")
):
    """
    Returns platform readiness and dynamic subsystem diagnostic indicators.
    Queries actual database table counts and corridor asset counts without hardcoded fallbacks.
    """
    db_ok = await check_db_health()

    base_dir = Path(__file__).resolve().parents[4]
    traffic_model_path = base_dir / "artifacts" / "models" / "traffic_xgb_v1.joblib"
    energy_model_path = base_dir / "artifacts" / "models" / "energy_xgb_v1.joblib"

    ml_traffic_ok = traffic_model_path.is_file()
    ml_energy_ok = energy_model_path.is_file()

    horizon_parts: List[str] = []
    if ml_traffic_ok:
        horizon_parts.append("15m Speed")
    if ml_energy_ok:
        horizon_parts.append("60m Load")
    trained_horizons_summary = " / ".join(horizon_parts) if horizon_parts else "No Trained Models"

    target_area = (study_area_id or "").strip() or None
    is_custom_area = bool(target_area and target_area != REFERENCE_STUDY_AREA_ID)

    # Check simulation readiness
    sim_net_path = base_dir / "simulation" / "net" / "viman_nagar.net.xml"
    sim_ok = False if is_custom_area else sim_net_path.is_file()

    persistence_info = get_persistence_info()
    backend_name = persistence_info.get("backend", "sqlite")
    db_mode = "PRIMARY_POSTGRES" if backend_name == "postgresql" else "RESILIENT_SQLITE"

    tables_count = 0
    valid_obs_count = 0
    seg_count = 0
    sensor_count = 0
    live_feeds_count = 0

    if db_ok:
        try:
            async with AsyncSessionLocal() as session:
                if backend_name == "postgresql":
                    tbl_res = await session.execute(
                        text(
                            "SELECT COUNT(*) FROM information_schema.tables "
                            "WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
                        )
                    )
                else:
                    tbl_res = await session.execute(
                        text("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
                    )
                tables_count = int(tbl_res.scalar() or 0)

                if target_area:
                    seg_res = await session.execute(
                        text("SELECT COUNT(*) FROM road_segments WHERE study_area_id = :sa_id"),
                        {"sa_id": target_area},
                    )
                    sns_res = await session.execute(
                        text("SELECT COUNT(*) FROM sensors WHERE study_area_id = :sa_id"),
                        {"sa_id": target_area},
                    )
                    obs_res = await session.execute(
                        text(
                            "SELECT COUNT(*) FROM traffic_observations t "
                            "JOIN road_segments r ON r.id = t.segment_id WHERE r.study_area_id = :sa_id"
                        ),
                        {"sa_id": target_area},
                    )
                    live_res = await session.execute(
                        text(
                            """
                            SELECT COUNT(*) FROM entity_current_state
                            WHERE source_mode = 'LIVE'
                              AND entity_id IN (
                                  SELECT id FROM intersections WHERE study_area_id = :sa_id
                                  UNION SELECT id FROM road_segments WHERE study_area_id = :sa_id
                                  UNION SELECT id FROM sensors WHERE study_area_id = :sa_id
                                  UNION SELECT id FROM building_zones WHERE study_area_id = :sa_id
                              )
                            """
                        ),
                        {"sa_id": target_area},
                    )
                    if is_custom_area:
                        topo_res = await session.execute(
                            text(
                                "SELECT sumo_net_file, is_verified FROM study_area_topologies "
                                "WHERE study_area_id = :sa_id ORDER BY created_at DESC LIMIT 1"
                            ),
                            {"sa_id": target_area},
                        )
                        topo_row = topo_res.fetchone()
                        if topo_row is not None:
                            custom_net = str(topo_row[0]).strip() if topo_row[0] else ""
                            sim_ok = (bool(custom_net) and (base_dir / custom_net).is_file()) or bool(topo_row[1])
                else:
                    seg_res = await session.execute(text("SELECT COUNT(*) FROM road_segments"))
                    sns_res = await session.execute(text("SELECT COUNT(*) FROM sensors"))
                    obs_res = await session.execute(text("SELECT COUNT(*) FROM traffic_observations"))
                    live_res = await session.execute(
                        text("SELECT COUNT(*) FROM entity_current_state WHERE source_mode = 'LIVE'")
                    )

                seg_count = int(seg_res.scalar() or 0)
                sensor_count = int(sns_res.scalar() or 0)
                valid_obs_count = int(obs_res.scalar() or 0)
                live_feeds_count = int(live_res.scalar() or 0)
        except Exception:
            pass

    templates = scenario_service.list_templates()
    advisory_summary = rule_engine.get_summary(study_area_id=target_area)
    quarantine_summary = quarantine_manager.get_quarantine_summary()
    quarantined_total = int(quarantine_summary.get("totalQuarantined", 0))

    is_healthy = db_ok and ml_traffic_ok and ml_energy_ok and sim_ok
    overall_status = "HEALTHY" if is_healthy else "DEGRADED"

    mqtt_host = f"{settings.MQTT_BROKER_HOST}:{settings.MQTT_BROKER_PORT}"
    mqtt_connected = await _check_tcp_reachable(settings.MQTT_BROKER_HOST, int(settings.MQTT_BROKER_PORT))

    total_events = valid_obs_count + quarantined_total
    compliance_pct = round((valid_obs_count / total_events) * 100.0, 2) if total_events > 0 else 100.0

    streamer_status: Dict[str, Any]
    try:
        from backend.ingestion.telemetry_streamer import telemetry_streamer
        streamer_status = dict(telemetry_streamer.get_status())
    except Exception:
        streamer_status = {"isRunning": False, "isPaused": False, "ticksCount": 0, "lastTickAt": None}

    raw_ticks = streamer_status.get("ticksCount", 0)
    raw_last_tick = streamer_status.get("lastTickAt")
    raw_failures = streamer_status.get("historyWriteFailuresCount", 0)

    return HealthResponse(
        status=overall_status,
        environment=settings.ENVIRONMENT,
        version="1.0.0",
        studyAreaId=target_area,
        subsystems=SubsystemHealth(
            database=db_ok,
            databaseBackend=backend_name,
            databaseMode=db_mode,
            databaseTablesCount=tables_count,
            mlTrafficModel=ml_traffic_ok,
            mlEnergyModel=ml_energy_ok,
            trainedHorizonsSummary=trained_horizons_summary,
            simulationEngine=sim_ok,
            scenarioTemplatesCount=len(templates),
            activeAdvisoriesCount=advisory_summary.totalActive,
            quarantinedEventsCount=quarantined_total,
            telemetryStreamerActive=bool(streamer_status.get("isRunning", False)),
            telemetryStreamerPaused=bool(streamer_status.get("isPaused", False)),
            telemetryStreamerTicks=int(raw_ticks) if isinstance(raw_ticks, (int, float)) else 0,
            telemetryStreamerLastTickAt=str(raw_last_tick) if raw_last_tick is not None else None,
            historyWriteFailuresCount=int(raw_failures) if isinstance(raw_failures, (int, float)) else 0,
            mqttBrokerHost=mqtt_host,
            mqttBrokerConnected=mqtt_connected,
            schemaCompliancePct=compliance_pct,
            activeRoadSegmentsCount=seg_count,
            activeSensorsCount=sensor_count,
            activeLiveFeedsCount=live_feeds_count,
        ),
        governanceMode="HUMAN_ADVISORY",
    )


@router.get("/health/quarantine", response_model=QuarantineQueueResponse)
async def get_quarantine_queue(
    limit: int = Query(50, ge=1, le=200, description="Max records to return"),
    offset: int = Query(0, ge=0, description="Offset index"),
    reason: Optional[str] = Query(None, description="Filter by specific rejection reason"),
):
    """
    Returns dead-letter quarantined ingestion records with summary aggregates and reason filtering (P3-B).
    Enforces that rejected events are fully auditable without polluting authoritative twin state.
    """
    summary = quarantine_manager.get_quarantine_summary()
    records = quarantine_manager.get_quarantined_records(limit=limit, offset=offset, reason=reason)

    return QuarantineQueueResponse(
        totalQuarantined=summary["totalQuarantined"],
        reasonsBreakdown=summary["reasonsBreakdown"],
        lastQuarantinedAt=summary["lastQuarantinedAt"],
        dataHonestyStatus=summary["dataHonestyStatus"],
        records=records,
    )
