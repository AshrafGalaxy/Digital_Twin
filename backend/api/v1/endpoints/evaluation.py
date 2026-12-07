"""
evaluation.py

API router endpoints for multi-horizon forecast evaluation benchmarks,
executive municipal decision-support reporting, and reproducible corridor bundles.
"""

import json
import re
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.database import get_db_session
from backend.services.evaluation_service import (
    REFERENCE_STUDY_AREA_ID,
    evaluation_service,
)
from backend.services.report_generator import report_generator
from backend.services.scenario_service import scenario_service
from backend.services.spatial_registry_service import spatial_service
from backend.services.study_area_onboarding import study_area_onboarding_service

router = APIRouter(tags=["Evaluation, Reports & Exports"])


def _safe_filename_slug(study_area_id: Optional[str]) -> str:
    if not study_area_id or study_area_id == REFERENCE_STUDY_AREA_ID:
        return "nagar_road_pilot_briefing"
    tail = study_area_id.split(":")[-1]
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", tail).strip("_").lower()
    return f"{cleaned or 'corridor'}_executive_briefing"


async def _fetch_audit_logs_for_bundle(
    session: AsyncSession,
    study_area_id: str,
    owned_entity_ids: Optional[set[str]] = None,
    limit: int = 100,
) -> List[Dict[str, Any]]:
    """Queries persistent advisory audit logs via SQLAlchemy AsyncSession."""
    try:
        res = await session.execute(
            text(
                """
                SELECT audit_id, recommendation_id, target_entity_id, action_type,
                       previous_status, new_status, authorized_by, badge_id, shift_id,
                       justification_notes, dispatch_order_id, dispatch_payload_json,
                       tamper_evident_hash, created_at
                FROM advisory_audit_log
                ORDER BY created_at DESC
                LIMIT :limit
                """
            ),
            {"limit": limit},
        )
        rows = res.fetchall()
    except Exception:
        return []

    logs: List[Dict[str, Any]] = []
    is_custom = study_area_id != REFERENCE_STUDY_AREA_ID
    for r in rows:
        target_eid = str(r[2]) if r[2] is not None else ""
        if is_custom and owned_entity_ids is not None:
            short_eid = target_eid.split(":")[-1]
            if (
                target_eid not in owned_entity_ids
                and short_eid not in owned_entity_ids
                and study_area_id not in target_eid
            ):
                continue

        payload_raw = r[11]
        if isinstance(payload_raw, str):
            try:
                payload = json.loads(payload_raw)
            except Exception:
                payload = {}
        elif isinstance(payload_raw, dict):
            payload = payload_raw
        else:
            payload = {}

        logs.append({
            "auditId": str(r[0]),
            "recommendationId": str(r[1]),
            "targetEntityId": target_eid,
            "actionType": str(r[3]),
            "previousStatus": str(r[4]) if r[4] is not None else None,
            "newStatus": str(r[5]),
            "authorizedBy": str(r[6]),
            "badgeId": str(r[7]) if r[7] is not None else None,
            "shiftId": str(r[8]) if r[8] is not None else None,
            "justificationNotes": str(r[9]) if r[9] is not None else None,
            "dispatchOrderId": str(r[10]) if r[10] is not None else None,
            "dispatchPayload": payload,
            "tamperEvidentHash": str(r[12]) if r[12] is not None else None,
            "createdAt": str(r[13]) if r[13] is not None else None,
        })
    return logs


@router.get("/analytics/evaluation/benchmarks")
async def get_evaluation_benchmarks(
    recompute: bool = False,
    study_area_id: Optional[str] = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
) -> Dict[str, Any]:
    """
    Returns forecasting benchmarks for horizons a saved model was trained to predict,
    alongside persisted database telemetry evaluation scoped by study_area_id.
    """
    return await evaluation_service.get_multi_horizon_benchmarks_async(
        force_recompute=recompute,
        study_area_id=study_area_id,
        session=session,
    )


@router.get("/reports/executive-summary")
async def get_executive_report_json(
    study_area_id: Optional[str] = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
) -> Dict[str, Any]:
    """
    Synthesizes the complete municipal executive decision-support briefing
    including asset inventory, telemetry provenance audit, accuracy benchmarks,
    and scenario evaluation deltas in structured JSON.
    """
    return await report_generator.generate_executive_report_async(
        study_area_id=study_area_id,
        session=session,
    )


@router.get("/reports/executive-summary/markdown")
async def get_executive_report_markdown(
    study_area_id: Optional[str] = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """
    Returns the publication-ready executive municipal decision-support briefing
    in GitHub-flavored Markdown.
    """
    md_text = await report_generator.generate_markdown_briefing_async(
        study_area_id=study_area_id,
        session=session,
    )
    filename = _safe_filename_slug(study_area_id)
    return Response(
        content=md_text,
        media_type="text/markdown",
        headers={"Content-Disposition": f'attachment; filename="{filename}.md"'},
    )


@router.get("/export/corridor-bundle")
async def export_corridor_bundle(
    study_area_id: Optional[str] = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
) -> Dict[str, Any]:
    """
    Packages a reproducible bundle for academic or municipal peer review:
    canonical 3D GeoJSON assets, multi-horizon benchmarks, recent scenario runs,
    and persistent advisory audit logs.
    """
    target_area = (study_area_id or REFERENCE_STUDY_AREA_ID).strip() or REFERENCE_STUDY_AREA_ID
    report = await report_generator.generate_executive_report_async(
        study_area_id=target_area,
        session=session,
    )
    recent_runs = await scenario_service.list_recent_runs_async(
        limit=10,
        study_area_id=target_area,
        session=session,
    )

    if target_area == REFERENCE_STUDY_AREA_ID:
        catalog = spatial_service.get_catalog_dict()
        corridor_metadata = catalog.get("studyArea", report["corridor"])
        geojson_assets = spatial_service.get_corridor_3d_geojson()
    else:
        corridor_metadata = report["corridor"]
        topo = await study_area_onboarding_service.get_topology(target_area)
        if topo and isinstance(topo.get("networkGeojson"), dict):
            geojson_assets = topo["networkGeojson"]
        else:
            geojson_assets = {
                "type": "FeatureCollection",
                "metadata": {"studyAreaId": target_area, "totalFeatures": 0},
                "features": [],
            }

    owned_ids: set[str] = set()
    for asset in report["corridor"].get("assets", []):
        if asset.get("id"):
            owned_ids.add(str(asset["id"]))
        if asset.get("shortId"):
            owned_ids.add(str(asset["shortId"]))

    audit_logs = await _fetch_audit_logs_for_bundle(
        session=session,
        study_area_id=target_area,
        owned_entity_ids=owned_ids,
    )

    return {
        "corridorBundleVersion": "1.0.0",
        "studyAreaId": target_area,
        "exportedAt": report["generatedAt"],
        "corridorMetadata": corridor_metadata,
        "geoJsonAssets": geojson_assets,
        "evaluationBenchmarks": report["evaluationBenchmarks"],
        "scenarioRuns": recent_runs,
        "auditLogs": audit_logs,
        "provenanceAudit": report["provenanceAudit"],
        "governanceNotice": report["governanceNotice"],
    }
