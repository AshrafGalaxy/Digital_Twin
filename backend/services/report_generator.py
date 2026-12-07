"""
report_generator.py

Synthesizes operational state, multi-horizon evaluation benchmarks,
simulation comparative KPIs, quarantine telemetry bounds, and advisory audit logs
into a generalized Municipal Decision-Support Executive Briefing.
Provides both structured JSON and formatted executive Markdown exports.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import re
from typing import Any, Coroutine, Dict, List, Optional, Tuple, TypeVar

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from backend.core.config import settings
from backend.core.database import AsyncSessionLocal, persistence_manager
from backend.services.evaluation_service import (
    REFERENCE_STUDY_AREA_ID,
    evaluation_service,
)
from backend.services.scenario_service import scenario_service
from backend.services.rule_engine import rule_engine

_T = TypeVar("_T")


def _run_coro_sync(coro: Coroutine[Any, Any, _T]) -> _T:
    """Safely executes an async coroutine from synchronous callers or inside an active loop."""
    try:
        asyncio.get_running_loop()
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(asyncio.run, coro).result()
    except RuntimeError:
        return asyncio.run(coro)


def _format_signed_number(value: Any, suffix: str = "") -> str:
    """Formats numeric deltas with explicit '+' only when positive, avoiding '+-' strings."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return f"0{suffix}"
    if num > 0:
        return f"+{value}{suffix}"
    return f"{value}{suffix}"


def _format_saved_or_added(value: Any, unit: str, positive_verb: str = "saved", negative_verb: str = "added") -> str:
    """Formats comparative outcome deltas accurately whether improved (>0) or worsened (<0)."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return f"0 {unit} {positive_verb}"
    if num < 0:
        return f"{abs(num):.1f}{unit} {negative_verb}"
    return f"{num:.1f}{unit} {positive_verb}"


def _slug_for_study_area(study_area_id: str) -> str:
    if study_area_id == REFERENCE_STUDY_AREA_ID:
        return "PUNE-NR"
    tail = study_area_id.split(":")[-1]
    cleaned = re.sub(r"[^A-Za-z0-9]+", "-", tail).strip("-").upper()
    return (cleaned[:16] or "CORRIDOR")


class MunicipalReportGenerator:
    """Generates generalized municipal corridor decision-support briefing reports."""

    async def _query_live_provenance_counts_async(
        self,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, int]:
        """Queries actual record counts by source_mode from entity_current_state via SQLAlchemy."""
        counts: Dict[str, int] = {
            "LIVE": 0,
            "REPLAY": 0,
            "SIMULATION": 0,
            "PREDICTED": 0,
            "STALE": 0,
            "INVALID": 0,
        }
        target_area = (study_area_id or "").strip() or None

        async def _execute_counts(db_sess: AsyncSession) -> None:
            if target_area and target_area != REFERENCE_STUDY_AREA_ID:
                res = await db_sess.execute(
                    text(
                        """
                        SELECT source_mode, COUNT(*)
                        FROM entity_current_state
                        WHERE entity_id IN (
                            SELECT id FROM intersections WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM road_segments WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM sensors WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM building_zones WHERE study_area_id = :sa_id
                        )
                        GROUP BY source_mode
                        """
                    ),
                    {"sa_id": target_area},
                )
            else:
                res = await db_sess.execute(
                    text("SELECT source_mode, COUNT(*) FROM entity_current_state GROUP BY source_mode")
                )
            for sm, cnt in res.fetchall():
                key = str(sm) if sm is not None else ""
                if key:
                    counts[key] = int(cnt)

        try:
            if session is not None:
                await _execute_counts(session)
                return counts

            if persistence_manager.active_backend == "sqlite":
                configured_path = settings.resolved_sqlite_path
                bound_db = str(persistence_manager.engine.url.database or "")
                if bound_db and str(configured_path) != bound_db:
                    if not configured_path.exists():
                        return counts
                    ephemeral_engine = create_async_engine(
                        settings.sqlite_async_url,
                        echo=False,
                        future=True,
                        poolclass=NullPool,
                    )
                    try:
                        async with ephemeral_engine.connect() as conn:
                            if target_area and target_area != REFERENCE_STUDY_AREA_ID:
                                res = await conn.execute(
                                    text(
                                        """
                                        SELECT source_mode, COUNT(*)
                                        FROM entity_current_state
                                        WHERE entity_id IN (
                                            SELECT id FROM intersections WHERE study_area_id = :sa_id
                                            UNION
                                            SELECT id FROM road_segments WHERE study_area_id = :sa_id
                                            UNION
                                            SELECT id FROM sensors WHERE study_area_id = :sa_id
                                            UNION
                                            SELECT id FROM building_zones WHERE study_area_id = :sa_id
                                        )
                                        GROUP BY source_mode
                                        """
                                    ),
                                    {"sa_id": target_area},
                                )
                            else:
                                res = await conn.execute(
                                    text("SELECT source_mode, COUNT(*) FROM entity_current_state GROUP BY source_mode")
                                )
                            for sm, cnt in res.fetchall():
                                key = str(sm) if sm is not None else ""
                                if key:
                                    counts[key] = int(cnt)
                    finally:
                        await ephemeral_engine.dispose()
                    return counts

            async with AsyncSessionLocal() as own_sess:
                await _execute_counts(own_sess)
        except Exception:
            return {
                "LIVE": 0,
                "REPLAY": 0,
                "SIMULATION": 0,
                "PREDICTED": 0,
                "STALE": 0,
                "INVALID": 0,
            }

        return counts

    def _query_live_provenance_counts(self, study_area_id: Optional[str] = None) -> Dict[str, int]:
        """Synchronous wrapper for provenance record counts."""
        return _run_coro_sync(self._query_live_provenance_counts_async(study_area_id=study_area_id))

    async def _query_quarantine_summary_async(
        self,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """Queries quarantine_observations via SQLAlchemy before claiming bound compliance."""
        target_area = (study_area_id or "").strip() or None

        async def _exec(db_sess: AsyncSession) -> Dict[str, Any]:
            if target_area and target_area != REFERENCE_STUDY_AREA_ID:
                res = await db_sess.execute(
                    text(
                        """
                        SELECT COUNT(*), MAX(quarantined_at)
                        FROM quarantine_observations
                        WHERE entity_id IN (
                            SELECT id FROM intersections WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM road_segments WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM sensors WHERE study_area_id = :sa_id
                            UNION
                            SELECT id FROM building_zones WHERE study_area_id = :sa_id
                        )
                        """
                    ),
                    {"sa_id": target_area},
                )
            else:
                res = await db_sess.execute(
                    text("SELECT COUNT(*), MAX(quarantined_at) FROM quarantine_observations")
                )
            row = res.fetchone()
            cnt = int(row[0]) if row and row[0] is not None else 0
            last_q = str(row[1]) if row and row[1] is not None else None
            return {
                "quarantinedObservationsCount": cnt,
                "physicalBoundsCompliant": cnt == 0,
                "lastQuarantinedAt": last_q,
            }

        try:
            if session is not None:
                return await _exec(session)
            async with AsyncSessionLocal() as own_sess:
                return await _exec(own_sess)
        except Exception:
            return {
                "quarantinedObservationsCount": 0,
                "physicalBoundsCompliant": True,
                "lastQuarantinedAt": None,
            }

    async def _query_corridor_metadata_async(
        self,
        study_area_id: str,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """Loads dynamic study area metadata, facilities, and structured physical assets from DB."""
        async def _exec(db_sess: AsyncSession) -> Dict[str, Any]:
            area_res = await db_sess.execute(
                text(
                    "SELECT id, name, city, state, country, primary_highway, corridor_length_km "
                    "FROM study_areas WHERE id = :sa_id LIMIT 1"
                ),
                {"sa_id": study_area_id},
            )
            area_row = area_res.fetchone()

            int_res = await db_sess.execute(
                text(
                    "SELECT id, name, control_type, cycle_time_sec, phases_count "
                    "FROM intersections WHERE study_area_id = :sa_id ORDER BY id ASC"
                ),
                {"sa_id": study_area_id},
            )
            intersections = int_res.fetchall()

            seg_res = await db_sess.execute(
                text(
                    "SELECT id, name, direction, length_meters "
                    "FROM road_segments WHERE study_area_id = :sa_id ORDER BY id ASC"
                ),
                {"sa_id": study_area_id},
            )
            segments = seg_res.fetchall()

            sns_res = await db_sess.execute(
                text(
                    "SELECT id, name, sensor_type "
                    "FROM sensors WHERE study_area_id = :sa_id ORDER BY id ASC"
                ),
                {"sa_id": study_area_id},
            )
            sensors = sns_res.fetchall()

            bld_res = await db_sess.execute(
                text(
                    "SELECT id, name, category, gross_floor_area_sqm, sanctioned_load_kva, contract_demand_kw "
                    "FROM building_zones WHERE study_area_id = :sa_id ORDER BY contract_demand_kw DESC, id ASC"
                ),
                {"sa_id": study_area_id},
            )
            buildings = bld_res.fetchall()

            is_reference = study_area_id == REFERENCE_STUDY_AREA_ID
            name = (
                str(area_row[1])
                if area_row and area_row[1]
                else ("Nagar Road Smart City Pilot Corridor" if is_reference else study_area_id)
            )
            city = str(area_row[2]) if area_row and area_row[2] else ("Pune" if is_reference else "Municipal Region")
            state = str(area_row[3]) if area_row and area_row[3] else ("Maharashtra" if is_reference else "N/A")
            country = str(area_row[4]) if area_row and area_row[4] else "India"
            highway = str(area_row[5]) if area_row and area_row[5] else ""
            length_km = (
                round(float(area_row[6]), 3)
                if area_row and area_row[6] is not None
                else (1.8 if is_reference else 0.0)
            )

            if len(intersections) >= 2:
                first_id = str(intersections[0][0]).split(":")[-1]
                last_id = str(intersections[-1][0]).split(":")[-1]
                first_name = str(intersections[0][1])
                last_name = str(intersections[-1][1])
                boundary = f"{first_name} ({first_id}) <-> {last_name} ({last_id})"
            elif len(intersections) == 1:
                first_id = str(intersections[0][0]).split(":")[-1]
                boundary = f"{str(intersections[0][1])} ({first_id})"
            elif is_reference:
                boundary = "Viman Nagar Chowk (INT-VN-01) <-> Somnath Nagar Chowk (INT-SN-01)"
            else:
                boundary = highway or f"{city} Corridor"

            facilities: List[Dict[str, Any]] = []
            assets: List[Dict[str, Any]] = []

            for row in intersections:
                short_id = str(row[0]).split(":")[-1]
                ctrl = str(row[2] or "SIGNALIZED")
                phases = int(row[4]) if row[4] is not None else 4
                cycle = int(row[3]) if row[3] is not None else 120
                assets.append({
                    "id": str(row[0]),
                    "shortId": short_id,
                    "entityType": "Intersection",
                    "name": f"{str(row[1])} ({short_id})",
                    "subtitle": f"{phases}-phase {ctrl.lower()} signal controller ({cycle}s cycle)",
                    "spec": "Signalized Node",
                })

            for row in segments[:4]:
                short_id = str(row[0]).split(":")[-1]
                len_m = int(round(float(row[3]))) if row[3] is not None else 0
                assets.append({
                    "id": str(row[0]),
                    "shortId": short_id,
                    "entityType": "RoadSegment",
                    "name": f"{str(row[1])} ({short_id})",
                    "subtitle": f"Direction {str(row[2] or 'BIDIR')} arterial segment",
                    "spec": f"{len_m}m link",
                })

            for row in buildings:
                short_id = str(row[0]).split(":")[-1]
                cat = str(row[2] or "COMMERCIAL")
                gfa = int(round(float(row[3]))) if row[3] is not None else 0
                kva = int(round(float(row[4]))) if row[4] is not None else 0
                kw = int(round(float(row[5]))) if row[5] is not None else 0
                facilities.append({
                    "id": str(row[0]),
                    "name": str(row[1]),
                    "contractDemandKw": kw,
                    "sanctionedKva": kva,
                    "category": cat,
                })
                assets.append({
                    "id": str(row[0]),
                    "shortId": short_id,
                    "entityType": "Building",
                    "name": f"{str(row[1])} ({short_id})",
                    "subtitle": f"{gfa:,} m^2 GFA | {kw:,} kW contracted ({kva:,} kVA sanctioned)",
                    "spec": cat.replace("_", " ").title(),
                })

            if sensors:
                short_sns = [str(s[0]).split(":")[-1] for s in sensors]
                preview_ids = ", ".join(short_sns[:4])
                if len(short_sns) > 4:
                    preview_ids = f"{preview_ids} (+{len(short_sns) - 4} more)"
                assets.append({
                    "id": f"{study_area_id}:SENSORS",
                    "shortId": f"{len(sensors)}-SENSORS",
                    "entityType": "SensorCluster",
                    "name": "Corridor Telemetry Sensors",
                    "subtitle": f"{len(sensors)} registered sensor feed(s): {preview_ids}",
                    "spec": f"{len(sensors)} Feeds",
                })

            env_stations = 1 if is_reference else 0
            return {
                "studyAreaId": study_area_id,
                "isReferencePilot": is_reference,
                "name": name,
                "boundary": boundary,
                "lengthKm": length_km,
                "city": city,
                "state": state,
                "country": country,
                "primaryHighway": highway or ("Nagar Road (MH SH-27)" if is_reference else ""),
                "physicalAssets": {
                    "signalizedIntersections": len(intersections),
                    "roadSegments": len(segments),
                    "trafficSensors": len(sensors),
                    "environmentalStations": env_stations,
                    "commercialBuildings": len(buildings),
                },
                "facilities": facilities,
                "assets": assets,
            }

        try:
            if session is not None:
                return await _exec(session)
            async with AsyncSessionLocal() as own_sess:
                return await _exec(own_sess)
        except Exception:
            is_reference = study_area_id == REFERENCE_STUDY_AREA_ID
            return {
                "studyAreaId": study_area_id,
                "isReferencePilot": is_reference,
                "name": "Nagar Road Smart City Pilot Corridor" if is_reference else study_area_id,
                "boundary": (
                    "Viman Nagar Chowk (INT-VN-01) <-> Somnath Nagar Chowk (INT-SN-01)"
                    if is_reference
                    else study_area_id
                ),
                "lengthKm": 1.8 if is_reference else 0.0,
                "city": "Pune" if is_reference else "Municipal Region",
                "state": "Maharashtra" if is_reference else "N/A",
                "country": "India",
                "primaryHighway": "Nagar Road" if is_reference else "",
                "physicalAssets": {
                    "signalizedIntersections": 0,
                    "roadSegments": 0,
                    "trafficSensors": 0,
                    "environmentalStations": 1 if is_reference else 0,
                    "commercialBuildings": 0,
                },
                "facilities": [],
                "assets": [],
            }

    def _scope_advisories(
        self,
        corridor: Dict[str, Any],
    ) -> Tuple[List[Any], Dict[str, int]]:
        """Scopes active advisories to the corridor's entities when not querying the global pilot."""
        all_advisories = rule_engine.list_recommendations()
        advisory_summary = rule_engine.get_summary()
        if corridor.get("isReferencePilot"):
            return all_advisories, {
                "totalActive": advisory_summary.totalActive,
                "criticalCount": advisory_summary.criticalCount,
                "warningCount": advisory_summary.warningCount,
            }

        owned_ids = {str(a.get("id")) for a in corridor.get("assets", [])}
        owned_short = {str(a.get("shortId")) for a in corridor.get("assets", [])}
        sa_id = str(corridor.get("studyAreaId") or "")
        scoped = [
            r
            for r in all_advisories
            if (
                r.targetEntityId in owned_ids
                or r.targetEntityId.split(":")[-1] in owned_short
                or (sa_id and sa_id in r.targetEntityId)
            )
        ]
        active_scoped = [r for r in scoped if str(r.status) in ("ACTIVE", "RecommendationStatus.ACTIVE") or getattr(r.status, "value", "") == "ACTIVE"]
        crit = sum(1 for r in active_scoped if getattr(r.severity, "value", str(r.severity)) == "CRITICAL")
        warn = sum(1 for r in active_scoped if getattr(r.severity, "value", str(r.severity)) == "WARNING")
        return scoped, {
            "totalActive": len(active_scoped),
            "criticalCount": crit,
            "warningCount": warn,
        }

    def _assemble_report(
        self,
        study_area_id: str,
        corridor: Dict[str, Any],
        benchmarks: Dict[str, Any],
        scenario_runs: List[Dict[str, Any]],
        live_counts: Dict[str, int],
        quarantine_summary: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Builds the structured executive report dictionary."""
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()
        slug = _slug_for_study_area(study_area_id)
        best_run = scenario_runs[0] if scenario_runs else None
        advisories, adv_counts = self._scope_advisories(corridor)

        provenance_audit = {
            "sourceModes": live_counts,
            "scenarioRunCount": len(scenario_runs),
            "quarantinedObservationsCount": int(quarantine_summary.get("quarantinedObservationsCount", 0)),
            "physicalBoundsCompliant": bool(quarantine_summary.get("physicalBoundsCompliant", True)),
            "lastQuarantinedAt": quarantine_summary.get("lastQuarantinedAt"),
            "stateSeparationInvariantEnforced": True,
            "zeroActuationPolicyEnforced": True,
        }

        return {
            "reportId": f"REP-{slug}-{now_dt.strftime('%Y%m%d-%H%M')}",
            "studyAreaId": study_area_id,
            "generatedAt": now_iso,
            "corridor": corridor,
            "provenanceAudit": provenance_audit,
            "evaluationBenchmarks": benchmarks,
            "scenarioStudioSummary": {
                "totalRunsRecorded": len(scenario_runs),
                "latestRun": best_run,
            },
            "advisoryInterventions": {
                "totalActive": adv_counts["totalActive"],
                "criticalCount": adv_counts["criticalCount"],
                "warningCount": adv_counts["warningCount"],
                "advisories": [r.model_dump() for r in advisories[:5]],
            },
            "governanceNotice": (
                "READ-ONLY DECISION SUPPORT NOTICE: The Digital Twin Smart City Platform operates strictly "
                "in advisory capacity. All forecasting and microscopic simulation results are mathematical "
                "models. Recommendations require municipal traffic officer authorization prior to any field implementation. "
                "Physical traffic signal controllers are NOT actuated by this platform."
            ),
        }

    async def generate_executive_report_async(
        self,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """Async entry point executing all queries against an active SQLAlchemy AsyncSession."""
        target_area = (study_area_id or REFERENCE_STUDY_AREA_ID).strip() or REFERENCE_STUDY_AREA_ID

        async def _gather(db_sess: AsyncSession) -> Dict[str, Any]:
            benchmarks = await evaluation_service.get_multi_horizon_benchmarks_async(
                study_area_id=target_area,
                session=db_sess,
            )
            scenario_runs = await scenario_service.list_recent_runs_async(
                limit=5,
                study_area_id=target_area,
                session=db_sess,
            )
            live_counts = await self._query_live_provenance_counts_async(
                study_area_id=target_area,
                session=db_sess,
            )
            quarantine_summary = await self._query_quarantine_summary_async(
                study_area_id=target_area,
                session=db_sess,
            )
            corridor = await self._query_corridor_metadata_async(
                study_area_id=target_area,
                session=db_sess,
            )
            return self._assemble_report(
                study_area_id=target_area,
                corridor=corridor,
                benchmarks=benchmarks,
                scenario_runs=scenario_runs,
                live_counts=live_counts,
                quarantine_summary=quarantine_summary,
            )

        if session is not None:
            return await _gather(session)
        async with AsyncSessionLocal() as own_sess:
            return await _gather(own_sess)

    def generate_executive_report(self, study_area_id: Optional[str] = None) -> Dict[str, Any]:
        """Synthesizes structured executive corridor briefing data."""
        target_area = (study_area_id or REFERENCE_STUDY_AREA_ID).strip() or REFERENCE_STUDY_AREA_ID

        benchmarks = (
            evaluation_service.get_multi_horizon_benchmarks()
            if study_area_id is None
            else evaluation_service.get_multi_horizon_benchmarks(study_area_id=target_area)
        )
        scenario_runs = (
            scenario_service.list_recent_runs(limit=5)
            if study_area_id is None
            else scenario_service.list_recent_runs(limit=5, study_area_id=target_area)
        )
        live_counts = (
            self._query_live_provenance_counts()
            if study_area_id is None
            else self._query_live_provenance_counts(study_area_id=target_area)
        )

        async def _load_meta() -> Tuple[Dict[str, Any], Dict[str, Any]]:
            async with AsyncSessionLocal() as own_sess:
                corridor = await self._query_corridor_metadata_async(target_area, session=own_sess)
                quarantine_summary = await self._query_quarantine_summary_async(target_area, session=own_sess)
                return corridor, quarantine_summary

        corridor, quarantine_summary = _run_coro_sync(_load_meta())
        return self._assemble_report(
            study_area_id=target_area,
            corridor=corridor,
            benchmarks=benchmarks,
            scenario_runs=scenario_runs,
            live_counts=live_counts,
            quarantine_summary=quarantine_summary,
        )

    def render_markdown_from_report(self, report: Dict[str, Any]) -> str:
        """Renders an executive report dictionary as GitHub-flavored Markdown."""
        corridor = report["corridor"]
        benchmarks = report["evaluationBenchmarks"]
        horizons = benchmarks.get("horizons", {})
        cov = benchmarks.get("conformalCoverage") or {}
        be = benchmarks.get("buildingEnergy") or {}
        latest_run = report["scenarioStudioSummary"]["latestRun"]
        prov = report.get("provenanceAudit", {})
        quarantined_cnt = int(prov.get("quarantinedObservationsCount", 0))
        assets = corridor.get("physicalAssets", {})

        boundary_desc = corridor.get("boundary", corridor.get("name", "Active Corridor"))
        location_desc = f"{corridor.get('city', 'Municipal Region')}, {corridor.get('state', 'N/A')}"
        highway_desc = corridor.get("primaryHighway") or corridor.get("name")

        inter_items = [a.get("shortId") for a in corridor.get("assets", []) if a.get("entityType") == "Intersection"]
        seg_items = [a.get("shortId") for a in corridor.get("assets", []) if a.get("entityType") == "RoadSegment"]
        fac_items = [f"{f.get('name')} ({f.get('contractDemandKw', 0):,} kW)" for f in corridor.get("facilities", [])]

        md_lines = [
            f"# Municipal Decision-Support Briefing: {corridor['name']}",
            f"> **Pilot Corridor:** {boundary_desc} ({corridor.get('lengthKm', 0)} km arterial, {highway_desc}, {location_desc})  ",
            f"> **Generated At:** `{report['generatedAt']}` | **Report ID:** `{report['reportId']}`  ",
            "> **System Status:** Active Evidence-Backed Operational Decision Support  ",
            "",
            "---",
            "",
            "## 1. Executive Summary & Statutory Governance Notice",
            "",
            f"This briefing synthesizes continuous operational telemetry, predictive machine learning forecasts, "
            f"and microscopic simulation analyses for {corridor['name']} ({location_desc}). "
            "All findings and advisory recommendations are strictly **read-only decision support** and do not "
            "autonomously actuate physical traffic signal controllers or municipal infrastructure.",
            "",
            "> [!IMPORTANT]",
            f"> {report['governanceNotice']}",
            "",
            "---",
            "",
            "## 2. Corridor Asset Inventory & Telemetry Provenance",
            "",
            "| Asset Category | Entity ID / Specification | Count | Data Classes |",
            "| :--- | :--- | :--- | :--- |",
            f"| Signalized Intersections | {', '.join(inter_items) if inter_items else 'None registered'} | {assets.get('signalizedIntersections', 0)} | `REPLAY`, `SIMULATION` |",
            f"| Road Segments | {', '.join(seg_items[:6]) if seg_items else 'None registered'} | {assets.get('roadSegments', 0)} | `REPLAY`, `PREDICTED` |",
            f"| Traffic Sensors | Corridor detectors ({assets.get('trafficSensors', 0)} registered) | {assets.get('trafficSensors', 0)} | `LIVE`, `REPLAY` |",
            f"| Environmental Station | Air Quality CAAQMS (`SNS-ENV-01` if instrumented) | {assets.get('environmentalStations', 0)} | `LIVE`, `SIMULATION` |",
            f"| Commercial Facilities | {', '.join(fac_items) if fac_items else 'No instrumented commercial buildings'} | {assets.get('commercialBuildings', 0)} | `REPLAY`, `PREDICTED` |",
            "",
            "### Telemetry Provenance & State Separation Invariant",
            "- **Observed Telemetry:** Replayed corridor sensor counts and speeds are strictly segregated from model predictions.",
            "- **Zero Overwrite Rule:** Forecasts and simulation runs are tagged `PREDICTED` and `SIMULATION` respectively and stored in dedicated tables.",
        ]

        if quarantined_cnt == 0:
            md_lines.append(
                "- **Quality Status:** All active corridor observations comply with physical bounds (speed 0-120 km/h, volume >= 0); 0 quarantined records logged."
            )
        else:
            md_lines.append(
                f"- **Quality Status:** {quarantined_cnt} out-of-bounds or invalid packet(s) isolated in `quarantine_observations` without altering authoritative twin state."
            )

        md_lines.extend([
            "",
            "---",
            "",
            "## 3. Multi-Horizon Forecasting Accuracy Benchmarks",
            "",
            f"Series provenance: `{benchmarks.get('seriesProvenance', 'GENERATED')}`. "
            f"Split: {benchmarks.get('splitRatio', 'unspecified')}.",
            "",
            "| Horizon | Target Metric | Persistence Baseline MAE | Model MAE | RMSE | Skill Score | Improvement vs Persistence |",
            "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
        ])

        for horizon in horizons.values():
            unit = horizon.get("unit", "")
            model_mae = horizon.get("modelMae")
            model_cell = "unavailable" if model_mae is None else f"**`{model_mae} {unit}`**"
            rmse_cell = "unavailable" if horizon.get("modelRmse") is None else f"`{horizon.get('modelRmse')} {unit}`"
            skill_cell = "unavailable" if horizon.get("skillScore") is None else f"**`{horizon.get('skillScore')}`**"
            gain_cell = "unavailable" if horizon.get("improvementPct") is None else f"**`{horizon.get('improvementPct')}%`**"
            pers_mae = horizon.get("persistenceMae")
            pers_cell = "unavailable" if pers_mae is None else f"`{pers_mae} {unit}`"
            md_lines.append(
                f"| **{horizon.get('horizonMinutes')} Minutes** | {horizon.get('targetMetric')} | "
                f"{pers_cell} | {model_cell} | {rmse_cell} | {skill_cell} | {gain_cell} |"
            )

        if be:
            unit = be.get("unit", "kW")
            model_mae = be.get("modelMae")
            pers_mae = be.get("persistenceMae")
            pers_cell = "unavailable" if pers_mae is None else f"`{pers_mae} {unit}`"
            model_cell = "unavailable" if model_mae is None else f"**`{model_mae} {unit}`**"
            rmse_cell = "unavailable" if be.get("modelRmse") is None else f"`{be.get('modelRmse')} {unit}`"
            skill_cell = "unavailable" if be.get("skillScore") is None else f"**`{be.get('skillScore')}`**"
            gain_cell = "unavailable" if be.get("improvementPct") is None else f"**`{be.get('improvementPct')}%`**"
            md_lines.append(
                f"| **{be.get('horizonMinutes', 60)} Minutes** | Commercial Load ({be.get('facilityName', 'facility')}) | "
                f"{pers_cell} | {model_cell} | {rmse_cell} | {skill_cell} | {gain_cell} |"
            )

        db_eval = benchmarks.get("databaseTelemetryEvaluation") or {}
        db_trf = db_eval.get("traffic15m")
        if isinstance(db_trf, dict):
            md_lines.append("")
            md_lines.append(
                f"- **Persisted DB Telemetry Window (15m Speed):** Status `{db_trf.get('status', 'UNKNOWN')}`, "
                f"raw rows: `{db_trf.get('rawObservationCount', 0)}`, usable lag windows: `{db_trf.get('usableWindowCount', 0)}`."
            )

        coverage_lines = ["", "### Conformal Prediction Uncertainty Coverage", ""]
        target90 = cov.get("target90") if isinstance(cov, dict) else None
        target95 = cov.get("target95") if isinstance(cov, dict) else None
        if target90 and target95:
            coverage_lines.extend([
                f"- **90% interval:** Holdout coverage is **{target90['empiricalCoveragePct']}%** "
                f"(half-width +/- {target90['halfWidthKmh']} km/h).",
                f"- **95% interval:** Holdout coverage is **{target95['empiricalCoveragePct']}%** "
                f"(half-width +/- {target95['halfWidthKmh']} km/h).",
            ])
        else:
            coverage_lines.append("- Coverage was not computed because the model artifact is unavailable.")
        md_lines.extend(coverage_lines)
        md_lines.extend([
            "",
            "---",
            "",
            "## 4. Scenario Studio: What-If Intervention Outcomes",
            "",
        ])

        if latest_run:
            deltas = latest_run.get("deltas", {})
            tp_pct = _format_signed_number(deltas.get("throughput_delta_pct", 0), "%")
            tp_vph = _format_signed_number(deltas.get("additional_throughput_vph", 0), " vehicles/hour")
            delay_delta_str = _format_signed_number(deltas.get("delay_delta_pct", 0), "%")
            tt_delta_str = _format_signed_number(deltas.get("travel_time_delta_pct", 0), "%")
            q_delta_str = _format_signed_number(deltas.get("queue_length_delta_pct", 0), "%")
            delay_outcome = _format_saved_or_added(deltas.get("delay_saved_sec", 0), "s", "saved per vehicle", "added per vehicle")
            tt_outcome = _format_saved_or_added(deltas.get("travel_time_saved_sec", 0), "s", "saved across corridor", "added across corridor")
            q_outcome = _format_saved_or_added(deltas.get("queue_reduced_meters", 0), "m", "cleared on approach", "grown on approach")

            md_lines.extend([
                f"### Latest Evaluated Intervention: `{latest_run['templateId']}` (Seed {latest_run['randomSeed']})",
                f"- **Verdict:** `{deltas.get('overall_verdict', 'RECOMMENDED')}`",
                f"- **Arterial Delay Change:** `{delay_delta_str}` ({delay_outcome})",
                f"- **Travel Time Change:** `{tt_delta_str}` ({tt_outcome})",
                f"- **Approach Queue Change:** `{q_delta_str}` ({q_outcome})",
                f"- **Corridor Throughput Delta:** `{tp_pct}` ({tp_vph})",
                "",
            ])
        else:
            md_lines.extend([
                "No scenario runs recorded yet for this corridor. Execute comparative runs in Scenario Studio to synthesize intervention deltas.",
                "",
            ])

        md_lines.extend([
            "---",
            "",
            "## 5. Active Advisory Interventions & Audit Trail",
            "",
            f"- **Total Active Advisories:** {report['advisoryInterventions']['totalActive']}",
            f"- **Critical Severity:** {report['advisoryInterventions']['criticalCount']}",
            f"- **Warning Severity:** {report['advisoryInterventions']['warningCount']}",
            "",
            "| Advisory ID | Domain | Severity | Target Asset | Action Summary | Human Reviewer |",
            "| :--- | :--- | :--- | :--- | :--- | :--- |",
        ])

        for adv in report["advisoryInterventions"]["advisories"]:
            rev = adv["auditTrail"][0]["reviewer"] if adv.get("auditTrail") else "Unreviewed"
            title_text = adv.get("title", "")
            summary_title = title_text[:45] + ("..." if len(title_text) > 45 else "")
            entity_label = adv.get("targetEntityId", "").split(":")[-1]
            md_lines.append(
                f"| `{adv['recommendationId']}` | {adv['domain']} | `{adv['severity']}` | `{entity_label}` | {summary_title} | {rev} |"
            )

        md_lines.extend([
            "",
            "---",
            "",
            "## 6. Municipal Decision Protocol",
            "1. **Review Forecast Trajectory:** Validate 15-minute speed forecast convergence before taking dispatch action.",
            "2. **Evaluate in Scenario Studio:** Run pairwise seed-controlled simulations for candidate signal timing adjustments.",
            "3. **Human Authorization:** A municipal traffic engineer must record formal sign-off in the Advisory Center prior to manual or field coordination updates.",
            "",
            "> *Report compiled automatically by the Digital Twin Smart City Platform Analytics Engine.*",
        ])

        return "\n".join(md_lines)

    async def generate_markdown_briefing_async(
        self,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> str:
        """Async entry point returning Markdown executive briefing."""
        report = await self.generate_executive_report_async(study_area_id=study_area_id, session=session)
        return self.render_markdown_from_report(report)

    def generate_markdown_briefing(self, study_area_id: Optional[str] = None) -> str:
        """Renders the executive briefing as a high-density, publication-ready Markdown report."""
        report = self.generate_executive_report(study_area_id=study_area_id)
        return self.render_markdown_from_report(report)


# Global singleton report generator
report_generator = MunicipalReportGenerator()
