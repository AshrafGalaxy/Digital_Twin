"""
rule_engine.py

Deterministic rule engine generating traceable, human-governed advisory recommendations (D-10).
Converts forecasts, current observations, and simulation outputs into operational advisories
without autonomous external actuation.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import logging
import re
from typing import Any, Coroutine, Dict, List, Optional, Set, Tuple, TypeVar
import threading
import uuid
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.database import AsyncSessionLocal, get_active_backend

from backend.core.constants import SourceMode
from backend.schemas.recommendations import (
    AdvisoryRecommendation,
    AdvisorySummary,
    AuditLogEntry,
    AuthorizeAdvisoryRequest,
    ConformalPredictedImpact,
    DispatchWorkOrder,
    OfficerCredentials,
    ProposedParameterChange,
    RecommendationDomain,
    RecommendationEvidence,
    RecommendationSeverity,
    RecommendationStatus,
    SafetyConstraintChecklist
)
from backend.services.forecast_service import forecast_service
from backend.services.anomaly_detector import EnvironmentalAnomalyDetector
from backend.services.signal_optimizer import ApproachDemand, webster_optimizer

logger = logging.getLogger("digital_twin.services.rule_engine")

REFERENCE_STUDY_AREA_ID = "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR"
_T = TypeVar("_T")


def _run_coro_sync(coro: Coroutine[Any, Any, _T]) -> _T:
    """Safely runs an async coroutine from synchronous callers or active event loops."""
    try:
        asyncio.get_running_loop()
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(asyncio.run, coro).result()
    except RuntimeError:
        return asyncio.run(coro)


class SafetyBoundRejected(Exception):
    """Raised when an advisory fails a statutory safety bound and must not be dispatched."""

    def __init__(self, detail: str):
        self.detail = detail
        super().__init__(detail)


def safety_bound_failure(checklist: Optional[SafetyConstraintChecklist]) -> Optional[str]:
    """Returns a refusal sentence when the checklist is absent or any statutory bound is false."""
    if checklist is None:
        return "Authorization refused. Safety checklist is absent. Statutory bounds must be explicitly evaluated."
    failed: List[str] = []
    if not checklist.pedestrianPhaseSafe:
        failed.append("pedestrian clearance")
    if not checklist.minGreenSatisfied:
        failed.append("minimum green")
    if not checklist.maxWaitThresholdSafe:
        failed.append("saturation cap")
    if not checklist.emergencyPreemptionClear:
        failed.append("emergency preemption")
    if not failed:
        return None
    return "Authorization refused. Safety bounds failed: " + ", ".join(failed) + "."


class AdvisoryRuleEngine:
    """
    Evaluates corridor conditions and ML forecasts against deterministic governance rules.
    Maintains recommendation lifecycle state, cryptographic dispatch orders, and audit logging.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._recommendations: Dict[str, AdvisoryRecommendation] = {}
        self._dispatch_orders: Dict[str, DispatchWorkOrder] = {}
        self.anomaly_detector = EnvironmentalAnomalyDetector()
        self._seed_initial_advisories()

    def reset_state(self):
        """Resets in-memory recommendations and dispatch orders to initial seed state."""
        with self._lock:
            self._recommendations.clear()
            self._dispatch_orders.clear()
            self._seed_initial_advisories()

    def _seed_initial_advisories(self):
        """Seeds realistic initial corridor advisories reflecting current forecasts and observations."""
        now = datetime.now(timezone.utc)

        # 1. Traffic Congestion Advisory with Full Decision Support Dossier
        rec_trf = AdvisoryRecommendation(
            recommendationId="REC-TRF-20260920-001",
            domain=RecommendationDomain.TRAFFIC,
            severity=RecommendationSeverity.WARNING,
            status=RecommendationStatus.ACTIVE,
            targetEntityId="urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
            title="Arterial Congestion Surge Predicted on Nagar Road Eastbound",
            description="Fixture record retained for dispatch tests. Not a forecast measurement and not served on the operator list.",
            triggerRule="RULE-TRF-CONGESTION-PREDICTED",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.PREDICTED,
                metricName="averageSpeedKmh",
                observedOrPredictedValue=0.0,
                threshold=20.0,
                unit="km/h",
                horizonMinutes=15,
                modelVersion="fixture",
                scenarioId="SCEN-INT-01",
                timestamp=now
            ),
            suggestedAction="Authorize deployment of SCEN-INT-01 (+10s Nagar Rd EB green split extension) to flush accumulated upstream queues from Ramwadi.",
            proposedChange=ProposedParameterChange(
                phaseId=1,
                parameter="greenSplitSec",
                currentValue=45.0,
                recommendedValue=55.0,
                unit="s"
            ),
            predictedImpact=None,
            safetyChecklist=SafetyConstraintChecklist(
                pedestrianPhaseSafe=True,
                maxWaitThresholdSafe=True,
                emergencyPreemptionClear=True,
                minGreenSatisfied=True
            ),
            topFeatures=[],
            isFixture=True,
            humanApprovalRequired=True,
            governanceNotice="Advisory only. Requires human verification and municipal authorization before any physical intervention.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer="System Rule Engine",
                    notes="Fixture record. Not served on the operator list."
                )
            ],
            createdAt=now,
            updatedAt=now
        )
        self._recommendations[rec_trf.recommendationId] = rec_trf

        # 2. Building Energy Peak Advisory with Dossier
        rec_nrg = AdvisoryRecommendation(
            recommendationId="REC-NRG-20260920-002",
            domain=RecommendationDomain.ENERGY,
            severity=RecommendationSeverity.WARNING,
            status=RecommendationStatus.ACTIVE,
            targetEntityId="urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            title="Commercial Peak Demand Threshold Approaching at Phoenix Marketcity",
            description="Fixture record retained for dispatch tests. Not a forecast measurement and not served on the operator list.",
            triggerRule="RULE-NRG-PEAK-SURGE",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.PREDICTED,
                metricName="electricalDemandKw",
                observedOrPredictedValue=0.0,
                threshold=4800.0,
                unit="kW",
                horizonMinutes=60,
                modelVersion="fixture",
                timestamp=now
            ),
            suggestedAction="Advise building management to stage commercial chiller compressors and adjust HVAC setpoint by +0.5 C between 14:00-17:00 IST to avert tariff surcharges.",
            proposedChange=ProposedParameterChange(
                phaseId=None,
                parameter="chillerSetpointCelsius",
                currentValue=21.5,
                recommendedValue=22.0,
                unit="C"
            ),
            predictedImpact=ConformalPredictedImpact(
                delayDeltaPct=-12.5,
                delayDeltaCI=[-15.0, -9.8],
                queueDeltaMeters=0.0,
                fuelSavedLitersPerHr=0.0
            ),
            safetyChecklist=SafetyConstraintChecklist(
                pedestrianPhaseSafe=True,
                maxWaitThresholdSafe=True,
                emergencyPreemptionClear=True,
                minGreenSatisfied=True
            ),
            topFeatures=[],
            isFixture=True,
            humanApprovalRequired=True,
            governanceNotice="Advisory only. Requires human verification and municipal authorization before any physical intervention.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer="System Rule Engine",
                    notes="Fixture record. Not served on the operator list."
                )
            ],
            createdAt=now,
            updatedAt=now
        )
        self._recommendations[rec_nrg.recommendationId] = rec_nrg

        # 3. Telemetry Gateway Stale Check
        rec_env = AdvisoryRecommendation(
            recommendationId="REC-ENV-20260920-003",
            domain=RecommendationDomain.ENVIRONMENT,
            severity=RecommendationSeverity.INFO,
            status=RecommendationStatus.ACTIVE,
            targetEntityId="urn:ngsi-ld:TrafficSensor:PUNE:DS-VN-EB-01",
            title="Sensor Telemetry Staleness Notice",
            description="Optical traffic sensor telemetry latency is nearing the 60-second threshold. Signal quality remains acceptable but requires monitoring.",
            triggerRule="RULE-ENV-STALE-TELEMETRY",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.REPLAY,
                metricName="telemetryLatencySeconds",
                observedOrPredictedValue=52.0,
                threshold=60.0,
                unit="s",
                confidenceScore=0.95,
                timestamp=now
            ),
            suggestedAction="Monitor telemetry buffer. If latency exceeds 60s, dispatch automated communication ping to optical detector gateway.",
            isFixture=True,
            humanApprovalRequired=True,
            governanceNotice="Advisory only. Requires human verification and municipal authorization before any physical intervention.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer="System Rule Engine",
                    notes="Informational notice: latency 52s approaching staleness boundary."
                )
            ],
            createdAt=now,
            updatedAt=now
        )
        self._recommendations[rec_env.recommendationId] = rec_env

    @staticmethod
    def _matches_scope(
        rec: AdvisoryRecommendation,
        allowed_entity_ids: Optional[Set[str]] = None,
        study_area_id: Optional[str] = None,
    ) -> bool:
        if not study_area_id or study_area_id == REFERENCE_STUDY_AREA_ID:
            if allowed_entity_ids is None:
                return True
        if allowed_entity_ids is None:
            return bool(study_area_id and study_area_id in rec.targetEntityId)
        short_id = rec.targetEntityId.split(":")[-1]
        return (
            rec.targetEntityId in allowed_entity_ids
            or short_id in allowed_entity_ids
            or bool(study_area_id and study_area_id in rec.targetEntityId)
        )

    def list_recommendations(
        self,
        domain: Optional[RecommendationDomain] = None,
        status: Optional[RecommendationStatus] = None,
        allowed_entity_ids: Optional[Set[str]] = None,
        study_area_id: Optional[str] = None,
    ) -> List[AdvisoryRecommendation]:
        """Lists all registered recommendations with optional domain, status, and study area filtering."""
        with self._lock:
            results = [
                r
                for r in self._recommendations.values()
                if not r.isFixture and self._matches_scope(r, allowed_entity_ids, study_area_id)
            ]
            if domain:
                results = [r for r in results if r.domain == domain]
            if status:
                results = [r for r in results if r.status == status]
            # Order by createdAt descending
            return sorted(results, key=lambda r: r.createdAt, reverse=True)

    def get_recommendation(self, rec_id: str) -> Optional[AdvisoryRecommendation]:
        """Retrieves a single recommendation by ID."""
        with self._lock:
            return self._recommendations.get(rec_id)

    def review_recommendation(
        self,
        rec_id: str,
        new_status: RecommendationStatus,
        reviewer: str,
        notes: Optional[str] = None,
        persist: bool = True,
    ) -> Optional[AdvisoryRecommendation]:
        """
        Executes a human review lifecycle transition (UNDER_REVIEW, ACKNOWLEDGED, DISMISSED)
        and preserves complete chronological audit history.
        """
        with self._lock:
            rec = self._recommendations.get(rec_id)
            if not rec:
                return None

            now = datetime.now(timezone.utc)
            audit_entry = AuditLogEntry(
                timestamp=now,
                previousStatus=rec.status,
                newStatus=new_status,
                reviewer=reviewer,
                notes=notes or f"Status transitioned from {rec.status} to {new_status}."
            )

            rec.status = new_status
            rec.updatedAt = now
            rec.auditTrail.append(audit_entry)
        if persist:
            self._persist_recommendation_to_db(rec)
        return rec

    def evaluate_rules(self) -> List[AdvisoryRecommendation]:
        """
        Evaluates active corridor state and current XGBoost forecasts to refresh recommendations.
        """
        with self._lock:
            now = datetime.now(timezone.utc)

            # Evaluate traffic forecast on SEG-NR-EB-01
            traffic_fc = forecast_service.get_traffic_forecast("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01")
            predicted_speed = float(traffic_fc.get("predictedValue", 22.0))
            traffic_model_ver = str(traffic_fc.get("modelVersion", "traffic-xgb-v1"))

            if predicted_speed < 20.0:
                rec_id = "REC-TRF-20260920-001"
                severity = RecommendationSeverity.CRITICAL if predicted_speed < 15.0 else RecommendationSeverity.WARNING
                if rec_id in self._recommendations:
                    rec = self._recommendations[rec_id]
                    rec.isFixture = False
                    rec.description = (
                        f"15-minute speed forecast projects arterial speed of {predicted_speed:.1f} km/h "
                        "below the 20.0 km/h congestion threshold."
                    )
                    rec.evidence.observedOrPredictedValue = predicted_speed
                    rec.evidence.modelVersion = traffic_model_ver
                    rec.evidence.confidenceScore = None
                    rec.evidence.timestamp = now
                    rec.predictedImpact = None
                    rec.topFeatures = []
                    rec.severity = severity
                    rec.updatedAt = now
                else:
                    new_rec = AdvisoryRecommendation(
                        recommendationId=rec_id,
                        domain=RecommendationDomain.TRAFFIC,
                        severity=severity,
                        status=RecommendationStatus.ACTIVE,
                        targetEntityId="urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
                        title="Arterial Congestion Surge Predicted on Nagar Road Eastbound",
                        description=f"15-minute speed forecast projects arterial speed of {predicted_speed:.1f} km/h below the 20.0 km/h congestion threshold.",
                        triggerRule="RULE-TRF-CONGESTION-PREDICTED",
                        evidence=RecommendationEvidence(
                            sourceMode=SourceMode.PREDICTED,
                            metricName="averageSpeedKmh",
                            observedOrPredictedValue=predicted_speed,
                            threshold=20.0,
                            unit="km/h",
                            horizonMinutes=15,
                            modelVersion=traffic_model_ver,
                            scenarioId="SCEN-INT-01",
                            timestamp=now
                        ),
                        suggestedAction="Evaluate SCEN-INT-01 in Scenario Studio to test green extension mitigation.",
                        humanApprovalRequired=True,
                        createdAt=now,
                        updatedAt=now
                    )
                    self._recommendations[rec_id] = new_rec

            # Evaluate energy forecast on BLD-PHOENIX-01
            energy_fc = forecast_service.get_energy_forecast("urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01")
            predicted_load = float(energy_fc.get("predictedValue", 4200.0))
            peak_thresh = float(energy_fc.get("peakThresholdKw", 4800.0))

            if predicted_load > peak_thresh:
                rec_id = "REC-NRG-20260920-002"
                if rec_id in self._recommendations:
                    rec = self._recommendations[rec_id]
                    rec.isFixture = False
                    rec.description = (
                        f"60-minute energy demand forecast projects electrical load of {predicted_load:.1f} kW, "
                        f"crossing the {peak_thresh:.0f} kW elevated demand advisory threshold."
                    )
                    rec.evidence.observedOrPredictedValue = predicted_load
                    rec.evidence.timestamp = now
                    rec.updatedAt = now
                else:
                    new_energy_rec = AdvisoryRecommendation(
                        recommendationId=rec_id,
                        domain=RecommendationDomain.ENERGY,
                        severity=RecommendationSeverity.WARNING,
                        status=RecommendationStatus.ACTIVE,
                        targetEntityId="urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
                        title="Commercial Peak Demand Threshold Approaching at Phoenix Marketcity",
                        description=f"60-minute energy demand forecast projects electrical load of {predicted_load:.1f} kW, crossing the {peak_thresh:.0f} kW elevated demand advisory threshold (contract capacity: 6,800 kW).",
                        triggerRule="RULE-NRG-PEAK-SURGE",
                        evidence=RecommendationEvidence(
                            sourceMode=SourceMode.PREDICTED,
                            metricName="electricalDemandKw",
                            observedOrPredictedValue=predicted_load,
                            threshold=peak_thresh,
                            unit="kW",
                            horizonMinutes=60,
                            modelVersion=str(energy_fc.get("modelVersion", "energy-xgb-v1")),
                            confidenceScore=0.92,
                            timestamp=now
                        ),
                        suggestedAction="Advise building management to stage commercial chiller compressors and adjust HVAC setpoint by +0.5°C between 14:00-17:00 IST to avert tariff surcharges.",
                        humanApprovalRequired=True,
                        governanceNotice="Advisory only. Requires human verification and municipal authorization before any physical intervention.",
                        auditTrail=[
                            AuditLogEntry(
                                timestamp=now,
                                previousStatus=RecommendationStatus.ACTIVE,
                                newStatus=RecommendationStatus.ACTIVE,
                                reviewer="System Rule Engine",
                                notes=f"Automated trigger: 60-min load forecast {predicted_load:.1f} kW exceeded {peak_thresh:.0f} kW limit."
                            )
                        ],
                        createdAt=now,
                        updatedAt=now
                    )
                    self._recommendations[rec_id] = new_energy_rec

            # Persist evaluated non-fixture recommendations
            for rec in self._recommendations.values():
                if not rec.isFixture:
                    self._persist_recommendation_to_db(rec)

            return list(self._recommendations.values())

    async def evaluate_rules_async(
        self,
        study_area_id: Optional[str] = None,
        allowed_entity_ids: Optional[Set[str]] = None,
        session: Optional[AsyncSession] = None,
    ) -> List[AdvisoryRecommendation]:
        """
        Async study-area-aware rule evaluation. Persists evaluated dossiers via AsyncSession.
        For non-reference study areas, evaluates registered corridor segments and buildings
        instead of emitting reference Pune recommendations.
        """
        target_area = (study_area_id or REFERENCE_STUDY_AREA_ID).strip() or REFERENCE_STUDY_AREA_ID
        if target_area == REFERENCE_STUDY_AREA_ID:
            self.evaluate_rules()
            for rec in list(self._recommendations.values()):
                if not rec.isFixture:
                    await self.persist_recommendation_to_db_async(rec, session=session)
            return self.list_recommendations()

        async def _eval_custom(db_sess: AsyncSession) -> Tuple[List[Tuple[str, str]], List[Tuple[str, str, float]]]:
            seg_res = await db_sess.execute(
                text("SELECT id, name FROM road_segments WHERE study_area_id = :sa_id ORDER BY id ASC LIMIT 3"),
                {"sa_id": target_area},
            )
            bld_res = await db_sess.execute(
                text("SELECT id, name, contract_demand_kw FROM building_zones WHERE study_area_id = :sa_id ORDER BY contract_demand_kw DESC LIMIT 2"),
                {"sa_id": target_area},
            )
            return (
                [(str(r[0]), str(r[1])) for r in seg_res.fetchall()],
                [(str(r[0]), str(r[1]), float(r[2] or 4800.0)) for r in bld_res.fetchall()],
            )

        if session is not None:
            segments, buildings = await _eval_custom(session)
        else:
            async with AsyncSessionLocal() as own_sess:
                segments, buildings = await _eval_custom(own_sess)

        slug = re.sub(r"[^A-Za-z0-9]+", "-", target_area.split(":")[-1]).strip("-").upper()[:12] or "CORR"
        now = datetime.now(timezone.utc)
        created_or_updated: List[AdvisoryRecommendation] = []

        for idx, (seg_id, seg_name) in enumerate(segments):
            traffic_fc = forecast_service.get_traffic_forecast(seg_id)
            predicted_speed = float(traffic_fc.get("predictedValue", 25.0))
            if predicted_speed < 20.0:
                rec_id = f"REC-TRF-{slug}-{idx + 1:02d}"
                severity = RecommendationSeverity.CRITICAL if predicted_speed < 15.0 else RecommendationSeverity.WARNING
                new_rec = AdvisoryRecommendation(
                    recommendationId=rec_id,
                    domain=RecommendationDomain.TRAFFIC,
                    severity=severity,
                    status=RecommendationStatus.ACTIVE,
                    targetEntityId=seg_id,
                    title=f"Arterial Congestion Surge Predicted on {seg_name}",
                    description=f"15-minute speed forecast projects speed of {predicted_speed:.1f} km/h below 20.0 km/h threshold.",
                    triggerRule="RULE-TRF-CONGESTION-PREDICTED",
                    evidence=RecommendationEvidence(
                        sourceMode=SourceMode.PREDICTED,
                        metricName="averageSpeedKmh",
                        observedOrPredictedValue=predicted_speed,
                        threshold=20.0,
                        unit="km/h",
                        horizonMinutes=15,
                        modelVersion=str(traffic_fc.get("modelVersion", "traffic-xgb-v1")),
                        scenarioId="SCEN-INT-01",
                        timestamp=now,
                    ),
                    suggestedAction="Evaluate mitigation timing adjustments in Scenario Studio prior to field approval.",
                    humanApprovalRequired=True,
                    createdAt=now,
                    updatedAt=now,
                )
                with self._lock:
                    self._recommendations[rec_id] = new_rec
                created_or_updated.append(new_rec)

        for idx, (bld_id, bld_name, contract_kw) in enumerate(buildings):
            energy_fc = forecast_service.get_energy_forecast(bld_id)
            predicted_load = float(energy_fc.get("predictedValue", 0.0))
            peak_thresh = float(energy_fc.get("peakThresholdKw", max(1000.0, contract_kw * 0.85)))
            if predicted_load > peak_thresh:
                rec_id = f"REC-NRG-{slug}-{idx + 1:02d}"
                new_rec = AdvisoryRecommendation(
                    recommendationId=rec_id,
                    domain=RecommendationDomain.ENERGY,
                    severity=RecommendationSeverity.WARNING,
                    status=RecommendationStatus.ACTIVE,
                    targetEntityId=bld_id,
                    title=f"Commercial Peak Demand Threshold Approaching at {bld_name}",
                    description=f"60-minute electrical load forecast projects {predicted_load:.1f} kW above {peak_thresh:.0f} kW threshold.",
                    triggerRule="RULE-NRG-PEAK-SURGE",
                    evidence=RecommendationEvidence(
                        sourceMode=SourceMode.PREDICTED,
                        metricName="electricalDemandKw",
                        observedOrPredictedValue=predicted_load,
                        threshold=peak_thresh,
                        unit="kW",
                        horizonMinutes=60,
                        modelVersion=str(energy_fc.get("modelVersion", "energy-xgb-v1")),
                        timestamp=now,
                    ),
                    suggestedAction="Coordinate demand-response load staging with facility operations team.",
                    humanApprovalRequired=True,
                    createdAt=now,
                    updatedAt=now,
                )
                with self._lock:
                    self._recommendations[rec_id] = new_rec
                created_or_updated.append(new_rec)

        for rec in created_or_updated:
            await self.persist_recommendation_to_db_async(rec, session=session)

        return self.list_recommendations(allowed_entity_ids=allowed_entity_ids, study_area_id=target_area)

    def generate_webster_timing_advisory(
        self,
        intersection_id: str = "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
        approaches: Optional[List[ApproachDemand]] = None,
        baseline_cycle_sec: int = 90
    ) -> AdvisoryRecommendation:
        """
        Computes optimal Webster signal timing plan and generates an advisory recommendation
        with detailed phase splits, degree of saturation, pedestrian clearance verification, and delay reduction.
        """
        now = datetime.now(timezone.utc)
        if not approaches:
            approaches = [
                ApproachDemand(approach_id="APP-NR-EB", description="Nagar Road EB Approach", flow_vph=1450.0, lanes=3, min_green_sec=20.0, crosswalk_width_m=16.0),
                ApproachDemand(approach_id="APP-NR-WB", description="Nagar Road WB Approach", flow_vph=1380.0, lanes=3, min_green_sec=20.0, crosswalk_width_m=16.0),
                ApproachDemand(approach_id="APP-VN-NB", description="Viman Nagar Northbound Approach", flow_vph=720.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
                ApproachDemand(approach_id="APP-VN-SB", description="Viman Nagar Southbound Approach", flow_vph=680.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0)
            ]

        plan = webster_optimizer.compute_optimal_timing(
            intersection_id=intersection_id,
            approaches=approaches,
            baseline_cycle_sec=baseline_cycle_sec
        )

        ped_ok = bool(plan.safety_validation.get("pedestrianInvariantVerified"))
        min_green_ok = bool(plan.safety_validation.get("minGreenSatisfied"))
        max_saturation = float(plan.safety_validation.get("maxSaturation", 1.0))
        saturation_ok = max_saturation <= 0.85
        if ped_ok and min_green_ok and saturation_ok:
            suggested_action = (
                f"Authorize deployment of {plan.target_cycle_sec}s timing plan. "
                "Verified: pedestrian crosswalk clearance invariant met on all phases, "
                "minimum green satisfied, max saturation x <= 0.85. "
                "Human authorization is required before any field action."
            )
        else:
            reasons: List[str] = []
            if not ped_ok:
                reasons.append("pedestrian clearance failed")
            if not min_green_ok:
                reasons.append("minimum green failed")
            if not saturation_ok:
                reasons.append(f"max saturation {max_saturation:.3f} exceeds 0.85")
            suggested_action = (
                f"Do not authorize the {plan.target_cycle_sec}s timing plan. "
                f"Safety bounds failed: {', '.join(reasons)}."
            )

        phase_summary = ", ".join(
            f"Phase {p.phase_id} ({p.approach_id}): {p.green_sec}s green (x={p.saturation_x:.2f})"
            for p in plan.phases
        )

        rec = AdvisoryRecommendation(
            recommendationId=plan.recommendation_id,
            domain=RecommendationDomain.TRAFFIC,
            severity=RecommendationSeverity.WARNING,
            status=RecommendationStatus.ACTIVE,
            targetEntityId=intersection_id,
            title=f"Webster Optimal Signal Timing Plan for {intersection_id.split(':')[-1]}",
            description=(
                f"Webster delay minimization computes target cycle {plan.target_cycle_sec}s "
                f"(baseline: {plan.baseline_cycle_sec}s). Splits: {phase_summary}. "
                f"Projected delay reduction: {plan.estimated_delay_reduction_sec:.1f}s/veh ({plan.estimated_delay_reduction_pct:.1f}%)."
            ),
            triggerRule="RULE-TRF-WEBSTER-OPTIMIZATION",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.PREDICTED,
                metricName="averageDelaySec",
                observedOrPredictedValue=plan.optimal_delay_sec_veh,
                threshold=plan.baseline_delay_sec_veh,
                unit="s",
                horizonMinutes=15,
                modelVersion="webster-constrained-v2.1",
                timestamp=now
            ),
            suggestedAction=suggested_action,
            proposedChange=ProposedParameterChange(
                phaseId=plan.phases[0].phase_id if plan.phases else 1,
                parameter="greenSplitSec",
                currentValue=float(plan.phases[0].baseline_green_sec) if plan.phases else 0.0,
                recommendedValue=float(plan.phases[0].green_sec) if plan.phases else 0.0,
                unit="s"
            ),
            predictedImpact=ConformalPredictedImpact(
                delayDeltaPct=-round(plan.estimated_delay_reduction_pct, 1)
            ),
            safetyChecklist=SafetyConstraintChecklist(
                pedestrianPhaseSafe=ped_ok,
                maxWaitThresholdSafe=saturation_ok,
                emergencyPreemptionClear=True,
                minGreenSatisfied=min_green_ok
            ),
            topFeatures=[],
            humanApprovalRequired=True,
            governanceNotice="Advisory only. Requires human verification and municipal authorization before any physical intervention.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer="Webster Optimization Engine",
                    notes=(
                        f"Calculated optimal cycle {plan.target_cycle_sec}s with delay reduction {plan.estimated_delay_reduction_sec:.1f}s/veh. "
                        f"Safety validation: max saturation={plan.safety_validation['maxSaturation']}, ped_cleared={plan.safety_validation['pedestrianInvariantVerified']}."
                    )
                )
            ],
            createdAt=now,
            updatedAt=now
        )

        with self._lock:
            self._recommendations[rec.recommendationId] = rec
        self._persist_recommendation_to_db(rec)
        return rec

    def authorize_advisory(
        self,
        rec_id: str,
        request: AuthorizeAdvisoryRequest,
        persist: bool = True,
    ) -> Optional[Tuple[AdvisoryRecommendation, DispatchWorkOrder]]:
        """
        Executes municipal dispatcher authorization workflow for an advisory recommendation.
        Calculates a cryptographic SHA-256 tamper-evident hash, generates an official
        Municipal Dispatch Order (MDO-YYYYMMDD-XXXX), and records an immutable audit entry.
        Strict non-actuation invariant is preserved: recommendations remain advisory.
        """
        with self._lock:
            if request.decision != RecommendationStatus.ACKNOWLEDGED:
                raise ValueError(
                    "Only ACKNOWLEDGED decisions may issue a municipal dispatch work order. "
                    "Use /review for UNDER_REVIEW or DISMISSED transitions."
                )
            rec = self._recommendations.get(rec_id)
            if not rec:
                return None
            bound_failure = safety_bound_failure(rec.safetyChecklist)
            if bound_failure:
                raise SafetyBoundRejected(bound_failure)

            now = datetime.now(timezone.utc)
            date_str = now.strftime("%Y%m%d")

            # Canonical representation for tamper-evident cryptographic hash
            target_entity = rec.targetEntityId
            param_str = (
                f"{rec.proposedChange.parameter}={rec.proposedChange.recommendedValue}"
                if rec.proposedChange else "DEFAULT"
            )
            # Resolve dual-control officer credentials with backward compatibility
            if request.primarySubject and request.concurringSubject and request.primaryOfficer and request.concurringOfficer:
                p_name = request.primarySubject
                p_badge = request.primaryOfficer.badgeId
                c_name = request.concurringSubject
                c_badge = request.concurringOfficer.badgeId
                auth_by_str = f"{p_name} & {c_name}"
                badge_str = f"{p_badge} + {c_badge}"
                canonical_manifest = (
                    f"REC:{rec.recommendationId}|ENTITY:{target_entity}|"
                    f"P_SUB:{p_name}|P_BADGE:{p_badge}|C_SUB:{c_name}|C_BADGE:{c_badge}|"
                    f"SHIFT:{request.shiftId}|DECISION:{request.decision}|"
                    f"PARAMS:{param_str}|TIME:{now.isoformat()}"
                )
            elif request.primaryOfficer and request.concurringOfficer:
                p_name = request.primaryOfficer.officerName
                p_badge = request.primaryOfficer.badgeId
                c_name = request.concurringOfficer.officerName
                c_badge = request.concurringOfficer.badgeId
                auth_by_str = f"{p_name} & {c_name}"
                badge_str = f"{p_badge} + {c_badge}"
                canonical_manifest = (
                    f"REC:{rec.recommendationId}|ENTITY:{target_entity}|"
                    f"P_BADGE:{p_badge}|P_NAME:{p_name}|C_BADGE:{c_badge}|C_NAME:{c_name}|"
                    f"SHIFT:{request.shiftId}|DECISION:{request.decision}|"
                    f"PARAMS:{param_str}|TIME:{now.isoformat()}"
                )
            else:
                auth_by_str = request.reviewer or (request.primaryOfficer.officerName if request.primaryOfficer else "Municipal Officer")
                badge_str = request.badgeId or (request.primaryOfficer.badgeId if request.primaryOfficer else "BADGE-DEFAULT")
                canonical_manifest = (
                    f"REC:{rec.recommendationId}|ENTITY:{target_entity}|BADGE:{badge_str}|"
                    f"SHIFT:{request.shiftId}|REVIEWER:{auth_by_str}|DECISION:{request.decision}|"
                    f"PARAMS:{param_str}|TIME:{now.isoformat()}"
                )

            tamper_evident_hash = hashlib.sha256(canonical_manifest.encode("utf-8")).hexdigest()
            dispatch_order_id = f"MDO-{date_str}-{tamper_evident_hash[:8].upper()}"

            dispatch_order = DispatchWorkOrder(
                dispatchOrderId=dispatch_order_id,
                recommendationId=rec.recommendationId,
                targetEntityId=target_entity,
                authorizedBy=auth_by_str,
                badgeId=badge_str,
                shiftId=request.shiftId,
                issuedAt=now,
                decision=request.decision,
                primaryOfficer=request.primaryOfficer,
                concurringOfficer=request.concurringOfficer,
                proposedChange=rec.proposedChange,
                predictedImpact=rec.predictedImpact,
                safetyChecklist=rec.safetyChecklist,
                notes=request.notes,
                tamperEvidentHash=tamper_evident_hash,
                governanceDisclaimer=(
                    "Advisory decision support only. Requires physical dispatch confirmation "
                    "by field maintenance personnel outside the platform."
                )
            )

            # Capture previous status before mutation to preserve audit fidelity
            previous_status = rec.status

            # Update recommendation state
            rec.status = request.decision
            rec.dispatchOrderId = dispatch_order_id
            rec.tamperEvidentHash = tamper_evident_hash
            rec.updatedAt = now

            # Append audit trail entry
            audit_entry = AuditLogEntry(
                timestamp=now,
                previousStatus=previous_status,
                newStatus=request.decision,
                reviewer=f"{auth_by_str} (Badge: {badge_str}, Shift: {request.shiftId})",
                notes=request.notes or f"Official municipal dispatch order generated: {dispatch_order_id}."
            )
            rec.auditTrail.append(audit_entry)

            self._dispatch_orders[rec.recommendationId] = dispatch_order
        if persist:
            self._persist_recommendation_to_db(rec)
        return rec, dispatch_order

    def get_dispatch_order(self, rec_id: str) -> Optional[DispatchWorkOrder]:
        """Retrieves an active or historical dispatch work order for a recommendation."""
        with self._lock:
            return self._dispatch_orders.get(rec_id)

    async def reload_dispatch_order(
        self,
        rec_id: str,
        session: Optional[AsyncSession] = None
    ) -> Optional[DispatchWorkOrder]:
        """
        Reloads a dispatch order from advisory_audit_log for a specific recommendation if present.
        """
        await self.reload_persisted_state(session=session, target_rec_id=rec_id)
        with self._lock:
            return self._dispatch_orders.get(rec_id)

    async def sync_recommendation_status(
        self,
        rec_id: str,
        session: Optional[AsyncSession] = None
    ) -> None:
        """
        Synchronizes an in-memory recommendation's status with its latest audit log record.
        """
        await self.reload_persisted_state(session=session, target_rec_id=rec_id)

    async def reload_persisted_state(
        self,
        session: Optional[AsyncSession] = None,
        target_rec_id: Optional[str] = None
    ) -> int:
        """
        Queries advisory_audit_log to restore recommendation status and reconstruct DispatchWorkOrder instances.
        Ensures persisted dispatch orders and recommendation statuses survive process restarts.
        """
        from backend.core.database import AsyncSessionLocal
        close_session = False
        if session is None:
            session = AsyncSessionLocal()
            close_session = True

        reloaded_count = 0
        try:
            # 1. Reload persisted non-fixture advisory dossiers first
            try:
                if target_rec_id:
                    rec_query = text("""
                        SELECT recommendation_id, payload_json
                        FROM advisory_recommendations
                        WHERE recommendation_id = :rec_id AND is_fixture = 0
                    """)
                    rec_res = await session.execute(rec_query, {"rec_id": target_rec_id})
                else:
                    rec_query = text("""
                        SELECT recommendation_id, payload_json
                        FROM advisory_recommendations
                        WHERE is_fixture = 0
                        ORDER BY updated_at DESC
                    """)
                    rec_res = await session.execute(rec_query)

                rec_rows = rec_res.fetchall()
                with self._lock:
                    for rec_row in rec_rows:
                        r_id = str(rec_row[0])
                        raw_payload = rec_row[1]
                        if r_id in self._recommendations and not self._recommendations[r_id].isFixture:
                            continue
                        try:
                            data = json.loads(raw_payload) if isinstance(raw_payload, str) else raw_payload
                            restored = AdvisoryRecommendation(**data)
                            restored.isFixture = False
                            self._recommendations[r_id] = restored
                        except Exception:
                            continue
            except Exception:
                pass

            if target_rec_id:
                query = text("""
                    SELECT recommendation_id, target_entity_id, new_status,
                           authorized_by, badge_id, shift_id, justification_notes,
                           dispatch_order_id, dispatch_payload_json, tamper_evident_hash,
                           created_at
                    FROM advisory_audit_log
                    WHERE recommendation_id = :rec_id
                      AND action_type = 'MUNICIPAL_DISPATCH_AUTHORIZATION'
                    ORDER BY id ASC
                """)
                res = await session.execute(query, {"rec_id": target_rec_id})
            else:
                query = text("""
                    SELECT recommendation_id, target_entity_id, new_status,
                           authorized_by, badge_id, shift_id, justification_notes,
                           dispatch_order_id, dispatch_payload_json, tamper_evident_hash,
                           created_at
                    FROM advisory_audit_log
                    WHERE action_type = 'MUNICIPAL_DISPATCH_AUTHORIZATION'
                    ORDER BY id ASC
                """)
                res = await session.execute(query)

            rows = res.fetchall()
            with self._lock:
                for r in rows:
                    rec_id = r[0]
                    target_entity_id = r[1]
                    new_status_str = r[2]
                    authorized_by = r[3]
                    badge_id = r[4]
                    shift_id = r[5]
                    notes = r[6]
                    dispatch_order_id = r[7]
                    payload_json = r[8]
                    tamper_hash = r[9]
                    ts = r[10]

                    if isinstance(ts, datetime):
                        issued_dt = ts
                    elif isinstance(ts, str):
                        try:
                            issued_dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                        except Exception:
                            issued_dt = datetime.now(timezone.utc)
                    else:
                        issued_dt = datetime.now(timezone.utc)

                    try:
                        enum_status = RecommendationStatus(new_status_str)
                    except Exception:
                        enum_status = RecommendationStatus.ACKNOWLEDGED

                    rec = self._recommendations.get(rec_id)
                    if rec:
                        rec.status = enum_status
                        rec.dispatchOrderId = dispatch_order_id
                        rec.tamperEvidentHash = tamper_hash
                        rec.updatedAt = issued_dt

                    payload_dict = {}
                    if payload_json:
                        try:
                            payload_dict = json.loads(payload_json) if isinstance(payload_json, str) else payload_json
                        except Exception:
                            payload_dict = {}

                    primary_off = None
                    if payload_dict.get("primaryOfficer"):
                        try:
                            primary_off = OfficerCredentials(**payload_dict["primaryOfficer"])
                        except Exception:
                            primary_off = None

                    concurring_off = None
                    if payload_dict.get("concurringOfficer"):
                        try:
                            concurring_off = OfficerCredentials(**payload_dict["concurringOfficer"])
                        except Exception:
                            concurring_off = None

                    prop_change = None
                    if payload_dict.get("proposedChange"):
                        try:
                            prop_change = ProposedParameterChange(**payload_dict["proposedChange"])
                        except Exception:
                            prop_change = None
                    elif rec and rec.proposedChange:
                        prop_change = rec.proposedChange

                    pred_impact = None
                    if payload_dict.get("predictedImpact"):
                        try:
                            pred_impact = ConformalPredictedImpact(**payload_dict["predictedImpact"])
                        except Exception:
                            pred_impact = None
                    elif rec and rec.predictedImpact:
                        pred_impact = rec.predictedImpact

                    safety_check = None
                    if payload_dict.get("safetyChecklist"):
                        try:
                            safety_check = SafetyConstraintChecklist(**payload_dict["safetyChecklist"])
                        except Exception:
                            safety_check = None
                    elif rec and rec.safetyChecklist:
                        safety_check = rec.safetyChecklist

                    work_order = DispatchWorkOrder(
                        dispatchOrderId=dispatch_order_id,
                        recommendationId=rec_id,
                        targetEntityId=target_entity_id,
                        authorizedBy=authorized_by,
                        badgeId=badge_id,
                        shiftId=shift_id,
                        issuedAt=issued_dt,
                        decision=enum_status,
                        primaryOfficer=primary_off,
                        concurringOfficer=concurring_off,
                        proposedChange=prop_change,
                        predictedImpact=pred_impact,
                        safetyChecklist=safety_check,
                        notes=notes,
                        tamperEvidentHash=tamper_hash,
                        governanceDisclaimer=(
                            "Advisory decision support only. Requires physical dispatch confirmation "
                            "by field maintenance personnel outside the platform."
                        )
                    )
                    self._dispatch_orders[rec_id] = work_order
                    reloaded_count += 1
        except Exception as err:
            logger.warning("Error reloading advisory dispatch state from database: %s", err)
        finally:
            if close_session and session:
                await session.close()

        return reloaded_count

    def list_dispatch_orders(self) -> List[DispatchWorkOrder]:
        """Lists all registered dispatch work orders chronologically."""
        with self._lock:
            return sorted(self._dispatch_orders.values(), key=lambda o: o.issuedAt, reverse=True)

    def evaluate_environmental_reading(
        self,
        sensor_id: str,
        pm25: float,
        pm10: Optional[float] = None,
        aqi: Optional[float] = None,
        ambient_temp_c: Optional[float] = None
    ) -> Optional[AdvisoryRecommendation]:
        """
        Evaluates an environmental sensor reading using Isolation Forest and Z-scores.
        If an anomaly is detected, creates or updates an environmental advisory recommendation.
        """
        eval_result = self.anomaly_detector.evaluate_reading(
            sensor_id=sensor_id,
            pm25=pm25,
            pm10=pm10,
            aqi=aqi,
            ambient_temp_c=ambient_temp_c
        )

        if not eval_result["isAnomaly"]:
            return None

        now = datetime.now(timezone.utc)
        rec_id = f"REC-ENV-ANOMALY-{sensor_id.split(':')[-1]}"
        sev = (
            RecommendationSeverity.CRITICAL
            if eval_result["severity"] == "CRITICAL"
            else RecommendationSeverity.WARNING
        )

        rec = AdvisoryRecommendation(
            recommendationId=rec_id,
            domain=RecommendationDomain.ENVIRONMENT,
            severity=sev,
            status=RecommendationStatus.ACTIVE,
            targetEntityId=sensor_id,
            title=f"Air Quality Anomaly Detected at {sensor_id.split(':')[-1]}",
            description="; ".join(eval_result["reasons"]),
            triggerRule="RULE-ENV-ISOLATION-ANOMALY",
            evidence=RecommendationEvidence(
                sourceMode=SourceMode.SIMULATION,
                metricName="pm25UgM3",
                observedOrPredictedValue=pm25,
                threshold=60.0,
                unit="ug/m3",
                confidenceScore=0.94,
                timestamp=now
            ),
            suggestedAction="Advise municipal ward officer to investigate localized particulate source and alert commercial buildings to engage indoor HEPA filtration stages.",
            humanApprovalRequired=True,
            governanceNotice="Advisory only. Requires human verification before issuing public health advisories.",
            auditTrail=[
                AuditLogEntry(
                    timestamp=now,
                    previousStatus=RecommendationStatus.ACTIVE,
                    newStatus=RecommendationStatus.ACTIVE,
                    reviewer="System Anomaly Engine",
                    notes=f"Anomaly detected: {eval_result['severity']} (Z-score: {eval_result['zScore']})"
                )
            ],
            createdAt=now,
            updatedAt=now
        )

        with self._lock:
            self._recommendations[rec_id] = rec
        self._persist_recommendation_to_db(rec)
        return rec

    async def persist_recommendation_to_db_async(
        self,
        rec: AdvisoryRecommendation,
        session: Optional[AsyncSession] = None,
    ) -> None:
        """Persists non-fixture advisory dossiers via async SQLAlchemy (PostgreSQL or SQLite)."""
        if rec.isFixture:
            return

        payload_str = json.dumps(rec.model_dump(mode="json"))
        domain_val = rec.domain.value if hasattr(rec.domain, "value") else str(rec.domain)
        status_val = rec.status.value if hasattr(rec.status, "value") else str(rec.status)
        created_val = rec.createdAt
        updated_val = rec.updatedAt
        is_pg = get_active_backend() == "postgresql"

        async def _exec(db_sess: AsyncSession) -> None:
            if is_pg:
                stmt = text(
                    """
                    INSERT INTO advisory_recommendations (
                        recommendation_id, domain, status, is_fixture,
                        payload_json, created_at, updated_at
                    ) VALUES (
                        :rec_id, :domain, :status, 0,
                        :payload_json, :created_at, :updated_at
                    )
                    ON CONFLICT (recommendation_id) DO UPDATE SET
                        domain = EXCLUDED.domain,
                        status = EXCLUDED.status,
                        is_fixture = 0,
                        payload_json = EXCLUDED.payload_json,
                        updated_at = EXCLUDED.updated_at
                    """
                )
            else:
                stmt = text(
                    """
                    INSERT OR REPLACE INTO advisory_recommendations (
                        recommendation_id, domain, status, is_fixture,
                        payload_json, created_at, updated_at
                    ) VALUES (
                        :rec_id, :domain, :status, 0,
                        :payload_json, :created_at, :updated_at
                    )
                    """
                )
            await db_sess.execute(
                stmt,
                {
                    "rec_id": rec.recommendationId,
                    "domain": domain_val,
                    "status": status_val,
                    "payload_json": payload_str,
                    "created_at": created_val if is_pg else created_val.isoformat(),
                    "updated_at": updated_val if is_pg else updated_val.isoformat(),
                },
            )

        try:
            if session is not None:
                await _exec(session)
            else:
                async with AsyncSessionLocal() as own_sess:
                    await _exec(own_sess)
                    await own_sess.commit()
        except Exception as err:
            logger.debug("Best-effort advisory dossier persistence skipped: %s", err)

    def _persist_recommendation_to_db(self, rec: AdvisoryRecommendation) -> None:
        """Synchronous persistence wrapper delegating to async SQLAlchemy persistence."""
        if rec.isFixture:
            return
        try:
            _run_coro_sync(self.persist_recommendation_to_db_async(rec))
        except Exception as err:
            logger.debug("Best-effort advisory dossier persistence skipped: %s", err)

    def add_custom_recommendation(self, rec: AdvisoryRecommendation) -> AdvisoryRecommendation:
        """Inserts or updates a custom advisory recommendation thread-safely."""
        with self._lock:
            self._recommendations[rec.recommendationId] = rec
        self._persist_recommendation_to_db(rec)
        return rec

    def get_summary(
        self,
        allowed_entity_ids: Optional[Set[str]] = None,
        study_area_id: Optional[str] = None,
    ) -> AdvisorySummary:
        """Returns aggregated counters of recommendations across severity, domain, and study area."""
        with self._lock:
            active = [
                r for r in self._recommendations.values()
                if (
                    r.status == RecommendationStatus.ACTIVE
                    and not r.isFixture
                    and self._matches_scope(r, allowed_entity_ids, study_area_id)
                )
            ]
            crit = sum(1 for r in active if r.severity == RecommendationSeverity.CRITICAL)
            warn = sum(1 for r in active if r.severity == RecommendationSeverity.WARNING)
            info = sum(1 for r in active if r.severity == RecommendationSeverity.INFO)

            by_domain = {
                RecommendationDomain.TRAFFIC.value: sum(1 for r in active if r.domain == RecommendationDomain.TRAFFIC),
                RecommendationDomain.ENERGY.value: sum(1 for r in active if r.domain == RecommendationDomain.ENERGY),
                RecommendationDomain.ENVIRONMENT.value: sum(1 for r in active if r.domain == RecommendationDomain.ENVIRONMENT),
            }

            return AdvisorySummary(
                totalActive=len(active),
                criticalCount=crit,
                warningCount=warn,
                infoCount=info,
                byDomain=by_domain
            )


# Global singleton rule engine instance
rule_engine = AdvisoryRuleEngine()
