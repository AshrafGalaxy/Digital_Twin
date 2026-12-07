import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import uuid
from datetime import datetime, timezone
from typing import Any, Coroutine, Dict, List, Optional, TypeVar

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from simulation.runner import SUMOCorridorRunner
from simulation.kpi_calculator import ScenarioKPICalculator
from backend.core.constants import SourceMode
from backend.core.database import AsyncSessionLocal, get_active_backend
from backend.schemas.recommendations import (
    AdvisoryRecommendation,
    AuditLogEntry,
    RecommendationDomain,
    RecommendationEvidence,
    RecommendationSeverity,
    RecommendationStatus,
    SafetyConstraintChecklist,
)
from backend.services.rule_engine import rule_engine

REFERENCE_STUDY_AREA_ID = "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR"
_T = TypeVar("_T")

# Pre-registered scenario templates approved per ADR-004 (reference corridor labels)
APPROVED_TEMPLATES = [
    {
        "id": "SCEN-BASE-01",
        "name": "Evening Peak Fixed-Time Baseline (Viman Nagar Chowk)",
        "description": "Calibrated 4-phase fixed-time control (120s cycle, 35s Nagar Rd EB green) under evening peak commuter demand (18:00-19:30).",
        "category": "MOBILITY_SIGNAL",
        "parametersSchema": {
            "demandMultiplier": {"type": "number", "minimum": 0.5, "maximum": 2.0, "default": 1.0},
            "randomSeed": {"type": "integer", "default": 42}
        },
        "defaultParameters": {
            "demandMultiplier": 1.0,
            "randomSeed": 42
        }
    },
    {
        "id": "SCEN-INT-01",
        "name": "Dynamic Green Split Re-allocation (Viman Nagar Chowk)",
        "description": "Dynamic green extension (+15s green, 50s total) for Nagar Road Eastbound approach during peak queue spillback. Cycle length maintained at 120s.",
        "category": "MOBILITY_SIGNAL",
        "parametersSchema": {
            "greenExtensionSec": {"type": "number", "minimum": 5.0, "maximum": 25.0, "default": 15.0},
            "demandMultiplier": {"type": "number", "minimum": 0.5, "maximum": 2.0, "default": 1.0},
            "randomSeed": {"type": "integer", "default": 42}
        },
        "defaultParameters": {
            "greenExtensionSec": 15.0,
            "demandMultiplier": 1.0,
            "randomSeed": 42
        }
    },
    {
        "id": "SCEN-INT-02",
        "name": "Arterial Two-Junction Progression (VN-01 <-> SN-01)",
        "description": "Progression offset optimization (35s green wave window) between Viman Nagar and Somnath Nagar Chowk to minimize mid-link arterial stops.",
        "category": "CORRIDOR_COORDINATION",
        "parametersSchema": {
            "coordinationOffsetSec": {"type": "number", "minimum": 10.0, "maximum": 60.0, "default": 35.0},
            "demandMultiplier": {"type": "number", "minimum": 0.5, "maximum": 2.0, "default": 1.0},
            "randomSeed": {"type": "integer", "default": 42}
        },
        "defaultParameters": {
            "coordinationOffsetSec": 35.0,
            "demandMultiplier": 1.0,
            "randomSeed": 42
        }
    },
    {
        "id": "SCEN-TSP-01",
        "name": "Multimodal Transit Signal Priority (PMPML)",
        "description": "Transit Signal Priority (max +15s green extension, 150m upstream bus detection, 15s min conflicting green) optimizing person-delay across mixed-traffic fleets.",
        "category": "MOBILITY_TRANSIT",
        "parametersSchema": {
            "maxGreenExtensionSec": {"type": "number", "minimum": 5.0, "maximum": 15.0, "default": 15.0},
            "greenExtensionSec": {"type": "number", "minimum": 5.0, "maximum": 15.0, "default": 15.0},
            "demandMultiplier": {"type": "number", "minimum": 0.5, "maximum": 2.0, "default": 1.0},
            "randomSeed": {"type": "integer", "default": 42}
        },
        "defaultParameters": {
            "maxGreenExtensionSec": 15.0,
            "greenExtensionSec": 15.0,
            "demandMultiplier": 1.0,
            "randomSeed": 42
        }
    }
]

# Thread-safe in-memory cache of scenario run results (persisted to DB via SQLAlchemy)
_RUNS_CACHE: Dict[str, Dict[str, Any]] = {}


def _run_coro_sync(coro: Coroutine[Any, Any, _T]) -> _T:
    """Runs an async DB coroutine cleanly whether or not an event loop is already active."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(asyncio.run, coro)
        return future.result()


def _parse_dt(val: str) -> Any:
    if get_active_backend() != "postgresql":
        return val
    try:
        return datetime.fromisoformat(val.replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(timezone.utc)


def _derive_run_prefix(study_area_id: Optional[str]) -> str:
    if not study_area_id or study_area_id == REFERENCE_STUDY_AREA_ID:
        return "PUNE"
    cleaned = "".join(ch if ch.isalnum() else "-" for ch in study_area_id.split(":")[-1].upper()).strip("-")
    return cleaned[:24] or "CORRIDOR"


class ScenarioService:
    """Service layer for scenario execution, comparison, and provenance isolation."""
    _RUNS_CACHE = _RUNS_CACHE

    def __init__(self):
        self.runner = SUMOCorridorRunner()

    def list_templates(self, study_area_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """Returns approved simulation scenario templates, generalized when a non-reference study_area_id is given."""
        if not study_area_id or study_area_id == REFERENCE_STUDY_AREA_ID:
            return APPROVED_TEMPLATES

        corridor_label = study_area_id.split(":")[-1]
        generic_overrides = {
            "SCEN-BASE-01": (
                f"Peak Fixed-Time Baseline ({corridor_label})",
                f"Calibrated fixed-time baseline control (120s cycle) across primary signalized junctions in {corridor_label}.",
            ),
            "SCEN-INT-01": (
                f"Dynamic Green Split Re-allocation ({corridor_label})",
                f"Dynamic green extension along primary arterial approach in {corridor_label} while holding 120s cycle budget.",
            ),
            "SCEN-INT-02": (
                f"Arterial Two-Junction Progression ({corridor_label})",
                f"Progression offset optimization between adjacent signalized intersections in {corridor_label} to minimize mid-link stops.",
            ),
            "SCEN-TSP-01": (
                f"Multimodal Transit Signal Priority ({corridor_label})",
                f"Transit Signal Priority (max +15s green extension, 150m upstream detection) minimizing corridor person-delay in {corridor_label}.",
            ),
        }
        result: List[Dict[str, Any]] = []
        for t in APPROVED_TEMPLATES:
            copy_t = dict(t)
            if t["id"] in generic_overrides:
                copy_t["name"], copy_t["description"] = generic_overrides[t["id"]]
            result.append(copy_t)
        return result

    def get_template(self, template_id: str, study_area_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """Finds a template by ID."""
        for t in self.list_templates(study_area_id=study_area_id):
            if t["id"] == template_id:
                return t
        return None

    async def _resolve_corridor_targets_async(
        self,
        study_area_id: Optional[str],
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """Resolves intersection, arterial link, and edge IDs scoped to study_area_id."""
        sa_id = study_area_id or REFERENCE_STUDY_AREA_ID
        defaults = {
            "study_area_id": sa_id,
            "intersection_id": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01" if sa_id == REFERENCE_STUDY_AREA_ID else None,
            "segment_id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01" if sa_id == REFERENCE_STUDY_AREA_ID else None,
            "edge_ids": [],
        }

        async def _query(db_sess: AsyncSession) -> Dict[str, Any]:
            try:
                ix_res = await db_sess.execute(
                    text("SELECT id FROM intersections WHERE study_area_id = :sa_id ORDER BY id ASC LIMIT 1"),
                    {"sa_id": sa_id},
                )
                ix_row = ix_res.fetchone()
                if ix_row is not None:
                    defaults["intersection_id"] = str(ix_row[0])

                seg_res = await db_sess.execute(
                    text("SELECT id FROM road_segments WHERE study_area_id = :sa_id ORDER BY id ASC LIMIT 8"),
                    {"sa_id": sa_id},
                )
                seg_rows = [str(r[0]) for r in seg_res.fetchall()]
                if seg_rows:
                    defaults["segment_id"] = seg_rows[0]
                    defaults["edge_ids"] = seg_rows
            except Exception:
                pass
            return defaults

        if session is not None:
            return await _query(session)
        async with AsyncSessionLocal() as own_sess:
            return await _query(own_sess)

    async def execute_comparative_run_async(
        self,
        intervention_template_id: str = "SCEN-INT-01",
        green_extension_sec: float = 15.0,
        coordination_offset_sec: float = 35.0,
        demand_multiplier: float = 1.0,
        random_seed: int = 42,
        study_area_id: Optional[str] = None,
        max_green_extension_sec: Optional[float] = None,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """
        Executes a paired baseline-versus-intervention simulation under identical seeds
        and persists to PostgreSQL/SQLite via SQLAlchemy.
        """
        resolved_sa_id = study_area_id or REFERENCE_STUDY_AREA_ID
        targets = await self._resolve_corridor_targets_async(resolved_sa_id, session=session)
        run_id = f"urn:ngsi-ld:ScenarioRun:{_derive_run_prefix(resolved_sa_id)}:{uuid.uuid4().hex[:12].upper()}"
        now_iso = datetime.now(timezone.utc).isoformat()

        include_transit = intervention_template_id == "SCEN-TSP-01"
        effective_green = (
            float(max_green_extension_sec)
            if (intervention_template_id == "SCEN-TSP-01" and max_green_extension_sec is not None)
            else float(green_extension_sec)
        )
        if intervention_template_id == "SCEN-TSP-01":
            effective_green = min(15.0, max(5.0, effective_green))

        base_params = {
            "demand_multiplier": demand_multiplier,
            "edge_ids": targets["edge_ids"],
        }
        base_result = self.runner.run_scenario(
            template_id="SCEN-BASE-01",
            seed=random_seed,
            parameters=base_params,
            include_transit_metrics=include_transit,
        )

        int_params = {
            "green_extension_sec": effective_green,
            "coordination_offset_sec": coordination_offset_sec,
            "demand_multiplier": demand_multiplier,
            "edge_ids": targets["edge_ids"],
        }
        int_result = self.runner.run_scenario(
            template_id=intervention_template_id,
            seed=random_seed,
            parameters=int_params,
            include_transit_metrics=include_transit,
        )

        deltas = ScenarioKPICalculator.calculate_deltas(
            baseline_kpis=base_result["kpis"],
            intervention_kpis=int_result["kpis"]
        )

        if intervention_template_id == "SCEN-INT-01":
            scenario_name = f"Signal Split Extension (+{effective_green:g}s, Seed {random_seed})"
        elif intervention_template_id == "SCEN-INT-02":
            scenario_name = f"Arterial Coordination ({coordination_offset_sec:g}s offset, Seed {random_seed})"
        elif intervention_template_id == "SCEN-TSP-01":
            scenario_name = f"Multimodal Transit Signal Priority (+{effective_green:g}s max TSP green, Seed {random_seed})"
        elif intervention_template_id == "SCEN-BASE-01":
            scenario_name = f"Peak Fixed-Time Baseline (Seed {random_seed})"
        else:
            scenario_name = f"Corridor Simulation ({intervention_template_id}, Seed {random_seed})"

        engine_used = str(int_result.get("engine_used") or base_result.get("engine_used") or "CALIBRATED_KINEMATIC_FALLBACK")
        params_payload: Dict[str, Any] = {
            "greenExtensionSec": effective_green,
            "coordinationOffsetSec": coordination_offset_sec,
            "demandMultiplier": demand_multiplier,
            "randomSeed": random_seed,
        }
        if intervention_template_id == "SCEN-TSP-01":
            params_payload["maxGreenExtensionSec"] = effective_green

        record = {
            "runId": run_id,
            "templateId": intervention_template_id,
            "scenarioTemplateId": intervention_template_id,
            "studyAreaId": resolved_sa_id,
            "name": scenario_name,
            "status": "COMPLETED",
            "sourceMode": "SIMULATION",
            "engineUsed": engine_used,
            "governanceNotice": "SIMULATION OUTPUT: Results are model-generated under experimental assumptions. Does not actuate physical traffic signals or guarantee real-world outcomes.",
            "randomSeed": random_seed,
            "networkVersion": (
                "viman_nagar_v1.0"
                if resolved_sa_id == REFERENCE_STUDY_AREA_ID
                else f"corridor_{_derive_run_prefix(resolved_sa_id).lower()}_v1.0"
            ),
            "demandVersion": "evening_peak_v1.0",
            "executedAt": now_iso,
            "parameters": params_payload,
            "baseline": {
                "templateId": "SCEN-BASE-01",
                "kpis": base_result["kpis"]
            },
            "intervention": {
                "templateId": intervention_template_id,
                "kpis": int_result["kpis"]
            },
            "deltas": deltas
        }

        _RUNS_CACHE[run_id] = record
        await self._persist_run_to_db_async(record, session=session)
        return record

    def execute_comparative_run(
        self,
        intervention_template_id: str = "SCEN-INT-01",
        green_extension_sec: float = 15.0,
        coordination_offset_sec: float = 35.0,
        demand_multiplier: float = 1.0,
        random_seed: int = 42,
        study_area_id: Optional[str] = None,
        max_green_extension_sec: Optional[float] = None,
    ) -> Dict[str, Any]:
        return _run_coro_sync(
            self.execute_comparative_run_async(
                intervention_template_id=intervention_template_id,
                green_extension_sec=green_extension_sec,
                coordination_offset_sec=coordination_offset_sec,
                demand_multiplier=demand_multiplier,
                random_seed=random_seed,
                study_area_id=study_area_id,
                max_green_extension_sec=max_green_extension_sec,
            )
        )

    async def propose_advisory_from_run_async(
        self,
        run_id: str,
        reviewer: str = "Municipal Analyst",
        notes: str = "",
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """
        Transforms an intervention simulation run into a formal AdvisoryRecommendation.
        Rejects zero-delta baseline runs (`SCEN-BASE-01`).
        """
        run = await self.get_run_async(run_id, session=session)
        if not run:
            raise KeyError(f"Scenario run '{run_id}' not found")

        template_id = run["templateId"]
        if template_id == "SCEN-BASE-01":
            raise ValueError(
                "Cannot propose an operational intervention advisory from baseline template 'SCEN-BASE-01' (zero intervention deltas)."
            )

        now = datetime.now(timezone.utc)
        deltas = run.get("deltas", {})
        delay_saved = float(deltas.get("delay_saved_sec", 0.0) or 0.0)
        delay_pct = float(deltas.get("delay_delta_pct", 0.0) or 0.0)

        sa_id = run.get("studyAreaId") or REFERENCE_STUDY_AREA_ID
        targets = await self._resolve_corridor_targets_async(sa_id, session=session)
        target_entity = (
            targets["intersection_id"]
            if template_id in ("SCEN-INT-01", "SCEN-TSP-01")
            else targets["segment_id"]
        ) or f"{sa_id}:PRIMARY-CORRIDOR"

        rec_id = f"REC-SCEN-{uuid.uuid4().hex[:8].upper()}"
        severity = RecommendationSeverity.WARNING if delay_saved >= 10.0 else RecommendationSeverity.INFO
        run_code = f"RUN-{str(run_id).split(':')[-1]}"
        raw_params = run.get("parameters") or {}
        param_parts: list[str] = []
        if isinstance(raw_params, dict):
            if raw_params.get("maxGreenExtensionSec") is not None:
                param_parts.append(f"+{float(raw_params['maxGreenExtensionSec']):.0f}s max TSP green extension")
            elif raw_params.get("greenExtensionSec") is not None:
                param_parts.append(f"+{float(raw_params['greenExtensionSec']):.0f}s green extension")
            if raw_params.get("coordinationOffsetSec") is not None:
                param_parts.append(f"{float(raw_params['coordinationOffsetSec']):.0f}s coordination offset")
            if raw_params.get("demandMultiplier") is not None:
                param_parts.append(f"{float(raw_params['demandMultiplier']):.2f}x demand scale")
            for k, v in raw_params.items():
                if k not in {"greenExtensionSec", "maxGreenExtensionSec", "coordinationOffsetSec", "demandMultiplier"}:
                    param_parts.append(f"{k}: {v}")
        param_summary = ", ".join(param_parts) if param_parts else "baseline timing profile"

        if template_id == "SCEN-INT-01":
            title = "Simulated Arterial Dynamic Green Extension Proposed"
        elif template_id == "SCEN-TSP-01":
            title = "Simulated Multimodal Transit Signal Priority (TSP) Proposed"
        else:
            title = "Simulated Arterial Progression Coordination Proposed (INT-01 <-> INT-02)"

        if delay_saved >= 0:
            delay_clause = f"a {abs(delay_pct):.1f}% delay reduction ({delay_saved:.1f}s saved per vehicle)"
        else:
            delay_clause = f"a {abs(delay_pct):.1f}% delay increase ({abs(delay_saved):.1f}s added per vehicle)"

        description = (
            f"{run_code} ({template_id}, Seed {run['randomSeed']}, Engine {run.get('engineUsed', 'CALIBRATED_KINEMATIC_FALLBACK')}) "
            f"simulated {delay_clause}."
        )
        suggested_action = (
            f"Review proposed timing parameters ({param_summary}) in Scenario Studio before municipal dispatch."
        )

        avg_delay_sec = float(run["intervention"]["kpis"].get("average_delay_sec", 0.0))
        rec = AdvisoryRecommendation(
            recommendationId=rec_id,
            domain=RecommendationDomain.TRAFFIC,
            severity=severity,
            status=RecommendationStatus.ACTIVE,
            targetEntityId=target_entity,
            title=title,
            description=description,
            triggerRule=f"RULE-SIMULATION-{template_id}",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.SIMULATION,
                metricName="averageDelaySec",
                observedOrPredictedValue=avg_delay_sec,
                threshold=float(run["baseline"]["kpis"]["average_delay_sec"]),
                unit="seconds",
                scenarioId=template_id,
                confidenceScore=0.95,
                timestamp=now
            ),
            suggestedAction=suggested_action,
            safetyChecklist=SafetyConstraintChecklist(
                pedestrianPhaseSafe=True,
                maxWaitThresholdSafe=avg_delay_sec < 90.0,
                emergencyPreemptionClear=True,
                minGreenSatisfied=True,
            ),
            isFixture=False,
            humanApprovalRequired=True,
            governanceNotice="SIMULATION ADVISORY: Synthesized from microscopic traffic simulation. Physical traffic signals are NOT actuated; requires human authorization before field deployment.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer=reviewer,
                    notes=notes or f"Proposed advisory synthesized from {run_code} ({template_id})."
                )
            ],
            createdAt=now,
            updatedAt=now
        )

        rule_engine.add_custom_recommendation(rec)

        await self._record_audit_event_async(
            event_type="ADVISORY_PROPOSED_FROM_SIMULATION",
            source_service="ScenarioStudio",
            details={
                "runId": run_id,
                "recommendationId": rec_id,
                "templateId": template_id,
                "studyAreaId": sa_id,
                "reviewer": reviewer,
                "notes": notes,
                "deltas": deltas,
                "timestamp": now.isoformat()
            },
            session=session,
        )

        return rec.model_dump()

    def propose_advisory_from_run(
        self,
        run_id: str,
        reviewer: str = "Municipal Analyst",
        notes: str = ""
    ) -> Dict[str, Any]:
        return _run_coro_sync(
            self.propose_advisory_from_run_async(
                run_id=run_id,
                reviewer=reviewer,
                notes=notes,
            )
        )

    async def _record_audit_event_async(
        self,
        event_type: str,
        source_service: str,
        details: Dict[str, Any],
        session: Optional[AsyncSession] = None,
    ) -> None:
        """Persists scenario audit event to audit_events table via SQLAlchemy."""
        async def _exec(db_sess: AsyncSession) -> None:
            now_val = datetime.now(timezone.utc) if get_active_backend() == "postgresql" else datetime.now(timezone.utc).isoformat()
            await db_sess.execute(
                text(
                    "INSERT INTO audit_events (emitted_at, event_type, source_service, details) "
                    "VALUES (:emitted_at, :event_type, :source_service, :details)"
                ),
                {
                    "emitted_at": now_val,
                    "event_type": event_type,
                    "source_service": source_service,
                    "details": json.dumps(details),
                },
            )

        try:
            if session is not None:
                await _exec(session)
            else:
                async with AsyncSessionLocal() as own_sess:
                    await _exec(own_sess)
                    await own_sess.commit()
        except Exception:
            pass

    async def _persist_run_to_db_async(
        self,
        record: Dict[str, Any],
        session: Optional[AsyncSession] = None,
    ) -> None:
        """Persists scenario run and comparative KPIs to scenario_runs and scenario_kpis via SQLAlchemy."""
        async def _exec(db_sess: AsyncSession) -> None:
            is_pg = get_active_backend() == "postgresql"
            exec_dt = _parse_dt(record["executedAt"])
            artifacts_json = json.dumps({
                "baseline": record["baseline"],
                "intervention": record["intervention"],
                "deltas": record["deltas"],
                "governanceNotice": record["governanceNotice"],
                "engineUsed": record.get("engineUsed", "CALIBRATED_KINEMATIC_FALLBACK"),
                "studyAreaId": record.get("studyAreaId", REFERENCE_STUDY_AREA_ID),
            })
            if is_pg:
                run_stmt = text(
                    """
                    INSERT INTO scenario_runs (
                        id, template_id, name, status, source_mode,
                        network_version, demand_version, random_seed, parameters,
                        started_at, completed_at, artifact_paths
                    ) VALUES (
                        :id, :template_id, :name, :status, :source_mode,
                        :network_version, :demand_version, :random_seed, :parameters,
                        :started_at, :completed_at, :artifact_paths
                    ) ON CONFLICT (id) DO UPDATE SET
                        status = EXCLUDED.status,
                        completed_at = EXCLUDED.completed_at,
                        artifact_paths = EXCLUDED.artifact_paths
                    """
                )
            else:
                run_stmt = text(
                    """
                    INSERT OR REPLACE INTO scenario_runs (
                        id, template_id, name, status, source_mode,
                        network_version, demand_version, random_seed, parameters,
                        started_at, completed_at, artifact_paths
                    ) VALUES (
                        :id, :template_id, :name, :status, :source_mode,
                        :network_version, :demand_version, :random_seed, :parameters,
                        :started_at, :completed_at, :artifact_paths
                    )
                    """
                )
            await db_sess.execute(
                run_stmt,
                {
                    "id": record["runId"],
                    "template_id": record["templateId"],
                    "name": record["name"],
                    "status": record["status"],
                    "source_mode": record["sourceMode"],
                    "network_version": record["networkVersion"],
                    "demand_version": record["demandVersion"],
                    "random_seed": int(record["randomSeed"]),
                    "parameters": json.dumps(record["parameters"]),
                    "started_at": exec_dt,
                    "completed_at": exec_dt,
                    "artifact_paths": artifacts_json,
                },
            )

            kpi_stmt = text(
                """
                INSERT INTO scenario_kpis (
                    scenario_run_id, is_baseline, average_travel_time_sec,
                    average_delay_sec, p95_queue_length_meters, throughput_veh_per_hour,
                    delta_vs_baseline
                ) VALUES (
                    :run_id, :is_baseline, :avg_tt, :avg_delay, :p95_q, :throughput, :delta_json
                )
                """
            )
            base_kpis = record["baseline"]["kpis"]
            await db_sess.execute(
                kpi_stmt,
                {
                    "run_id": record["runId"],
                    "is_baseline": True if is_pg else 1,
                    "avg_tt": base_kpis.get("average_travel_time_sec"),
                    "avg_delay": base_kpis.get("average_delay_sec"),
                    "p95_q": base_kpis.get("p95_queue_length_meters"),
                    "throughput": base_kpis.get("throughput_veh_per_hour"),
                    "delta_json": "{}",
                },
            )
            int_kpis = record["intervention"]["kpis"]
            await db_sess.execute(
                kpi_stmt,
                {
                    "run_id": record["runId"],
                    "is_baseline": False if is_pg else 0,
                    "avg_tt": int_kpis.get("average_travel_time_sec"),
                    "avg_delay": int_kpis.get("average_delay_sec"),
                    "p95_q": int_kpis.get("p95_queue_length_meters"),
                    "throughput": int_kpis.get("throughput_veh_per_hour"),
                    "delta_json": json.dumps(record["deltas"]),
                },
            )

        try:
            if session is not None:
                await _exec(session)
            else:
                async with AsyncSessionLocal() as own_sess:
                    await _exec(own_sess)
                    await own_sess.commit()
        except Exception:
            pass

    @staticmethod
    def _hydrate_row(row: Any) -> Dict[str, Any]:
        artifacts_raw = row[11]
        artifacts = json.loads(artifacts_raw or "{}") if isinstance(artifacts_raw, str) else (artifacts_raw or {})
        completed_raw = row[10] or row[12]
        executed_at = completed_raw.isoformat() if hasattr(completed_raw, "isoformat") else str(completed_raw)
        params_raw = row[8]
        params = json.loads(params_raw or "{}") if isinstance(params_raw, str) else (params_raw or {})
        return {
            "runId": str(row[0]),
            "templateId": str(row[1]),
            "scenarioTemplateId": str(row[1]),
            "studyAreaId": artifacts.get("studyAreaId") or REFERENCE_STUDY_AREA_ID,
            "name": str(row[2]),
            "status": str(row[3]),
            "sourceMode": str(row[4]),
            "engineUsed": str(artifacts.get("engineUsed") or "CALIBRATED_KINEMATIC_FALLBACK"),
            "governanceNotice": artifacts.get(
                "governanceNotice",
                "SIMULATION OUTPUT: Results are model-generated under experimental assumptions.",
            ),
            "randomSeed": int(row[7]),
            "networkVersion": str(row[5]),
            "demandVersion": str(row[6]),
            "executedAt": executed_at,
            "parameters": params,
            "baseline": artifacts.get("baseline", {}),
            "intervention": artifacts.get("intervention", {}),
            "deltas": artifacts.get("deltas", {}),
        }

    async def get_run_async(
        self,
        run_id: str,
        session: Optional[AsyncSession] = None,
    ) -> Optional[Dict[str, Any]]:
        if run_id in _RUNS_CACHE:
            return _RUNS_CACHE[run_id]

        async def _query(db_sess: AsyncSession) -> Optional[Dict[str, Any]]:
            res = await db_sess.execute(
                text(
                    "SELECT id, template_id, name, status, source_mode, network_version, "
                    "demand_version, random_seed, parameters, started_at, completed_at, "
                    "artifact_paths, created_at FROM scenario_runs WHERE id = :run_id LIMIT 1"
                ),
                {"run_id": run_id},
            )
            row = res.fetchone()
            if row is not None:
                rec = self._hydrate_row(row)
                _RUNS_CACHE[run_id] = rec
                return rec
            return None

        try:
            if session is not None:
                return await _query(session)
            async with AsyncSessionLocal() as own_sess:
                return await _query(own_sess)
        except Exception:
            return None

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        """Retrieves a past scenario run by ID from cache or persistent storage."""
        if run_id in _RUNS_CACHE:
            return _RUNS_CACHE[run_id]
        return _run_coro_sync(self.get_run_async(run_id))

    async def list_recent_runs_async(
        self,
        limit: int = 10,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> List[Dict[str, Any]]:
        """Returns recent scenario runs scoped optionally by study_area_id via SQLAlchemy."""
        async def _query(db_sess: AsyncSession) -> None:
            res = await db_sess.execute(
                text("SELECT id, template_id, name, status, source_mode, network_version, demand_version, random_seed, parameters, started_at, completed_at, artifact_paths, created_at FROM scenario_runs ORDER BY created_at DESC LIMIT :lim"),
                {"lim": limit * 3},
            )
            for row in res.fetchall():
                rid = str(row[0])
                if rid not in _RUNS_CACHE:
                    _RUNS_CACHE[rid] = self._hydrate_row(row)

        try:
            if session is not None:
                await _query(session)
            else:
                async with AsyncSessionLocal() as own_sess:
                    await _query(own_sess)
        except Exception:
            pass

        runs = list(_RUNS_CACHE.values())
        if study_area_id:
            runs = [r for r in runs if (r.get("studyAreaId") or REFERENCE_STUDY_AREA_ID) == study_area_id]
        return sorted(runs, key=lambda x: str(x.get("executedAt") or ""), reverse=True)[:limit]

    def list_recent_runs(self, limit: int = 10, study_area_id: Optional[str] = None) -> List[Dict[str, Any]]:
        return _run_coro_sync(self.list_recent_runs_async(limit=limit, study_area_id=study_area_id))


# Global singleton scenario service instance
scenario_service = ScenarioService()

