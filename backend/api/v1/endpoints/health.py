"""
health.py

Deep health check, readiness, and data quarantine endpoints for the digital twin platform (D-11, P3-B).
Monitors database connectivity, ML model availability, simulation engine readiness,
scenario template registry, active advisory counts, and the ingestion dead-letter quarantine queue.
"""

import asyncio
from pathlib import Path
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Query
from pydantic import BaseModel

from backend.core.config import settings
from backend.core.database import AsyncSessionLocal, check_db_health, get_active_backend, get_persistence_info
from backend.ingestion.quarantine import quarantine_manager

from backend.services.rule_engine import rule_engine
from backend.services.scenario_service import scenario_service
from sqlalchemy import text

router = APIRouter(tags=["Health"])


class SubsystemHealth(BaseModel):
    database: bool
    databaseBackend: str = "sqlite"
    databaseMode: str = "RESILIENT_SQLITE"
    databaseTablesCount: int = 29
    mlTrafficModel: bool
    mlEnergyModel: bool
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
    activeRoadSegmentsCount: int = 10
    activeSensorsCount: int = 10


class HealthResponse(BaseModel):
    status: str
    environment: str
    version: str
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
async def get_health():
    """
    Returns platform readiness and detailed subsystem diagnostic indicators.
    """
    db_ok = await check_db_health()

    # Check ML model files relative to project root
    base_dir = Path(__file__).resolve().parents[4]
    traffic_model_path = base_dir / "artifacts" / "models" / "traffic_xgb_v1.joblib"
    energy_model_path = base_dir / "artifacts" / "models" / "energy_xgb_v1.joblib"

    ml_traffic_ok = traffic_model_path.is_file()
    ml_energy_ok = energy_model_path.is_file()

    # Check simulation engine
    sim_net_path = base_dir / "simulation" / "net" / "viman_nagar.net.xml"
    sim_ok = sim_net_path.is_file()

    # Count scenario templates and advisories
    templates = scenario_service.list_templates()
    advisory_summary = rule_engine.get_summary()
    quarantine_summary = quarantine_manager.get_quarantine_summary()
    quarantined_total = int(quarantine_summary.get("totalQuarantined", 0))

    # Platform is HEALTHY if core components are available, DEGRADED if DB or models are offline
    is_healthy = db_ok and ml_traffic_ok and ml_energy_ok and sim_ok
    overall_status = "HEALTHY" if is_healthy else "DEGRADED"

    persistence_info = get_persistence_info()
    backend_name = persistence_info.get("backend", "sqlite")
    db_mode = "PRIMARY_POSTGRES" if backend_name == "postgresql" else "RESILIENT_SQLITE"

    mqtt_host = f"{settings.MQTT_BROKER_HOST}:{settings.MQTT_BROKER_PORT}"
    mqtt_connected = await _check_tcp_reachable(settings.MQTT_BROKER_HOST, int(settings.MQTT_BROKER_PORT))

    valid_obs_count = 0
    if db_ok:
        try:
            async with AsyncSessionLocal() as session:
                res = await session.execute(text("SELECT COUNT(*) FROM traffic_observations"))
                valid_obs_count = int(res.scalar() or 0)
        except Exception:
            valid_obs_count = 0

    total_events = valid_obs_count + quarantined_total
    compliance_pct = round((valid_obs_count / total_events) * 100.0, 2) if total_events > 0 else 100.0

    streamer_status: Dict[str, Any]
    try:
        from backend.ingestion.telemetry_streamer import CORRIDOR_SEGMENTS, SENSOR_STATIONS, telemetry_streamer
        streamer_status = dict(telemetry_streamer.get_status())
        seg_count = len(CORRIDOR_SEGMENTS)
        sensor_count = len(SENSOR_STATIONS)
    except Exception:
        streamer_status = {"isRunning": False, "isPaused": False, "ticksCount": 0, "lastTickAt": None}
        seg_count = 10
        sensor_count = 10

    raw_ticks = streamer_status.get("ticksCount", 0)
    raw_last_tick = streamer_status.get("lastTickAt")
    raw_failures = streamer_status.get("historyWriteFailuresCount", 0)

    return HealthResponse(
        status=overall_status,
        environment=settings.ENVIRONMENT,
        version="1.0.0",
        subsystems=SubsystemHealth(
            database=db_ok,
            databaseBackend=backend_name,
            databaseMode=db_mode,
            databaseTablesCount=29,
            mlTrafficModel=ml_traffic_ok,
            mlEnergyModel=ml_energy_ok,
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
        ),
        governanceMode="HUMAN_ADVISORY"
    )


@router.get("/health/quarantine", response_model=QuarantineQueueResponse)
async def get_quarantine_queue(
    limit: int = Query(50, ge=1, le=200, description="Max records to return"),
    offset: int = Query(0, ge=0, description="Offset index"),
    reason: Optional[str] = Query(None, description="Filter by specific rejection reason")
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
        records=records
    )
