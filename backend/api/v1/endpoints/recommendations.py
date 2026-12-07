"""
recommendations.py

REST API endpoints for Advisory Decision Support, Cryptographic Dispatch Authorization,
and Governance Review Workflow (D-10, TASK-10).
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional, Set
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.api.v1.endpoints.auth import bind_dual_control, require_operational_officer
from backend.core.database import get_db_session
from backend.schemas.recommendations import (
    AdvisoryAuditLogRecord,
    AdvisoryRecommendation,
    AdvisorySummary,
    AuthorizeAdvisoryRequest,
    DispatchWorkOrder,
    OfficerCredentials,
    RecommendationDomain,
    RecommendationStatus,
    ReviewRecommendationRequest,
)
from backend.services.rule_engine import (
    REFERENCE_STUDY_AREA_ID,
    SafetyBoundRejected,
    rule_engine,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/recommendations", tags=["Recommendations"])


async def _owned_entity_ids_for_study_area(
    study_area_id: Optional[str],
    session: AsyncSession,
) -> Optional[Set[str]]:
    """Resolves entity identifiers owned by a study_area_id for advisory and audit scoping."""
    if not study_area_id or study_area_id == REFERENCE_STUDY_AREA_ID:
        return None
    owned: Set[str] = set()
    try:
        res = await session.execute(
            text(
                """
                SELECT id FROM intersections WHERE study_area_id = :sa_id
                UNION
                SELECT id FROM road_segments WHERE study_area_id = :sa_id
                UNION
                SELECT id FROM sensors WHERE study_area_id = :sa_id
                UNION
                SELECT id FROM building_zones WHERE study_area_id = :sa_id
                """
            ),
            {"sa_id": study_area_id},
        )
        for row in res.fetchall():
            if row[0]:
                full_id = str(row[0])
                owned.add(full_id)
                owned.add(full_id.split(":")[-1])
    except Exception:
        pass
    return owned


@router.get("", response_model=List[AdvisoryRecommendation])
async def list_recommendations(
    domain: Optional[RecommendationDomain] = Query(None, description="Filter by domain: TRAFFIC, ENERGY, ENVIRONMENT"),
    status: Optional[RecommendationStatus] = Query(None, description="Filter by review status: ACTIVE, UNDER_REVIEW, ACKNOWLEDGED, DISMISSED"),
    study_area_id: Optional[str] = Query(None, description="Scope recommendations to active study_area_id"),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Lists all advisory recommendations with optional domain, review status, and study_area_id filters.
    """
    await rule_engine.reload_persisted_state(session=session)
    owned_ids = await _owned_entity_ids_for_study_area(study_area_id, session)
    return rule_engine.list_recommendations(
        domain=domain,
        status=status,
        allowed_entity_ids=owned_ids,
        study_area_id=study_area_id,
    )


@router.get("/summary", response_model=AdvisorySummary)
async def get_advisory_summary(
    study_area_id: Optional[str] = Query(None, description="Scope advisory summary to active study_area_id"),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Returns aggregated metrics on active recommendations by domain and severity.
    """
    await rule_engine.reload_persisted_state(session=session)
    owned_ids = await _owned_entity_ids_for_study_area(study_area_id, session)
    return rule_engine.get_summary(allowed_entity_ids=owned_ids, study_area_id=study_area_id)


@router.get("/audit/logs", response_model=List[AdvisoryAuditLogRecord])
async def list_advisory_audit_logs(
    limit: int = Query(50, ge=1, le=200, description="Max audit log entries to return"),
    study_area_id: Optional[str] = Query(None, description="Scope audit logs to active study_area_id"),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Returns persistent audit records from advisory_audit_log table in reverse chronological order.
    """
    owned_ids = await _owned_entity_ids_for_study_area(study_area_id, session)
    is_custom_scope = bool(study_area_id and study_area_id != REFERENCE_STUDY_AREA_ID)
    try:
        res = await session.execute(
            text("""
                SELECT id, audit_id, recommendation_id, target_entity_id, action_type,
                       previous_status, new_status, authorized_by, badge_id, shift_id,
                       justification_notes, dispatch_order_id, dispatch_payload_json,
                       tamper_evident_hash, created_at
                FROM advisory_audit_log
                ORDER BY created_at DESC
                LIMIT :limit
            """),
            {"limit": limit * 3 if is_custom_scope else limit},
        )
        rows = res.fetchall()
        records: List[AdvisoryAuditLogRecord] = []
        for r in rows:
            target_eid = str(r[3] or "")
            if is_custom_scope and owned_ids is not None:
                short_eid = target_eid.split(":")[-1]
                if (
                    target_eid not in owned_ids
                    and short_eid not in owned_ids
                    and (study_area_id not in target_eid)
                ):
                    continue

            payload = r[12]
            if isinstance(payload, str):
                try:
                    payload = json.loads(payload)
                except Exception:
                    payload = {}
            elif not isinstance(payload, dict):
                payload = {}

            created_val = r[14]
            if isinstance(created_val, str):
                try:
                    created_dt = datetime.fromisoformat(created_val)
                except Exception:
                    created_dt = datetime.now(timezone.utc)
            elif isinstance(created_val, datetime):
                created_dt = created_val
            else:
                created_dt = datetime.now(timezone.utc)

            records.append(
                AdvisoryAuditLogRecord(
                    id=r[0],
                    auditId=r[1],
                    recommendationId=r[2],
                    targetEntityId=r[3],
                    actionType=r[4],
                    previousStatus=r[5],
                    newStatus=r[6],
                    authorizedBy=r[7],
                    badgeId=r[8],
                    shiftId=r[9],
                    justificationNotes=r[10],
                    dispatchOrderId=r[11],
                    dispatchPayloadJson=payload,
                    tamperEvidentHash=r[13],
                    createdAt=created_dt,
                )
            )
            if len(records) >= limit:
                break
        return records
    except Exception as e:
        logger.warning(f"Could not query advisory_audit_log table: {e}")
        return []


@router.post("/evaluate", response_model=List[AdvisoryRecommendation])
async def trigger_rule_evaluation(
    study_area_id: Optional[str] = Query(None, description="Target study_area_id to evaluate"),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Triggers an immediate re-evaluation of corridor state and active forecasts
    against deterministic rules to refresh recommendations.
    """
    owned_ids = await _owned_entity_ids_for_study_area(study_area_id, session)
    return await rule_engine.evaluate_rules_async(
        study_area_id=study_area_id,
        allowed_entity_ids=owned_ids,
        session=session,
    )


@router.get("/{rec_id}", response_model=AdvisoryRecommendation)
async def get_recommendation_detail(
    rec_id: str,
    session: AsyncSession = Depends(get_db_session),
):
    """
    Retrieves a single advisory recommendation with complete evidence and audit history.
    """
    await rule_engine.reload_persisted_state(session=session, target_rec_id=rec_id)
    rec = rule_engine.get_recommendation(rec_id)
    if not rec:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Advisory recommendation '{rec_id}' not found.",
        )
    return rec


@router.post("/{rec_id}/review", response_model=AdvisoryRecommendation)
async def review_recommendation(
    rec_id: str,
    request: ReviewRecommendationRequest,
    session: AsyncSession = Depends(get_db_session),
    officer: Dict[str, Any] = Depends(require_operational_officer),
):
    """
    Executes a human governance review transition (UNDER_REVIEW, ACKNOWLEDGED, DISMISSED)
    without issuing a Municipal Dispatch Order. Persists dossier state via AsyncSession.
    """
    reviewer = str(officer.get("sub") or "").strip()
    if not reviewer:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please provide a valid Bearer session token.",
        )
    await rule_engine.reload_persisted_state(session=session, target_rec_id=rec_id)
    updated_rec = rule_engine.review_recommendation(
        rec_id=rec_id,
        new_status=request.newStatus,
        reviewer=reviewer,
        notes=request.notes,
        persist=False,
    )
    if not updated_rec:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Advisory recommendation '{rec_id}' not found.",
        )
    await rule_engine.persist_recommendation_to_db_async(updated_rec, session=session)
    return updated_rec


@router.post("/{rec_id}/authorize", response_model=DispatchWorkOrder)
async def authorize_advisory(
    rec_id: str,
    request: AuthorizeAdvisoryRequest,
    session: AsyncSession = Depends(get_db_session),
    officer: Dict[str, Any] = Depends(require_operational_officer),
):
    """
    Authorizes an advisory recommendation by generating an official Municipal Dispatch Order (MDO),
    computing a cryptographic SHA-256 tamper-evident hash, and persisting an immutable audit record.
    Non-authorization decisions (UNDER_REVIEW, DISMISSED) are rejected here and must use /review.
    """
    if request.decision != RecommendationStatus.ACKNOWLEDGED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Only ACKNOWLEDGED decisions may issue a municipal dispatch work order. "
                "Use POST /recommendations/{id}/review for UNDER_REVIEW or DISMISSED actions."
            ),
        )

    primary, concurring = bind_dual_control(officer, request.concurringToken)
    request.primarySubject = primary["sub"]
    request.concurringSubject = concurring["sub"]
    request.primaryOfficer = OfficerCredentials(
        officerName=primary["name"],
        badgeId=primary["badge"],
        department=primary["department"] or "Transportation Operations Division",
    )
    request.concurringOfficer = OfficerCredentials(
        officerName=concurring["name"],
        badgeId=concurring["badge"],
        department=concurring["department"] or "Transportation Operations Division",
    )

    try:
        result = rule_engine.authorize_advisory(rec_id, request, persist=False)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(err),
        )
    except SafetyBoundRejected as rejected:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=rejected.detail,
        )
    if not result:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Advisory recommendation '{rec_id}' not found.",
        )
    updated_rec, dispatch_order = result
    await rule_engine.persist_recommendation_to_db_async(updated_rec, session=session)

    # Persist immutable audit record to advisory_audit_log table
    try:
        audit_id = f"AUD-{uuid.uuid4().hex[:12].upper()}"
        payload_dict = {
            "dispatchOrderId": dispatch_order.dispatchOrderId,
            "recommendationId": dispatch_order.recommendationId,
            "targetEntityId": dispatch_order.targetEntityId,
            "proposedChange": dispatch_order.proposedChange.model_dump() if dispatch_order.proposedChange else None,
            "predictedImpact": dispatch_order.predictedImpact.model_dump() if dispatch_order.predictedImpact else None,
            "safetyChecklist": dispatch_order.safetyChecklist.model_dump() if dispatch_order.safetyChecklist else None,
            "authorizedBy": dispatch_order.authorizedBy,
            "badgeId": dispatch_order.badgeId,
            "shiftId": dispatch_order.shiftId,
            "issuedAt": dispatch_order.issuedAt.isoformat(),
            "notes": dispatch_order.notes,
        }
        prev_status_val = (
            updated_rec.auditTrail[-1].previousStatus.value
            if updated_rec.auditTrail and hasattr(updated_rec.auditTrail[-1].previousStatus, "value")
            else str(updated_rec.auditTrail[-1].previousStatus)
            if updated_rec.auditTrail
            else "ACTIVE"
        )
        await session.execute(
            text("""
                INSERT INTO advisory_audit_log (
                    audit_id, recommendation_id, target_entity_id, action_type,
                    previous_status, new_status, authorized_by, badge_id, shift_id,
                    justification_notes, dispatch_order_id, dispatch_payload_json,
                    tamper_evident_hash
                ) VALUES (
                    :audit_id, :recommendation_id, :target_entity_id, :action_type,
                    :previous_status, :new_status, :authorized_by, :badge_id, :shift_id,
                    :justification_notes, :dispatch_order_id, :dispatch_payload_json,
                    :tamper_evident_hash
                )
            """),
            {
                "audit_id": audit_id,
                "recommendation_id": rec_id,
                "target_entity_id": updated_rec.targetEntityId,
                "action_type": "MUNICIPAL_DISPATCH_AUTHORIZATION",
                "previous_status": prev_status_val,
                "new_status": request.decision.value if hasattr(request.decision, "value") else str(request.decision),
                "authorized_by": dispatch_order.authorizedBy,
                "badge_id": dispatch_order.badgeId,
                "shift_id": request.shiftId,
                "justification_notes": request.notes or "",
                "dispatch_order_id": dispatch_order.dispatchOrderId,
                "dispatch_payload_json": json.dumps(payload_dict),
                "tamper_evident_hash": dispatch_order.tamperEvidentHash,
            },
        )
        await session.commit()
    except Exception as e:
        logger.error(f"Failed to persist advisory_audit_log to database: {e}")
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Cryptographic audit persistence failed: {e}. Dispatch order revoked.",
        )

    return dispatch_order


@router.get("/{rec_id}/dispatch-order", response_model=DispatchWorkOrder)
async def get_dispatch_order(
    rec_id: str,
    session: AsyncSession = Depends(get_db_session),
):
    """
    Retrieves the generated Municipal Dispatch Work Order for a specific recommendation.
    """
    order = rule_engine.get_dispatch_order(rec_id)
    if not order:
        order = await rule_engine.reload_dispatch_order(rec_id, session=session)
    if not order:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No municipal dispatch order found for advisory '{rec_id}'.",
        )
    return order
