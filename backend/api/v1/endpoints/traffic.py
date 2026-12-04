"""
traffic.py

API v1 endpoints for Traffic Hydrodynamics, Pluggable Level of Service (LOS),
and corridor mobility state evaluation.
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.auth import get_current_user
from backend.core.database import get_db_session
from backend.services.los_engine import PolicyStandard, los_engine
from backend.services.signal_optimizer import (
    ApproachDemand,
    SignalConstraints,
    webster_optimizer
)
from backend.services.spat_adapter import (
    spat_adapter,
    SignalColor,
    ControllerMode,
    resolve_intersection_id
)
from backend.services.arterial_coordinator import (
    ArterialProgressionCoordinator,
    CorridorCoordinationPlan,
    ProgressionOffsetResult,
    ProgressionRequest,
    arterial_coordinator,
)

logger = logging.getLogger("digital_twin.endpoints.traffic")

router = APIRouter(prefix="/traffic", tags=["Traffic Analytics"])


class ProvenanceInfo(BaseModel):
    sourceMode: str
    observedAt: str
    qualityScore: float


class SegmentLOSResponse(BaseModel):
    segmentId: str
    name: str
    direction: str
    speedKmh: float
    flowVehHr: float
    capacityVehHr: float
    freeFlowSpeedKmh: float
    volumeCapacityRatio: float
    densityVehKm: float
    speedState: str = "MOVING"
    congestionIndex: float
    speedRatio: float
    levelOfService: str
    operationalCondition: str
    policyStandard: str
    lengthMeters: Optional[float] = None
    provenance: ProvenanceInfo


class CorridorSummary(BaseModel):
    corridorLevelOfService: Optional[str] = None
    averageSpeedKmh: Optional[float] = None
    averageVolumeCapacityRatio: Optional[float] = None
    averageDensityVehKm: Optional[float] = None
    averageCongestionIndex: Optional[float] = None
    criticalSegmentId: Optional[str] = None
    criticalSegmentCondition: Optional[str] = None
    policyStandard: str
    totalSegmentsEvaluated: int
    evaluatedAt: str


class CorridorLOSResponse(BaseModel):
    corridorSummary: CorridorSummary
    segments: List[SegmentLOSResponse]


class PolicyStandardInfo(BaseModel):
    id: str
    name: str
    description: str
    referenceStandard: str
    isDefault: bool


# Canonical fallback corridor segments aligned with data/samples/corridor_assets.json
FALLBACK_SEGMENTS = [
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01", "name": "Nagar Road EB Approach", "direction": "EB", "lanes": 3, "capacity": 3600, "free_flow": 45.0, "length_meters": 480.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-02", "name": "Nagar Road EB Central", "direction": "EB", "lanes": 3, "capacity": 3600, "free_flow": 48.0, "length_meters": 1180.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-03", "name": "Nagar Road EB Somnath", "direction": "EB", "lanes": 3, "capacity": 3600, "free_flow": 45.0, "length_meters": 450.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-01", "name": "Nagar Road WB Somnath", "direction": "WB", "lanes": 3, "capacity": 3600, "free_flow": 45.0, "length_meters": 450.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02", "name": "Nagar Road WB Central", "direction": "WB", "lanes": 3, "capacity": 3600, "free_flow": 48.0, "length_meters": 1180.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-03", "name": "Nagar Road WB Approach", "direction": "WB", "lanes": 3, "capacity": 3600, "free_flow": 45.0, "length_meters": 480.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01", "name": "Viman Nagar Northbound", "direction": "NB", "lanes": 2, "capacity": 1800, "free_flow": 35.0, "length_meters": 350.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-SB-01", "name": "Viman Nagar Southbound", "direction": "SB", "lanes": 2, "capacity": 1800, "free_flow": 35.0, "length_meters": 350.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-SN-NB-01", "name": "Somnath Nagar Northbound", "direction": "NB", "lanes": 2, "capacity": 1400, "free_flow": 30.0, "length_meters": 320.0},
    {"id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-SN-SB-01", "name": "Somnath Nagar Southbound", "direction": "SB", "lanes": 2, "capacity": 1400, "free_flow": 30.0, "length_meters": 320.0},
]

_VALID_LOS_SOURCE_MODES = ("LIVE", "REPLAY", "SIMULATION")


def _normalize_los_source_mode(source_mode: str) -> str:
    mode_norm = (source_mode or "REPLAY").strip().upper()
    if mode_norm not in _VALID_LOS_SOURCE_MODES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid source_mode '{source_mode}'. Valid options: {list(_VALID_LOS_SOURCE_MODES)}",
        )
    return mode_norm


@router.get("/corridor/los", response_model=CorridorLOSResponse)
async def get_corridor_los(
    policy_standard: str = Query(
        PolicyStandard.INDO_HCM,
        description="Capacity standard profile: 'INDO_HCM' (IRC:106) or 'US_HCM_6TH'"
    ),
    source_mode: str = Query("REPLAY", description="Provenance telemetry mode"),
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db_session)
):
    """
    Computes canonical Level of Service (LOS) across corridor road segments
    for the requested provenance source mode without fabricating missing telemetry.
    """
    valid_standards = [PolicyStandard.INDO_HCM, PolicyStandard.US_HCM_6TH, PolicyStandard.CUSTOM_DISTRICT]
    if policy_standard not in valid_standards:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid policy standard '{policy_standard}'. Valid options: {valid_standards}"
        )
    requested_mode = _normalize_los_source_mode(source_mode)

    # 1. Fetch road segments from database (scoped by study_area_id when supplied)
    segments_to_eval: List[Dict[str, Any]] = []
    db_query_succeeded = False
    try:
        if study_area_id:
            seg_res = await session.execute(
                text("""
                    SELECT id, name, direction, lane_count, free_flow_speed_kmh, capacity_veh_per_hour, length_meters
                    FROM road_segments
                    WHERE study_area_id = :study_area_id
                    ORDER BY id ASC
                """),
                {"study_area_id": study_area_id},
            )
        else:
            seg_res = await session.execute(text("""
                SELECT id, name, direction, lane_count, free_flow_speed_kmh, capacity_veh_per_hour, length_meters
                FROM road_segments
                ORDER BY id ASC
            """))
        db_query_succeeded = True
        db_segs = seg_res.mappings().all()
        for s in db_segs:
            raw_lanes = s.get("lane_count")
            lanes_val = int(raw_lanes) if raw_lanes is not None else None
            segments_to_eval.append({
                "id": s["id"],
                "name": s["name"],
                "direction": s["direction"],
                "lanes": lanes_val,
                "capacity": float(s["capacity_veh_per_hour"] or 3600.0),
                "free_flow": float(s["free_flow_speed_kmh"] or 45.0),
                "length_meters": float(s["length_meters"] or 500.0),
            })
    except Exception as db_err:
        logger.warning("Could not query road_segments table, falling back: %s", db_err)

    if not segments_to_eval and not study_area_id and not db_query_succeeded:
        segments_to_eval = FALLBACK_SEGMENTS

    # 2. Fetch entity states strictly matching requested source_mode
    current_metrics: Dict[str, Dict[str, Any]] = {}
    try:
        state_res = await session.execute(
            text("""
                SELECT entity_id, metrics, observed_at, source_mode, quality_status
                FROM entity_current_state
                WHERE entity_type = 'RoadSegment'
                  AND UPPER(source_mode) = :source_mode
            """),
            {"source_mode": requested_mode},
        )
        for row in state_res.mappings().all():
            metrics = {}
            if row["metrics"]:
                try:
                    metrics = json.loads(row["metrics"]) if isinstance(row["metrics"], str) else row["metrics"]
                except Exception:
                    metrics = {}
            current_metrics[row["entity_id"]] = {
                "metrics": metrics,
                "observedAt": str(row["observed_at"]),
                "sourceMode": str(row.get("source_mode") or requested_mode).upper(),
                "qualityStatus": row.get("quality_status") or "VALID",
            }
    except Exception as state_err:
        logger.warning("Could not query entity_current_state: %s", state_err)

    # 2b. For segments not represented in entity_current_state under requested_mode (e.g. SIMULATION when LIVE/REPLAY holds state),
    # fall back to the latest traffic_observations record matching requested_mode.
    missing_ids = {str(s["id"]) for s in segments_to_eval if str(s["id"]) not in current_metrics}
    if missing_ids:
        try:
            obs_res = await session.execute(
                text("""
                    SELECT segment_id, average_speed_kmh, vehicle_flow_per_hour, observed_at, source_mode, quality_flag
                    FROM (
                        SELECT segment_id, average_speed_kmh, vehicle_flow_per_hour, observed_at, source_mode, quality_flag,
                               ROW_NUMBER() OVER (PARTITION BY segment_id ORDER BY observed_at DESC, id DESC) AS rn
                        FROM traffic_observations
                        WHERE UPPER(source_mode) = :source_mode
                          AND average_speed_kmh IS NOT NULL
                          AND vehicle_flow_per_hour IS NOT NULL
                    ) ranked
                    WHERE rn = 1
                """),
                {"source_mode": requested_mode},
            )
            for row in obs_res.mappings().all():
                seg_id = str(row["segment_id"])
                if seg_id in missing_ids:
                    current_metrics[seg_id] = {
                        "metrics": {
                            "averageSpeedKmh": float(row["average_speed_kmh"]),
                            "vehicleFlowPerHour": float(row["vehicle_flow_per_hour"]),
                        },
                        "observedAt": str(row["observed_at"]),
                        "sourceMode": str(row.get("source_mode") or requested_mode).upper(),
                        "qualityStatus": row.get("quality_flag") or "VALID",
                    }
        except Exception as obs_err:
            logger.warning("Could not query traffic_observations for mode '%s': %s", requested_mode, obs_err)

    # 3. Compute LOS strictly for segments with observed telemetry in requested_mode
    segment_los_list = []

    for seg in segments_to_eval:
        seg_id = str(seg["id"])
        live = current_metrics.get(seg_id)
        if not live:
            continue
        m = live.get("metrics", {})
        raw_speed = m.get("averageSpeedKmh")
        raw_flow = m.get("vehicleFlowPerHour")
        obs_time = live.get("observedAt")
        if raw_speed is None or raw_flow is None or not obs_time:
            continue

        raw_cap = seg.get("capacity")
        raw_ff = seg.get("free_flow")
        raw_len = seg.get("length_meters")
        speed = float(raw_speed)
        flow = float(raw_flow)
        capacity = float(raw_cap) if raw_cap is not None else 3600.0
        free_flow = float(raw_ff) if raw_ff is not None else 45.0
        src_mode = str(live.get("sourceMode") or requested_mode).upper()

        length_m = float(raw_len) if raw_len is not None else 500.0
        raw_seg_lanes = seg.get("lanes")
        lanes_val = int(raw_seg_lanes) if raw_seg_lanes is not None else None

        res = los_engine.compute_segment_los(
            segment_id=seg_id,
            speed_kmh=speed,
            flow_vph=flow,
            capacity_vph=capacity,
            free_flow_speed_kmh=free_flow,
            policy_standard=policy_standard,
            source_mode=src_mode,
            quality_score=None,
            observed_at=obs_time,
            length_m=length_m,
            lanes=lanes_val,
        )

        segment_los_list.append(SegmentLOSResponse(
            segmentId=seg_id,
            name=str(seg["name"]),
            direction=str(seg["direction"]),
            speedKmh=res["speedKmh"],
            flowVehHr=res["flowVehHr"],
            capacityVehHr=res["capacityVehHr"],
            freeFlowSpeedKmh=res["freeFlowSpeedKmh"],
            volumeCapacityRatio=res["volumeCapacityRatio"],
            densityVehKm=res["densityVehKm"],
            speedState=res["speedState"],
            congestionIndex=res["congestionIndex"],
            speedRatio=res["speedRatio"],
            levelOfService=res["levelOfService"],
            operationalCondition=res["operationalCondition"],
            policyStandard=res["policyStandard"],
            lengthMeters=res.get("lengthMeters"),
            provenance=ProvenanceInfo(**res["provenance"])
        ))

    # 4. Corridor summary
    summary_data = los_engine.evaluate_corridor_summary(
        [s.model_dump() for s in segment_los_list],
        policy_standard=policy_standard
    )

    return CorridorLOSResponse(
        corridorSummary=CorridorSummary(**summary_data),
        segments=segment_los_list
    )


@router.get("/segment/{segment_id}/los", response_model=SegmentLOSResponse)
async def get_segment_los(
    segment_id: str,
    policy_standard: str = Query(PolicyStandard.INDO_HCM, description="Capacity standard profile"),
    source_mode: str = Query("REPLAY", description="Provenance telemetry mode"),
    session: AsyncSession = Depends(get_db_session)
):
    """
    Computes canonical Level of Service (LOS) for a single road segment using exact matching
    and strict provenance mode filtering without fabricating missing measurements.
    """
    valid_standards = [PolicyStandard.INDO_HCM, PolicyStandard.US_HCM_6TH, PolicyStandard.CUSTOM_DISTRICT]
    if policy_standard not in valid_standards:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid policy standard '{policy_standard}'. Valid options: {valid_standards}"
        )
    requested_mode = _normalize_los_source_mode(source_mode)

    # 1. Fetch only the requested segment from database or fallback via exact ID match
    target_seg: Optional[Dict[str, Any]] = None
    db_query_succeeded = False
    try:
        seg_res = await session.execute(
            text("""
                SELECT id, name, direction, lane_count, free_flow_speed_kmh, capacity_veh_per_hour, length_meters
                FROM road_segments
                WHERE id = :segment_id
            """),
            {"segment_id": segment_id}
        )
        db_query_succeeded = True
        s = seg_res.mappings().first()
        if s:
            raw_lanes = s.get("lane_count")
            lanes_val = int(raw_lanes) if raw_lanes is not None else None
            target_seg = {
                "id": s["id"],
                "name": s["name"],
                "direction": s["direction"],
                "lanes": lanes_val,
                "capacity": float(s["capacity_veh_per_hour"] or 3600.0),
                "free_flow": float(s["free_flow_speed_kmh"] or 45.0),
                "length_meters": float(s["length_meters"] or 500.0),
            }
    except Exception as db_err:
        logger.warning("Could not query road_segments table for segment '%s': %s", segment_id, db_err)

    if not target_seg and not db_query_succeeded:
        target_seg = next((s for s in FALLBACK_SEGMENTS if s["id"] == segment_id), None)

    if not target_seg:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Segment '{segment_id}' not found in corridor network."
        )

    # 2. Fetch live or latest telemetry strictly matching requested_mode
    live_metrics: Dict[str, Any] = {}
    obs_time: Optional[str] = None
    src_mode = requested_mode

    try:
        state_res = await session.execute(
            text("""
                SELECT metrics, observed_at, source_mode
                FROM entity_current_state
                WHERE entity_id = :segment_id
                  AND UPPER(source_mode) = :source_mode
            """),
            {"segment_id": segment_id, "source_mode": requested_mode}
        )
        row = state_res.mappings().first()
        if row:
            if row["metrics"]:
                try:
                    live_metrics = json.loads(row["metrics"]) if isinstance(row["metrics"], str) else row["metrics"]
                except Exception:
                    live_metrics = {}
            if row.get("observed_at"):
                obs_time = str(row["observed_at"])
            if row.get("source_mode"):
                src_mode = str(row["source_mode"]).upper()
    except Exception as state_err:
        logger.warning("Could not query entity_current_state for segment '%s': %s", segment_id, state_err)

    if live_metrics.get("averageSpeedKmh") is None or live_metrics.get("vehicleFlowPerHour") is None:
        try:
            obs_res = await session.execute(
                text("""
                    SELECT average_speed_kmh, vehicle_flow_per_hour, observed_at, source_mode
                    FROM traffic_observations
                    WHERE segment_id = :segment_id
                      AND UPPER(source_mode) = :source_mode
                      AND average_speed_kmh IS NOT NULL
                      AND vehicle_flow_per_hour IS NOT NULL
                    ORDER BY observed_at DESC, id DESC
                    LIMIT 1
                """),
                {"segment_id": segment_id, "source_mode": requested_mode},
            )
            obs_row = obs_res.mappings().first()
            if obs_row:
                live_metrics = {
                    "averageSpeedKmh": float(obs_row["average_speed_kmh"]),
                    "vehicleFlowPerHour": float(obs_row["vehicle_flow_per_hour"]),
                }
                obs_time = str(obs_row["observed_at"])
                src_mode = str(obs_row.get("source_mode") or requested_mode).upper()
        except Exception as obs_err:
            logger.warning("Could not query traffic_observations for segment '%s': %s", segment_id, obs_err)

    raw_speed = live_metrics.get("averageSpeedKmh")
    raw_flow = live_metrics.get("vehicleFlowPerHour")
    if raw_speed is None or raw_flow is None or not obs_time:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No telemetry available for segment '{segment_id}' in source mode '{requested_mode}'."
        )

    # 3. Compute LOS for only the target segment
    raw_cap = target_seg.get("capacity")
    raw_ff = target_seg.get("free_flow")
    raw_len = target_seg.get("length_meters")
    speed = float(raw_speed)
    flow = float(raw_flow)
    capacity = float(raw_cap) if raw_cap is not None else 3600.0
    free_flow = float(raw_ff) if raw_ff is not None else 45.0
    length_m = float(raw_len) if raw_len is not None else 500.0
    raw_target_lanes = target_seg.get("lanes")
    lanes_val = int(raw_target_lanes) if raw_target_lanes is not None else None

    res = los_engine.compute_segment_los(
        segment_id=segment_id,
        speed_kmh=speed,
        flow_vph=flow,
        capacity_vph=capacity,
        free_flow_speed_kmh=free_flow,
        policy_standard=policy_standard,
        source_mode=src_mode,
        quality_score=None,
        observed_at=obs_time,
        length_m=length_m,
        lanes=lanes_val,
    )

    return SegmentLOSResponse(
        segmentId=segment_id,
        name=str(target_seg["name"]),
        direction=str(target_seg["direction"]),
        speedKmh=res["speedKmh"],
        flowVehHr=res["flowVehHr"],
        capacityVehHr=res["capacityVehHr"],
        freeFlowSpeedKmh=res["freeFlowSpeedKmh"],
        volumeCapacityRatio=res["volumeCapacityRatio"],
        densityVehKm=res["densityVehKm"],
        speedState=res["speedState"],
        congestionIndex=res["congestionIndex"],
        speedRatio=res["speedRatio"],
        levelOfService=res["levelOfService"],
        operationalCondition=res["operationalCondition"],
        policyStandard=res["policyStandard"],
        lengthMeters=res.get("lengthMeters"),
        provenance=ProvenanceInfo(**res["provenance"])
    )


@router.get("/policies", response_model=List[PolicyStandardInfo])
async def list_policy_standards():
    """
    Returns available Level of Service policy standards and criteria definitions.
    """
    return [
        PolicyStandardInfo(
            id=PolicyStandard.INDO_HCM,
            name="Indo-HCM / IRC:106",
            description="Indian Highway Capacity Manual dual criteria: evaluates both V/C ratio and space-mean speed percentage, taking the worse grade.",
            referenceStandard="Indian Roads Congress IRC:106 Guidelines for Urban Arterials",
            isDefault=True
        ),
        PolicyStandardInfo(
            id=PolicyStandard.US_HCM_6TH,
            name="US HCM 6th Edition",
            description="US Highway Capacity Manual 6th Edition: evaluates arterial travel speed percentage and volume capacity ratio.",
            referenceStandard="TRB Highway Capacity Manual 6th Edition",
            isDefault=False
        ),
        PolicyStandardInfo(
            id=PolicyStandard.CUSTOM_DISTRICT,
            name="Custom Campus / District",
            description="Configurable threshold breakpoints for private university campuses, ports, and industrial corridors.",
            referenceStandard="Configurable District Specification",
            isDefault=False
        )
    ]


# ============================================================================
# Webster Signal Timing Optimization Endpoints (TASK-02)
# ============================================================================

class ApproachDemandInput(BaseModel):
    approachId: str
    description: str
    flowVehHr: float = Field(..., ge=0.0, description="Vehicular arrival flow rate in veh/hr")
    lanes: int = Field(2, ge=1, le=8, description="Number of approach travel lanes")
    saturationFlowVehHrLane: float = Field(1800.0, gt=500.0, description="Saturation flow per lane in veh/hr")
    minGreenSec: float = Field(15.0, ge=10.0, description="Minimum vehicular green time in seconds")
    crosswalkWidthMeters: float = Field(14.0, ge=5.0, description="Pedestrian crosswalk crossing width in meters")
    baselineGreenSec: Optional[int] = Field(None, ge=1, description="Optional existing controller baseline green time in seconds")


class SignalConstraintsInput(BaseModel):
    minCycleSec: int = Field(60, ge=45, le=120)
    maxCycleSec: int = Field(150, ge=90, le=240)
    walkingSpeedMps: float = Field(1.2, ge=0.8, le=2.0)
    maxSaturationCap: float = Field(0.85, ge=0.60, le=0.95)
    yellowChangeSec: float = Field(3.0, ge=2.0, le=6.0)
    redClearanceSec: float = Field(1.0, ge=0.5, le=4.0)


class WebsterOptimizationRequest(BaseModel):
    intersectionId: str = Field(..., description="Target intersection identifier or URN")
    approaches: List[ApproachDemandInput] = Field(..., min_length=2, max_length=8)
    baselineCycleSec: int = Field(90, ge=50, le=180)
    constraints: Optional[SignalConstraintsInput] = None
    phasePlan: Optional[List[List[str]]] = Field(
        None,
        description="Approaches that move together. Each inner list is one phase. Omitted means one phase per approach.",
    )


class PhaseTimingResponse(BaseModel):
    phaseId: int
    approachId: str
    description: str
    greenSec: int
    splitRatio: float
    flowRatioY: float
    saturationX: float
    delaySecVeh: float
    pedClearanceSec: float
    baselineGreenSec: int = 0


class SafetyValidationResponse(BaseModel):
    maxSaturation: float
    saturationCapSatisfied: bool
    pedestrianInvariantVerified: bool
    minGreenSatisfied: bool
    cycleBounded: bool


class TimingPlanResponse(BaseModel):
    recommendationId: str
    intersectionId: str
    generatedAt: str
    targetCycleSec: int
    baselineCycleSec: int
    totalLostTimeSec: int
    phaseCount: Optional[int] = None
    criticalFlowRatioY: float
    phases: List[PhaseTimingResponse]
    baselineDelaySecVeh: float
    optimalDelaySecVeh: float
    estimatedDelayReductionSec: float
    estimatedDelayReductionPct: float
    safetyValidation: SafetyValidationResponse
    provenance: Dict[str, Any]
    status: str


# Canonical intersection approaches for default evaluation
DEFAULT_INTERSECTION_APPROACHES = {
    "urn:ngsi-ld:Intersection:PUNE:INT-VN-01": [
        ApproachDemandInput(approachId="APP-NR-EB", description="Nagar Road EB Through/Right", flowVehHr=1450.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=16.0),
        ApproachDemandInput(approachId="APP-NR-WB", description="Nagar Road WB Through/Right", flowVehHr=1380.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=16.0),
        ApproachDemandInput(approachId="APP-VN-NB", description="Viman Nagar Northbound Approach", flowVehHr=720.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=14.0),
        ApproachDemandInput(approachId="APP-VN-SB", description="Viman Nagar Southbound Approach", flowVehHr=680.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=14.0)
    ],
    "urn:ngsi-ld:Intersection:PUNE:INT-SN-01": [
        ApproachDemandInput(approachId="APP-SN-EB", description="Nagar Road EB Approach to Somnath", flowVehHr=1300.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=14.0),
        ApproachDemandInput(approachId="APP-SN-WB", description="Nagar Road WB Approach from Somnath", flowVehHr=1250.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=14.0),
        ApproachDemandInput(approachId="APP-SN-NB", description="Somnath Nagar Northbound Approach", flowVehHr=540.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=12.0),
        ApproachDemandInput(approachId="APP-SN-SB", description="Somnath Nagar Southbound Approach", flowVehHr=490.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=12.0)
    ]
}


@router.post("/optimizer/webster", response_model=TimingPlanResponse)
async def optimize_signal_timing(
    payload: WebsterOptimizationRequest,
    session: AsyncSession = Depends(get_db_session)
):
    """
    Computes modified Webster delay-minimizing signal timing plan for an intersection approach set.
    Enforces pedestrian crosswalk clearance invariants (crosswalk_width / 1.2 m/s), degree of saturation
    cap (x_j <= 0.85), and minimum vehicular green times.
    """
    domain_approaches = [
        ApproachDemand(
            approach_id=a.approachId,
            description=a.description,
            flow_vph=a.flowVehHr,
            lanes=a.lanes,
            saturation_flow_vph_lane=a.saturationFlowVehHrLane,
            min_green_sec=a.minGreenSec,
            crosswalk_width_m=a.crosswalkWidthMeters,
            baseline_green_sec=a.baselineGreenSec,
        )
        for a in payload.approaches
    ]

    domain_constraints = None
    if payload.constraints:
        domain_constraints = SignalConstraints(
            min_cycle_sec=payload.constraints.minCycleSec,
            max_cycle_sec=payload.constraints.maxCycleSec,
            walking_speed_mps=payload.constraints.walkingSpeedMps,
            max_saturation_cap=payload.constraints.maxSaturationCap,
            yellow_change_sec=payload.constraints.yellowChangeSec,
            red_clearance_sec=payload.constraints.redClearanceSec
        )

    try:
        plan = webster_optimizer.compute_optimal_timing(
            intersection_id=payload.intersectionId,
            approaches=domain_approaches,
            constraints=domain_constraints,
            baseline_cycle_sec=payload.baselineCycleSec,
            phase_plan=payload.phasePlan,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    # Persist recommendation to timing_recommendations table
    try:
        await session.execute(
            text("""
                INSERT INTO timing_recommendations (
                    id, intersection_id, generated_at, target_cycle_sec, baseline_cycle_sec,
                    total_lost_time_sec, critical_flow_ratio_y, phases_json,
                    baseline_delay_sec_veh, optimal_delay_sec_veh,
                    estimated_delay_reduction_sec, estimated_delay_reduction_pct,
                    max_saturation, pedestrian_invariant_verified, source_mode, status
                ) VALUES (
                    :id, :intersection_id, :generated_at, :target_cycle_sec, :baseline_cycle_sec,
                    :total_lost_time_sec, :critical_flow_ratio_y, :phases_json,
                    :baseline_delay_sec_veh, :optimal_delay_sec_veh,
                    :estimated_delay_reduction_sec, :estimated_delay_reduction_pct,
                    :max_saturation, :pedestrian_invariant_verified, :source_mode, :status
                )
            """),
            {
                "id": plan.recommendation_id,
                "intersection_id": plan.intersection_id,
                "generated_at": plan.generated_at,
                "target_cycle_sec": plan.target_cycle_sec,
                "baseline_cycle_sec": plan.baseline_cycle_sec,
                "total_lost_time_sec": plan.total_lost_time_sec,
                "critical_flow_ratio_y": plan.critical_flow_ratio_y,
                "phases_json": json.dumps([
                    {
                        "phaseId": p.phase_id,
                        "approachId": p.approach_id,
                        "description": p.description,
                        "greenSec": p.green_sec,
                        "splitRatio": round(p.split_ratio, 3),
                        "flowRatioY": round(p.flow_ratio_y, 4),
                        "saturationX": round(p.saturation_x, 3),
                        "delaySecVeh": round(p.delay_sec_veh, 1),
                        "pedClearanceSec": round(p.ped_clearance_sec, 1),
                        "baselineGreenSec": p.baseline_green_sec,
                    }
                    for p in plan.phases
                ]),
                "baseline_delay_sec_veh": plan.baseline_delay_sec_veh,
                "optimal_delay_sec_veh": plan.optimal_delay_sec_veh,
                "estimated_delay_reduction_sec": plan.estimated_delay_reduction_sec,
                "estimated_delay_reduction_pct": plan.estimated_delay_reduction_pct,
                "max_saturation": plan.safety_validation["maxSaturation"],
                "pedestrian_invariant_verified": 1 if plan.safety_validation["pedestrianInvariantVerified"] else 0,
                "source_mode": plan.provenance.get("sourceMode", "PREDICTED"),
                "status": plan.status
            }
        )
        await session.commit()
    except Exception as db_err:
        logger.warning("Could not persist timing recommendation: %s", db_err)

    return TimingPlanResponse(**plan.to_dict())


def _intersection_join_candidates(intersection_id: str) -> List[str]:
    """
    Expands canonical and reference intersection identifiers for exact SQL IN matching
    against road_segments.to_intersection without wildcard LIKE matching.
    """
    raw = (intersection_id or "").strip()
    if not raw:
        return []
    candidates = {raw}
    canonical = resolve_intersection_id(raw)
    if canonical:
        candidates.add(canonical)
        if canonical.endswith(":INT-VN-01"):
            candidates.update({"urn:ngsi-ld:Intersection:PUNE:VN-01", "VN-01", "INT-VN-01"})
        elif canonical.endswith(":INT-SN-01"):
            candidates.update({"urn:ngsi-ld:Intersection:PUNE:SN-01", "SN-01", "INT-SN-01"})
    elif raw.startswith("urn:ngsi-ld:Intersection:"):
        tail = raw.split(":")[-1]
        if tail:
            candidates.add(tail)
    return sorted(c for c in candidates if c)


def _extract_approach_flow_vph(metrics: Dict[str, Any], capacity: Optional[float]) -> float:
    """Extracts approach flow without treating an explicit 0.0 flow as missing."""
    for key in ("vehicle_flow_per_hour", "vehicleFlowPerHour", "flow_veh_hr"):
        val = metrics.get(key)
        if val is not None:
            return max(0.0, float(val))
    return float(capacity or 3600.0) * 0.45


def _build_concurrent_phase_plan(approach_directions: List[tuple[str, str]]) -> Optional[List[List[str]]]:
    """Groups opposing movements (EB+WB, NB+SB) into shared signal phases."""
    if len(approach_directions) < 2:
        return None
    grouped: Dict[str, List[str]] = {}
    for app_id, direction in approach_directions:
        d_norm = (direction or "").strip().upper()
        if d_norm in ("EB", "WB", "EASTBOUND", "WESTBOUND"):
            group_key = "EW"
        elif d_norm in ("NB", "SB", "NORTHBOUND", "SOUTHBOUND"):
            group_key = "NS"
        else:
            group_key = d_norm or app_id
        grouped.setdefault(group_key, []).append(app_id)
    phases = [members for members in grouped.values() if members]
    return phases if len(phases) >= 1 else None


@router.get("/intersection/{intersection_id}/optimal-timing", response_model=TimingPlanResponse)
async def get_intersection_optimal_timing(
    intersection_id: str,
    baseline_cycle_sec: int = Query(90, ge=50, le=180, description="Baseline cycle time in seconds"),
    session: AsyncSession = Depends(get_db_session)
):
    """
    Retrieves or calculates the Webster optimal signal timing plan for a signalized intersection.
    Resolves incoming approach flows strictly via to_intersection exact aliases and concurrent phases.
    """
    # 1. Dynamically resolve INCOMING approaches (to_intersection only) from database
    approaches: List[ApproachDemandInput] = []
    approach_directions: List[tuple[str, str]] = []
    candidates = _intersection_join_candidates(intersection_id)
    if candidates:
        try:
            params = {f"iid_{idx}": val for idx, val in enumerate(candidates)}
            placeholders = ", ".join(f":iid_{idx}" for idx in range(len(candidates)))
            query = text(f"""
                SELECT s.id, s.name, s.direction, s.lane_count, s.capacity_veh_per_hour,
                       s.properties, ecs.metrics
                FROM road_segments s
                LEFT JOIN entity_current_state ecs ON ecs.entity_id = s.id
                WHERE s.to_intersection IS NOT NULL
                  AND s.to_intersection != ''
                  AND s.to_intersection IN ({placeholders})
                ORDER BY s.direction ASC, s.id ASC
            """)
            res = await session.execute(query, params)
            rows = res.fetchall()
            for r in rows:
                seg_id, seg_name, direction, lane_count, capacity, props_raw, metrics_raw = r
                props = json.loads(props_raw) if isinstance(props_raw, str) else (props_raw or {})
                metrics = json.loads(metrics_raw) if isinstance(metrics_raw, str) else (metrics_raw or {})

                flow = _extract_approach_flow_vph(metrics, capacity)
                lanes = int(lane_count or 2)
                crosswalk_w = float(props.get("crosswalkWidthMeters", 14.0))
                min_green = float(props.get("minGreenSec", 15.0 if lanes <= 2 else 20.0))
                app_id = f"APP-{seg_id}"

                approaches.append(ApproachDemandInput(
                    approachId=app_id,
                    description=f"{seg_name} ({direction})",
                    flowVehHr=flow,
                    lanes=lanes,
                    minGreenSec=min_green,
                    crosswalkWidthMeters=crosswalk_w
                ))
                approach_directions.append((app_id, str(direction or "")))
        except Exception as db_err:
            logger.debug("Could not resolve road segments for %s from database: %s", intersection_id, db_err)

    if len(approaches) < 2:
        approaches = []
        approach_directions = []
        # Fallback to configured defaults or generic approaches
        canonical_id = resolve_intersection_id(intersection_id)
        if canonical_id:
            approaches = list(DEFAULT_INTERSECTION_APPROACHES.get(canonical_id) or [])
        else:
            approaches = list(DEFAULT_INTERSECTION_APPROACHES.get(intersection_id) or [])
        for app in approaches:
            inferred_dir = "EB" if "-EB" in app.approachId else ("WB" if "-WB" in app.approachId else ("NB" if "-NB" in app.approachId else "SB"))
            approach_directions.append((app.approachId, inferred_dir))

    if not approaches:
        # Generic 4-phase fallback approach set
        approaches = [
            ApproachDemandInput(approachId="APP-EB", description="Eastbound Major Arterial", flowVehHr=1200.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=14.0),
            ApproachDemandInput(approachId="APP-WB", description="Westbound Major Arterial", flowVehHr=1150.0, lanes=3, minGreenSec=20.0, crosswalkWidthMeters=14.0),
            ApproachDemandInput(approachId="APP-NB", description="Northbound Minor Arterial", flowVehHr=600.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=12.0),
            ApproachDemandInput(approachId="APP-SB", description="Southbound Minor Arterial", flowVehHr=550.0, lanes=2, minGreenSec=15.0, crosswalkWidthMeters=12.0)
        ]
        approach_directions = [
            ("APP-EB", "EB"),
            ("APP-WB", "WB"),
            ("APP-NB", "NB"),
            ("APP-SB", "SB"),
        ]

    phase_plan = _build_concurrent_phase_plan(approach_directions)
    req = WebsterOptimizationRequest(
        intersectionId=intersection_id,
        approaches=approaches,
        baselineCycleSec=baseline_cycle_sec,
        phasePlan=phase_plan,
    )
    return await optimize_signal_timing(req, session)


class SPaTResponse(BaseModel):
    intersectionId: str
    intersectionName: str
    activePhase: int
    activePhaseName: str
    phaseColor: str
    timeToNextPhaseSec: float
    cycleLengthSec: int
    elapsedCycleSec: float
    controllerMode: str
    freshnessStatus: str
    freshnessSeconds: float
    observedAt: str
    sourceMode: str
    provenance: Dict[str, Any]


class SPaTIngestRequest(BaseModel):
    intersectionId: str = Field(..., description="Target intersection identifier or URN")
    timestamp: str = Field(..., description="Observation timestamp in ISO-8601 format")
    cycleLengthSec: int = Field(90, ge=40, le=240, description="Cycle time in seconds")
    elapsedCycleSec: float = Field(0.0, ge=0.0, description="Elapsed seconds within cycle")
    activePhase: int = Field(..., ge=1, le=8, description="Active signal phase ring (1-8)")
    activePhaseName: str = Field(..., description="Semantic approach name")
    phaseColor: str = Field(..., description="Active aspect color (GREEN, YELLOW, RED, FLASHING_YELLOW)")
    timeToNextPhaseSec: float = Field(..., ge=0.0, description="Remaining seconds in stage")
    preemptStatus: str = Field("NONE", description="Emergency preemption status")
    controllerMode: str = Field("ACTUATED", description="Operating mode")
    provenance: Optional[Dict[str, Any]] = None


class SPaTHistoryItem(BaseModel):
    id: int
    intersectionId: str
    phaseId: int
    phaseName: str
    color: str
    durationSec: float
    startTime: str
    endTime: str
    sourceMode: str
    qualityStatus: str


@router.get("/signals/{intersection_id}/spat", response_model=SPaTResponse)
async def get_intersection_spat(intersection_id: str):
    """
    Retrieves real-time Signal Phase and Timing (SPaT) state for an intersection.
    Evaluates sub-second freshness SLA (VALID, STALE, DISCONNECTED).
    Rejects unregistered intersection identifiers with HTTP 404.
    """
    state = spat_adapter.get_current_spat(intersection_id)
    if state is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Intersection '{intersection_id}' is not a registered signalized controller in the corridor network."
        )
    return SPaTResponse(**state.to_dict())


@router.post("/signals/spat/ingest", response_model=SPaTResponse)
async def ingest_spat_frame(
    payload: SPaTIngestRequest,
    session: AsyncSession = Depends(get_db_session),
    _principal: Any = Depends(get_current_user),
):
    """
    Ingests an inbound NTCIP 1202 / SAE J2735 high-frequency SPaT frame (1 to 10 Hz).
    Normalizes state, detects phase transitions, archives to signal_phase_history,
    updates entity_current_state, and broadcasts to WebSocket subscribers.
    """
    try:
        # Build raw dict for adapter
        raw_dict = {
            "intersection_id": payload.intersectionId,
            "timestamp": payload.timestamp,
            "cycle_length_sec": payload.cycleLengthSec,
            "elapsed_cycle_sec": payload.elapsedCycleSec,
            "active_phase": payload.activePhase,
            "active_phase_name": payload.activePhaseName,
            "phase_color": SignalColor(payload.phaseColor.upper()),
            "time_to_next_phase_sec": payload.timeToNextPhaseSec,
            "preempt_status": payload.preemptStatus,
            "controller_mode": ControllerMode(payload.controllerMode.upper()),
            "provenance": dict(payload.provenance or {})
        }
        updated_state = await spat_adapter.ingest_packet(raw_dict, session=session)
        state_dict = updated_state.to_dict()

        # Broadcast real-time SPaT event via WebSocket manager
        try:
            from backend.api.v1.endpoints.stream import manager
            await manager.broadcast({
                "eventType": "SPAT_PHASE_CHANGED",
                "intersectionId": payload.intersectionId,
                "activePhase": state_dict["activePhase"],
                "activePhaseName": state_dict["activePhaseName"],
                "phaseColor": state_dict["phaseColor"],
                "timeToNextPhaseSec": state_dict["timeToNextPhaseSec"],
                "cycleLengthSec": state_dict["cycleLengthSec"],
                "elapsedCycleSec": state_dict["elapsedCycleSec"],
                "freshnessStatus": state_dict["freshnessStatus"],
                "sourceMode": state_dict["sourceMode"],
                "timestamp": state_dict["observedAt"]
            })
        except Exception as ws_err:
            logger.debug("WebSocket SPaT broadcast notice: %s", ws_err)

        return SPaTResponse(**state_dict)

    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"SPaT packet validation error: {val_err}"
        )
    except Exception as exc:
        logger.error("Error processing SPaT frame: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"SPaT ingestion failure: {str(exc)}"
        )


@router.get("/signals/{intersection_id}/spat/history", response_model=List[SPaTHistoryItem])
async def get_spat_history(
    intersection_id: str,
    limit: int = Query(50, ge=1, le=200, description="Max transition records to return"),
    session: AsyncSession = Depends(get_db_session)
):
    """
    Returns historical signal phase transitions recorded for an intersection.
    Rejects unregistered intersection identifiers with HTTP 404.
    """
    canonical_id = resolve_intersection_id(intersection_id)
    if not canonical_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Intersection '{intersection_id}' is not a registered signalized controller in the corridor network."
        )

    query = text("""
        SELECT id, intersection_id, phase_id, phase_name, color,
               duration_sec, start_time, end_time, source_mode, quality_status
        FROM signal_phase_history
        WHERE intersection_id = :canonical_id
           OR intersection_id = :raw_id
        ORDER BY start_time DESC
        LIMIT :limit
    """)
    res = await session.execute(query, {
        "canonical_id": canonical_id,
        "raw_id": intersection_id,
        "limit": limit
    })
    rows = res.fetchall()

    return [
        SPaTHistoryItem(
            id=r[0],
            intersectionId=r[1],
            phaseId=r[2],
            phaseName=r[3],
            color=r[4],
            durationSec=float(r[5]),
            startTime=str(r[6]),
            endTime=str(r[7]),
            sourceMode=r[8],
            qualityStatus=r[9]
        )
        for r in rows
    ]


# ============================================================================
# Arterial Two-Way Green Wave Progression & Offset Optimizer (TASK-03)
# ============================================================================


@router.get("/corridors/{corridor_id}/green-wave-offset", response_model=ProgressionOffsetResult)
@router.get("/corridor/{corridor_id}/green-wave-offset", response_model=ProgressionOffsetResult)
async def get_green_wave_offset(
    corridor_id: str,
    upstream_intersection_id: Optional[str] = Query(None, description="Upstream intersection identifier or URN"),
    downstream_intersection_id: Optional[str] = Query(None, description="Downstream intersection identifier or URN"),
    upstreamIntersectionId: Optional[str] = Query(None, description="Upstream intersection identifier camelCase alias"),
    downstreamIntersectionId: Optional[str] = Query(None, description="Downstream intersection identifier camelCase alias"),
    common_cycle_sec: Optional[int] = Query(None, ge=30, le=240, description="Common coordinated cycle length in seconds"),
    commonCycleSec: Optional[int] = Query(None, ge=30, le=240, description="Common cycle length in seconds camelCase alias"),
    downstream_queue_m: Optional[float] = Query(None, ge=0.0, description="Downstream residual queue length in meters"),
    downstreamQueueMeters: Optional[float] = Query(None, ge=0.0, description="Downstream queue length in meters camelCase alias"),
    progression_speed_kmh: Optional[float] = Query(None, gt=0.0, le=120.0, description="Target design progression speed in km/h"),
    progressionSpeedKmh: Optional[float] = Query(None, gt=0.0, le=120.0, description="Progression speed in km/h camelCase alias"),
    distance_meters: Optional[float] = Query(None, gt=0.0, description="Explicit link distance override in meters"),
    distanceMeters: Optional[float] = Query(None, gt=0.0, description="Explicit link distance override camelCase alias"),
    forward_weight: float = Query(0.5, ge=0.0, le=1.0, description="Priority weight for forward direction"),
    reverse_weight: float = Query(0.5, ge=0.0, le=1.0, description="Priority weight for reverse direction"),
    reverse_queue_m: float = Query(0.0, ge=0.0, description="Reverse direction residual queue in meters"),
    dissipation_speed_mps: float = Query(5.0, gt=0.0, description="Queue clearance wave dissipation speed in m/s"),
):
    """
    Computes arterial green wave progression offset between an upstream and downstream intersection.
    Calculates nominal travel time offset and applies backward queue clearance wave adjustment.
    Enforces downstream queue storage safety envelope: if Q / d > 0.65, sets coordinationMode
    to 'QUEUE_FLUSH_REQUIRED', safetyStatus to 'QUEUE_SPILLBACK_RISK', and suspends progression.
    Returns standardized provenance (sourceMode 'PREDICTED', timestamp, qualityScore) and
    advisory compliance status 'REQUIRES_HUMAN_APPROVAL'.
    """
    up_id = upstream_intersection_id or upstreamIntersectionId
    down_id = downstream_intersection_id or downstreamIntersectionId

    if not up_id or not down_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Both upstream_intersection_id and downstream_intersection_id must be provided."
        )

    cycle = common_cycle_sec if common_cycle_sec is not None else (commonCycleSec if commonCycleSec is not None else 90)
    queue_m = downstream_queue_m if downstream_queue_m is not None else (downstreamQueueMeters if downstreamQueueMeters is not None else 0.0)
    speed = progression_speed_kmh if progression_speed_kmh is not None else (progressionSpeedKmh if progressionSpeedKmh is not None else 40.0)
    dist = distance_meters if distance_meters is not None else distanceMeters

    try:
        res = arterial_coordinator.calculate_progression_offset(
            upstream_intersection_id=up_id,
            downstream_intersection_id=down_id,
            common_cycle_sec=cycle,
            downstream_queue_m=queue_m,
            progression_speed_kmh=speed,
            distance_meters=dist,
            corridor_id=corridor_id,
            forward_weight=forward_weight,
            reverse_weight=reverse_weight,
            reverse_queue_m=reverse_queue_m,
            dissipation_speed_mps=dissipation_speed_mps,
        )
        return res
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err)
        )
    except Exception as exc:
        logger.error("Error computing green wave offset: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Green wave offset calculation failure: {str(exc)}"
        )


@router.post("/optimizer/green-wave", response_model=ProgressionOffsetResult)
async def optimize_green_wave(payload: ProgressionRequest):
    """
    Computes arterial two-way green wave progression offset from a JSON payload.
    Applies queue clearance wave dynamics and evaluates bidirectional compromise efficiency.
    Returns standardized provenance and advisory compliance status 'REQUIRES_HUMAN_APPROVAL'.
    """
    try:
        res = arterial_coordinator.calculate_progression_offset(request=payload)
        return res
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err)
        )
    except Exception as exc:
        logger.error("Error optimizing green wave offset: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Green wave optimization failure: {str(exc)}"
        )


@router.get("/corridors/{corridor_id}/coordination-plan", response_model=CorridorCoordinationPlan)
@router.get("/corridor/{corridor_id}/coordination-plan", response_model=CorridorCoordinationPlan)
async def get_corridor_coordination_plan(
    corridor_id: str,
    common_cycle_sec: Optional[int] = Query(None, ge=30, le=240, description="Common cycle length in seconds"),
    commonCycleSec: Optional[int] = Query(None, ge=30, le=240, description="Common cycle length in seconds (camelCase)"),
    progression_speed_kmh: Optional[float] = Query(None, gt=0.0, le=120.0, description="Target design progression speed in km/h"),
    progressionSpeedKmh: Optional[float] = Query(None, gt=0.0, le=120.0, description="Target design progression speed in km/h (camelCase)"),
    forward_weight: float = Query(0.5, ge=0.0, le=1.0, description="Priority weight for forward direction"),
    reverse_weight: float = Query(0.5, ge=0.0, le=1.0, description="Priority weight for reverse direction"),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Computes a comprehensive corridor-wide two-way green wave coordination plan.
    Hydrates corridor topology from DB study_areas/intersections/road_segments and live
    segment queueLengthMeters from entity_current_state (with traffic_observations fallback),
    activating QUEUE_FLUSH_REQUIRED / QUEUE_SPILLBACK_RISK whenever Q / d > 0.65.
    """
    cycle = common_cycle_sec if common_cycle_sec is not None else (commonCycleSec if commonCycleSec is not None else 90)
    speed = progression_speed_kmh if progression_speed_kmh is not None else (progressionSpeedKmh if progressionSpeedKmh is not None else 40.0)

    db_context: Optional[Dict[str, Any]] = None
    try:
        sa_res = await session.execute(text("SELECT id, name FROM study_areas"))
        ix_res = await session.execute(text("SELECT id, study_area_id, name, geom FROM intersections"))
        seg_res = await session.execute(
            text(
                """
                SELECT id, study_area_id, from_intersection, to_intersection, length_meters
                FROM road_segments
                """
            )
        )
        state_res = await session.execute(
            text(
                """
                SELECT entity_id, metrics
                FROM entity_current_state
                WHERE entity_type = 'RoadSegment'
                """
            )
        )
        obs_res = await session.execute(
            text(
                """
                SELECT segment_id, queue_length_meters
                FROM traffic_observations
                WHERE queue_length_meters IS NOT NULL
                ORDER BY observed_at DESC, id DESC
                LIMIT 200
                """
            )
        )
        study_areas = [{"id": str(r[0]), "name": str(r[1] or "")} for r in sa_res.fetchall()]
        intersections_rows = [
            {
                "id": str(r[0]),
                "study_area_id": str(r[1] or ""),
                "name": str(r[2] or ""),
                "coords": arterial_coordinator._extract_point_coordinates(r[3]),
            }
            for r in ix_res.fetchall()
        ]
        segment_rows = [
            {
                "id": str(r[0]),
                "study_area_id": str(r[1] or ""),
                "from_intersection": str(r[2]) if r[2] is not None else None,
                "to_intersection": str(r[3]) if r[3] is not None else None,
                "length_meters": float(r[4]) if r[4] is not None else None,
            }
            for r in seg_res.fetchall()
        ]
        queue_by_segment: Dict[str, float] = {}
        for entity_id, metrics_raw in state_res.fetchall():
            q_val = arterial_coordinator._extract_queue_meters(metrics_raw)
            if q_val is not None:
                eid = str(entity_id)
                prev = queue_by_segment.get(eid)
                queue_by_segment[eid] = q_val if prev is None else max(prev, q_val)
        for seg_id_raw, obs_q in obs_res.fetchall():
            sid = str(seg_id_raw)
            if sid not in queue_by_segment and obs_q is not None:
                q_num = float(obs_q)
                if q_num >= 0.0:
                    queue_by_segment[sid] = q_num

        db_context = arterial_coordinator.hydrate_corridor_context_from_rows(
            corridor_id=corridor_id,
            study_areas=study_areas,
            intersections_rows=intersections_rows,
            segment_rows=segment_rows,
            queue_by_segment=queue_by_segment,
        )
    except Exception as ctx_err:
        logger.debug("Could not hydrate coordination context from async session for '%s': %s", corridor_id, ctx_err)

    try:
        plan = arterial_coordinator.compute_corridor_coordination_plan(
            corridor_id=corridor_id,
            common_cycle_sec=cycle,
            progression_speed_kmh=speed,
            forward_weight=forward_weight,
            reverse_weight=reverse_weight,
            db_context=db_context,
        )
        return plan
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(val_err)
        )
    except Exception as exc:
        logger.error("Error computing corridor coordination plan: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Corridor coordination plan computation failure: {str(exc)}"
        )


