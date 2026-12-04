"""
test_signal_optimizer.py

Hermetic unit test suite for the Webster Delay-Minimizing Adaptive Signal Timing
Optimization Engine (TASK-02), verifying:
- Webster optimal cycle calculation (C_0 = (1.5L + 5) / (1 - Y))
- Pedestrian crosswalk clearance invariant (g_j >= crosswalk_width / 1.2 m/s)
- Saturation degree cap enforcement (x_j <= 0.85)
- Conservation of cycle time (sum(g_j) + L == C)
- Delay reduction estimation against baseline fixed plans
- REST API endpoint contracts (/traffic/optimizer/webster, /traffic/intersection/{id}/optimal-timing)
- Advisory Rule Engine integration
"""

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services.signal_optimizer import (
    ApproachDemand,
    SignalConstraints,
    WebsterSignalOptimizer,
    webster_optimizer
)
from backend.services.rule_engine import AdvisoryRuleEngine

client = TestClient(app)


def test_webster_balanced_flow():
    """Verifies Webster optimization under symmetric 4-phase arterial flow."""
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("APP-EB", "Eastbound Through", 800.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("APP-WB", "Westbound Through", 800.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("APP-NB", "Northbound Approach", 350.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=12.0),
        ApproachDemand("APP-SB", "Southbound Approach", 350.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=12.0)
    ]

    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-BALANCED-01",
        approaches=approaches,
        baseline_cycle_sec=90
    )

    # 1. Cycle length bounds [60, 150]
    assert 60 <= plan.target_cycle_sec <= 150

    # 2. Conservation of cycle time: sum(green) + lost_time == target_cycle
    total_green = sum(p.green_sec for p in plan.phases)
    assert total_green + plan.total_lost_time_sec == plan.target_cycle_sec

    # 3. All pedestrian crosswalk clearance invariants verified
    assert plan.safety_validation["pedestrianInvariantVerified"] is True
    for p in plan.phases:
        assert p.green_sec >= p.ped_clearance_sec

    # 4. Cycle is safely bounded
    assert plan.safety_validation["cycleBounded"] is True


def test_pedestrian_invariant_enforcement_zero_vehicle_flow():
    """
    CRITICAL SAFETY TEST:
    Ensures that pedestrian crosswalk clearance is NEVER truncated or compromised,
    even if an approach has nearly zero vehicular demand.
    """
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("APP-EB", "Heavy Arterial Eastbound", 1200.0, lanes=3, min_green_sec=20.0, crosswalk_width_m=16.0),
        ApproachDemand("APP-WB", "Heavy Arterial Westbound", 1150.0, lanes=3, min_green_sec=20.0, crosswalk_width_m=16.0),
        ApproachDemand("APP-NB", "Minor Side-Street North", 40.0, lanes=1, min_green_sec=10.0, crosswalk_width_m=18.0), # 18m crosswalk -> 15s clearance
        ApproachDemand("APP-SB", "Minor Side-Street South", 30.0, lanes=1, min_green_sec=10.0, crosswalk_width_m=18.0)  # 18m crosswalk -> 15s clearance
    ]

    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-PED-SAFETY-01",
        approaches=approaches,
        baseline_cycle_sec=90
    )

    # Minimum clearance for 18m width at 1.2 m/s = 15s
    nb_phase = next(p for p in plan.phases if p.approach_id == "APP-NB")
    sb_phase = next(p for p in plan.phases if p.approach_id == "APP-SB")

    assert nb_phase.green_sec >= 15
    assert sb_phase.green_sec >= 15
    assert plan.safety_validation["pedestrianInvariantVerified"] is True


def test_saturation_cap_under_heavy_congestion():
    """
    Verifies that when approach flows are heavy, the optimizer expands green time
    to cap the degree of saturation.
    """
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("APP-1", "Phase 1", 900.0, lanes=2, saturation_flow_vph_lane=1800.0),
        ApproachDemand("APP-2", "Phase 2", 850.0, lanes=2, saturation_flow_vph_lane=1800.0),
        ApproachDemand("APP-3", "Phase 3", 400.0, lanes=2, saturation_flow_vph_lane=1800.0),
        ApproachDemand("APP-4", "Phase 4", 350.0, lanes=2, saturation_flow_vph_lane=1800.0)
    ]

    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-HEAVY-01",
        approaches=approaches,
        constraints=SignalConstraints(max_saturation_cap=0.85)
    )

    # Max saturation should be kept within safe operating bounds (allowing discrete integer second tolerance)
    assert plan.safety_validation["maxSaturation"] <= 0.88
    assert plan.safety_validation["saturationCapSatisfied"] is True
    assert plan.safety_validation["oversaturatedRegime"] is False  # y_sum = (900+850+400+350)/3600 = 2500/3600 = 0.694
    assert plan.optimal_delay_sec_veh < 120.0

    # Test extreme oversaturation (y_sum >= 0.85)
    heavy_approaches = [
        ApproachDemand("APP-1", "Phase 1", 1600.0, lanes=2, saturation_flow_vph_lane=1800.0),
        ApproachDemand("APP-2", "Phase 2", 1550.0, lanes=2, saturation_flow_vph_lane=1800.0),
    ]
    heavy_plan = optimizer.compute_optimal_timing(
        intersection_id="INT-EXTREME-01",
        approaches=heavy_approaches
    )
    assert heavy_plan.safety_validation["oversaturatedRegime"] is True
    assert "queue storage mitigation recommended" in heavy_plan.safety_validation["advisoryNote"]


def test_delay_reduction_positive():
    """Verifies that Webster timing produces lower delay than an unbalanced baseline plan."""
    optimizer = WebsterSignalOptimizer()
    # Heavily asymmetric demand where fixed equal splits produce high delay on major approaches
    approaches = [
        ApproachDemand("APP-MAJ-1", "Major Arterial 1", 1200.0, lanes=2),
        ApproachDemand("APP-MAJ-2", "Major Arterial 2", 1100.0, lanes=2),
        ApproachDemand("APP-MIN-1", "Minor Street 1", 150.0, lanes=1),
        ApproachDemand("APP-MIN-2", "Minor Street 2", 120.0, lanes=1)
    ]

    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-DELAY-01",
        approaches=approaches,
        baseline_cycle_sec=80
    )

    assert plan.estimated_delay_reduction_sec >= 0.0
    assert plan.optimal_delay_sec_veh <= plan.baseline_delay_sec_veh


def test_webster_overflow_term_uses_arrival_flow():
    """At x = 0.75 and q = 0.15 veh/s the overflow term is 7.50 s, not the capacity form."""
    overflow = WebsterSignalOptimizer.webster_overflow_delay(0.75, 0.15)
    assert abs(overflow - 7.50) < 0.01
    delay = WebsterSignalOptimizer.calculate_webster_delay(
        cycle_sec=90.0,
        split_ratio=0.40,
        flow_vps=0.15,
        saturation_flow_vps=0.50,
    )
    # Uniform term: 90 * (0.6)^2 / (2 * (1 - 0.40 * 0.75)) = 23.142857
    assert abs(delay - (23.142857 + 7.50)) < 0.01
    assert delay == 30.64


def test_webster_delay_continuity_across_saturation_one():
    """
    Delay must increase monotonically and transition continuously across x = 1.0.
    The former raw Webster overflow term produced a ~42x cliff drop between
    x = 0.999 and x = 1.0; this test enforces the corrected smooth behaviour.
    """
    # Fixed parameters: cycle=90, split=0.40, saturation_flow=0.50 veh/s.
    # capacity = 0.50 * 0.40 = 0.20 veh/s. flow = x * capacity.
    cap = 0.20
    xs = [0.50, 0.75, 0.85, 0.90, 0.95, 0.99, 0.999, 1.0, 1.001, 1.01, 1.10]
    delays = [
        WebsterSignalOptimizer.calculate_webster_delay(
            cycle_sec=90.0,
            split_ratio=0.40,
            flow_vps=round(x * cap, 6),
            saturation_flow_vps=0.50,
        )
        for x in xs
    ]

    # Strictly monotonically non-decreasing across all sample points.
    for i in range(len(delays) - 1):
        assert delays[i] <= delays[i + 1], (
            f"Monotonicity violated: delay at x={xs[i]} ({delays[i]}) "
            f"> delay at x={xs[i + 1]} ({delays[i + 1]})"
        )

    # The step across the saturation boundary must be small (< 1.0 s), not a cliff.
    delay_at_0999 = WebsterSignalOptimizer.calculate_webster_delay(
        cycle_sec=90.0, split_ratio=0.40, flow_vps=round(0.999 * cap, 6), saturation_flow_vps=0.50
    )
    delay_at_1000 = WebsterSignalOptimizer.calculate_webster_delay(
        cycle_sec=90.0, split_ratio=0.40, flow_vps=round(1.000 * cap, 6), saturation_flow_vps=0.50
    )
    assert abs(delay_at_1000 - delay_at_0999) < 1.0, (
        f"Discontinuity at x=1.0: delay jumped {abs(delay_at_1000 - delay_at_0999):.2f} s"
    )

    # Delay at x=0.75 should still round to the classical 30.64 s (preserved by clamping).
    delay_at_075 = WebsterSignalOptimizer.calculate_webster_delay(
        cycle_sec=90.0, split_ratio=0.40, flow_vps=0.15, saturation_flow_vps=0.50
    )
    assert delay_at_075 == 30.64, (
        f"Undersaturated classical value changed: got {delay_at_075}, expected 30.64"
    )


def test_webster_delay_monotonic_grid_saturation():
    """
    Fine-grained monotonicity sweep: delay must never decrease as x increases
    across the undersaturated-to-oversaturated transition zone [0.90, 1.10].
    """
    cap = 0.20
    xs = [round(0.90 + i * 0.002, 3) for i in range(101)]  # 0.90 .. 1.10 in steps of 0.002
    delays = [
        WebsterSignalOptimizer.calculate_webster_delay(
            cycle_sec=90.0,
            split_ratio=0.40,
            flow_vps=round(x * cap, 6),
            saturation_flow_vps=0.50,
        )
        for x in xs
    ]
    violations = [
        (xs[i], xs[i + 1], delays[i], delays[i + 1])
        for i in range(len(delays) - 1)
        if delays[i] > delays[i + 1]
    ]
    assert len(violations) == 0, (
        f"Monotonicity violations found near saturation: {violations[:5]}"
    )


def test_oversaturated_delay_is_not_a_single_cap():
    """A worse degree of saturation must not collapse onto the same 180 second cap."""
    milder = WebsterSignalOptimizer.calculate_webster_delay(90.0, 0.40, 0.30, 0.50)
    worse = WebsterSignalOptimizer.calculate_webster_delay(90.0, 0.40, 0.40, 0.50)
    assert milder != 180.0
    assert worse != 180.0
    assert worse > milder


def test_delay_reduction_can_be_negative():
    """A constrained plan that is slower than the baseline reports a negative reduction."""
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("APP-A", "Approach A", 2200.0, lanes=2, min_green_sec=40.0, crosswalk_width_m=3.6, saturation_flow_vph_lane=1800.0),
        ApproachDemand("APP-B", "Approach B", 2200.0, lanes=2, min_green_sec=40.0, crosswalk_width_m=3.6, saturation_flow_vph_lane=1800.0),
    ]
    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-WORSE-01",
        approaches=approaches,
        constraints=SignalConstraints(min_cycle_sec=60, max_cycle_sec=70),
        baseline_cycle_sec=150,
    )
    assert plan.optimal_delay_sec_veh > plan.baseline_delay_sec_veh
    assert plan.estimated_delay_reduction_sec < 0.0
    assert plan.provenance["sourceMode"] == "PREDICTED"
    assert plan.provenance["delayUpperClampApplied"] is False


def test_advisory_current_green_is_the_baseline_green():
    """The dossier current value is the baseline phase green, and feature impacts are not invented."""
    engine = AdvisoryRuleEngine()
    approaches = [
        ApproachDemand("APP-A", "Approach A", 500.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
        ApproachDemand("APP-B", "Approach B", 280.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
    ]
    advisory = engine.generate_webster_timing_advisory(
        intersection_id="urn:ngsi-ld:Intersection:TEST:INT-BIND",
        approaches=approaches,
        baseline_cycle_sec=90,
    )
    plan = webster_optimizer.compute_optimal_timing(
        intersection_id="urn:ngsi-ld:Intersection:TEST:INT-BIND",
        approaches=approaches,
        baseline_cycle_sec=90,
    )
    assert advisory.proposedChange is not None
    assert advisory.proposedChange.currentValue == float(plan.phases[0].baseline_green_sec)
    assert advisory.proposedChange.recommendedValue == float(plan.phases[0].green_sec)
    assert advisory.topFeatures == []
    assert advisory.evidence.confidenceScore is None
    assert advisory.predictedImpact is not None
    assert advisory.predictedImpact.delayDeltaCI is None
    assert advisory.evidence.sourceMode == "PREDICTED"

    heavier = [
        ApproachDemand("APP-A", "Approach A", 1400.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
        ApproachDemand("APP-B", "Approach B", 300.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
    ]
    other = engine.generate_webster_timing_advisory(
        intersection_id="urn:ngsi-ld:Intersection:TEST:INT-BIND-2",
        approaches=heavier,
        baseline_cycle_sec=90,
    )
    assert other.topFeatures == []
    assert [item.impact for item in advisory.topFeatures] != [42.0, 28.0, 14.0, -10.0, 6.0]


def test_rule_engine_webster_advisory():
    """Verifies AdvisoryRuleEngine generates compliant Webster timing recommendations."""
    engine = AdvisoryRuleEngine()
    rec = engine.generate_webster_timing_advisory(
        intersection_id="urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
        baseline_cycle_sec=90
    )

    assert rec.domain.value == "TRAFFIC"
    assert rec.humanApprovalRequired is True
    assert "INT-VN-01" in rec.targetEntityId
    assert "Webster" in rec.title
    assert "Do not authorize" in rec.suggestedAction
    assert "max saturation" in rec.suggestedAction
    assert rec.safetyChecklist is not None
    assert rec.safetyChecklist.maxWaitThresholdSafe is False
    assert "Verified: pedestrian crosswalk clearance invariant met" not in rec.suggestedAction
    assert len(rec.auditTrail) >= 1


def test_webster_advisory_text_matches_a_legal_plan():
    """A plan inside the saturation cap keeps the verified sentence and still requires a person."""
    engine = AdvisoryRuleEngine()
    rec = engine.generate_webster_timing_advisory(
        intersection_id="urn:ngsi-ld:Intersection:TEST:INT-LEGAL",
        approaches=[
            ApproachDemand("APP-EB", "Eastbound Through", 240.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
            ApproachDemand("APP-WB", "Westbound Through", 240.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
            ApproachDemand("APP-NB", "Northbound Approach", 180.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
            ApproachDemand("APP-SB", "Southbound Approach", 180.0, lanes=2, min_green_sec=10.0, crosswalk_width_m=12.0),
        ],
    )
    assert rec.safetyChecklist is not None
    assert rec.safetyChecklist.pedestrianPhaseSafe is True
    assert rec.safetyChecklist.minGreenSatisfied is True
    assert rec.safetyChecklist.maxWaitThresholdSafe is True
    assert rec.safetyChecklist.emergencyPreemptionClear is True
    assert "pedestrian crosswalk clearance invariant met" in rec.suggestedAction
    assert "Human authorization is required" in rec.suggestedAction
    assert rec.humanApprovalRequired is True
    assert "Webster Optimization Engine" in rec.auditTrail[0].reviewer


# ============================================================================
# REST API Endpoint Tests
# ============================================================================

def test_api_optimize_signal_timing_post():
    """Verifies POST /api/v1/traffic/optimizer/webster computes and persists timing plan."""
    payload = {
        "intersectionId": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
        "baselineCycleSec": 90,
        "approaches": [
            {
                "approachId": "APP-NR-EB",
                "description": "Nagar Road EB",
                "flowVehHr": 1400.0,
                "lanes": 3,
                "saturationFlowVehHrLane": 1800.0,
                "minGreenSec": 20.0,
                "crosswalkWidthMeters": 16.0
            },
            {
                "approachId": "APP-NR-WB",
                "description": "Nagar Road WB",
                "flowVehHr": 1350.0,
                "lanes": 3,
                "saturationFlowVehHrLane": 1800.0,
                "minGreenSec": 20.0,
                "crosswalkWidthMeters": 16.0
            },
            {
                "approachId": "APP-VN-NB",
                "description": "Viman Nagar NB",
                "flowVehHr": 700.0,
                "lanes": 2,
                "saturationFlowVehHrLane": 1800.0,
                "minGreenSec": 15.0,
                "crosswalkWidthMeters": 14.0
            },
            {
                "approachId": "APP-VN-SB",
                "description": "Viman Nagar SB",
                "flowVehHr": 650.0,
                "lanes": 2,
                "saturationFlowVehHrLane": 1800.0,
                "minGreenSec": 15.0,
                "crosswalkWidthMeters": 14.0
            }
        ]
    }

    res = client.post("/api/v1/traffic/optimizer/webster", json=payload)
    assert res.status_code == 200
    plan = res.json()

    assert "recommendationId" in plan
    assert plan["intersectionId"] == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"
    assert 60 <= plan["targetCycleSec"] <= 150
    assert len(plan["phases"]) == 4
    assert plan["safetyValidation"]["pedestrianInvariantVerified"] is True
    assert plan["status"] == "REQUIRES_HUMAN_APPROVAL"


def test_api_get_intersection_optimal_timing():
    """Verifies GET /api/v1/traffic/intersection/{id}/optimal-timing returns timing plan."""
    res = client.get("/api/v1/traffic/intersection/INT-VN-01/optimal-timing")
    assert res.status_code == 200
    plan = res.json()

    assert "INT-VN-01" in plan["intersectionId"]
    assert len(plan["phases"]) >= 2
    assert plan["targetCycleSec"] >= 60
    assert plan["safetyValidation"]["minGreenSatisfied"] is True
    assert plan["status"] == "REQUIRES_HUMAN_APPROVAL"


def test_min_green_certificate_rejects_infeasible_cycle():
    """A cycle cap that cannot hold statutory greens must not certify them as satisfied."""
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("A", "Approach A", 351.0, lanes=2, min_green_sec=35.0, crosswalk_width_m=3.6),
        ApproachDemand("B", "Approach B", 311.0, lanes=2, min_green_sec=35.0, crosswalk_width_m=3.6),
        ApproachDemand("C", "Approach C", 176.0, lanes=2, min_green_sec=30.0, crosswalk_width_m=3.6),
        ApproachDemand("D", "Approach D", 162.0, lanes=2, min_green_sec=30.0, crosswalk_width_m=3.6),
    ]
    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-MIN-GREEN",
        approaches=approaches,
        constraints=SignalConstraints(max_cycle_sec=90),
    )
    greens = [phase.green_sec for phase in plan.phases]
    assert greens == [26, 23, 13, 12]
    assert plan.safety_validation["minGreenSatisfied"] is False
    assert plan.safety_validation["pedestrianInvariantVerified"] is True
    assert plan.status == "REJECTED_SAFETY_BOUNDS"


def test_min_green_certificate_accepts_feasible_plan():
    """When the cycle can hold the floors, each green meets max(min green, pedestrian clearance)."""
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("EB", "Eastbound", 800.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("WB", "Westbound", 800.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("NB", "Northbound", 350.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=12.0),
        ApproachDemand("SB", "Southbound", 350.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=12.0),
    ]
    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-LEGAL-GREEN",
        approaches=approaches,
    )
    for phase, approach in zip(plan.phases, approaches):
        floor = max(approach.min_green_sec, phase.ped_clearance_sec)
        assert phase.green_sec >= floor
    assert plan.safety_validation["minGreenSatisfied"] is True
    assert plan.status == "REQUIRES_HUMAN_APPROVAL"


def test_api_get_intersection_optimal_timing_custom_intersection():
    """Verifies GET /api/v1/traffic/intersection/{id}/optimal-timing generates valid plan for non-hardcoded ID."""
    res = client.get("/api/v1/traffic/intersection/INT-ANYCITY-99/optimal-timing")
    assert res.status_code == 200
    plan = res.json()

    assert "INT-ANYCITY-99" in plan["intersectionId"]
    assert len(plan["phases"]) == 4
    assert 60 <= plan["targetCycleSec"] <= 150
    assert plan["safetyValidation"]["pedestrianInvariantVerified"] is True


def _equal_approaches():
    return [
        ApproachDemand("EB", "Eastbound", 400.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("WB", "Westbound", 400.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("NB", "Northbound", 400.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("SB", "Southbound", 400.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
    ]


def _two_phase_constraints():
    return SignalConstraints(
        min_cycle_sec=40,
        max_cycle_sec=180,
        yellow_change_sec=3.0,
        red_clearance_sec=2.0,
    )


def test_two_phase_critical_ratio_counts_each_phase_once():
    """Opposing approaches on one phase contribute the larger ratio once, and lost time follows the phase count."""
    plan = WebsterSignalOptimizer().compute_optimal_timing(
        intersection_id="INT-TWO-PHASE",
        approaches=_equal_approaches(),
        constraints=_two_phase_constraints(),
        phase_plan=[["EB", "WB"], ["NB", "SB"]],
    )
    assert round(plan.critical_flow_ratio_y, 4) == 0.4444
    assert plan.total_lost_time_sec == 10
    assert plan.safety_validation["oversaturatedRegime"] is False
    assert plan.target_cycle_sec != 180
    assert plan.target_cycle_sec < 180
    east = next(phase for phase in plan.phases if phase.approach_id == "EB")
    west = next(phase for phase in plan.phases if phase.approach_id == "WB")
    assert east.green_sec == west.green_sec


def test_heavier_approach_sets_the_phase_ratio():
    """The lighter opposite movement is not added into the phase ratio."""
    approaches = [
        ApproachDemand("EB", "Eastbound", 800.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("WB", "Westbound", 200.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("NB", "Northbound", 400.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("SB", "Southbound", 100.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
    ]
    plan = WebsterSignalOptimizer().compute_optimal_timing(
        intersection_id="INT-HEAVIER-PHASE",
        approaches=approaches,
        constraints=_two_phase_constraints(),
        phase_plan=[["EB", "WB"], ["NB", "SB"]],
    )
    phase_sum = (800.0 + 400.0) / 1800.0
    every_approach = (800.0 + 200.0 + 400.0 + 100.0) / 1800.0
    assert round(plan.critical_flow_ratio_y, 4) == round(phase_sum, 4)
    assert round(plan.critical_flow_ratio_y, 4) != round(every_approach, 4)
    assert plan.total_lost_time_sec == 10
    east = next(phase for phase in plan.phases if phase.approach_id == "EB")
    west = next(phase for phase in plan.phases if phase.approach_id == "WB")
    north = next(phase for phase in plan.phases if phase.approach_id == "NB")
    south = next(phase for phase in plan.phases if phase.approach_id == "SB")
    assert east.green_sec == west.green_sec
    assert north.green_sec == south.green_sec
    assert east.flow_ratio_y > west.flow_ratio_y


def test_api_phase_plan_sums_each_phase_once():
    """The timing route accepts a phase plan and returns the phase-sum ratio."""
    payload = {
        "intersectionId": "INT-PHASE-PLAN",
        "baselineCycleSec": 90,
        "phasePlan": [["EB", "WB"], ["NB", "SB"]],
        "constraints": {
            "minCycleSec": 45,
            "maxCycleSec": 180,
            "yellowChangeSec": 3.0,
            "redClearanceSec": 2.0,
        },
        "approaches": [
            {"approachId": "EB", "description": "Eastbound", "flowVehHr": 400.0, "lanes": 1, "saturationFlowVehHrLane": 1800.0, "minGreenSec": 10.0, "crosswalkWidthMeters": 6.0},
            {"approachId": "WB", "description": "Westbound", "flowVehHr": 400.0, "lanes": 1, "saturationFlowVehHrLane": 1800.0, "minGreenSec": 10.0, "crosswalkWidthMeters": 6.0},
            {"approachId": "NB", "description": "Northbound", "flowVehHr": 400.0, "lanes": 1, "saturationFlowVehHrLane": 1800.0, "minGreenSec": 10.0, "crosswalkWidthMeters": 6.0},
            {"approachId": "SB", "description": "Southbound", "flowVehHr": 400.0, "lanes": 1, "saturationFlowVehHrLane": 1800.0, "minGreenSec": 10.0, "crosswalkWidthMeters": 6.0},
        ],
    }
    res = client.post("/api/v1/traffic/optimizer/webster", json=payload)
    assert res.status_code == 200
    body = res.json()
    assert body["criticalFlowRatioY"] == 0.4444
    assert body["totalLostTimeSec"] == 10
    assert body["targetCycleSec"] != 180
    greens = {phase["approachId"]: phase["greenSec"] for phase in body["phases"]}
    assert greens["EB"] == greens["WB"]
    assert greens["NB"] == greens["SB"]


def test_allocation_honors_approach_minimum_green_above_ped_clearance():
    """
    BUG-56: Verifies that phase allocation floors against approach min_green_sec
    rather than pedestrian clearance alone. When min_green_sec exceeds ped_clearance,
    proportional allocation must not assign green time below min_green_sec and then
    spuriously reject the plan.
    """
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("APP-MAJ-1", "Major Arterial 1", 1200.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("APP-MAJ-2", "Major Arterial 2", 1100.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=14.0),
        ApproachDemand("APP-MIN-1", "Minor Street 1", 100.0, lanes=1, min_green_sec=20.0, crosswalk_width_m=14.0),
        ApproachDemand("APP-MIN-2", "Minor Street 2", 80.0, lanes=1, min_green_sec=20.0, crosswalk_width_m=14.0),
    ]
    # For crosswalk_width_m = 14.0 and walking_speed = 1.2 m/s, ped_clearance = ceil(14/1.2) = 12s.
    # Approach min_green_sec = 20.0s > ped_clearance 12s.
    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-MIN-GREEN-ABOVE-PED",
        approaches=approaches,
        baseline_cycle_sec=90,
    )

    # All phases must satisfy min_green_sec
    min_greens = {phase.approach_id: phase.green_sec for phase in plan.phases}
    assert min_greens["APP-MIN-1"] >= 20
    assert min_greens["APP-MIN-2"] >= 20
    assert min_greens["APP-MAJ-1"] >= 15
    assert min_greens["APP-MAJ-2"] >= 15

    # Verification certificate must be satisfied and plan accepted
    assert plan.safety_validation["minGreenSatisfied"] is True
    assert plan.safety_validation["pedestrianInvariantVerified"] is True
    assert plan.status == "REQUIRES_HUMAN_APPROVAL"


def test_two_phase_plan_honors_highest_min_green_in_group():
    """
    BUG-56: Verifies that when approaches are grouped into a phase plan,
    the phase receives at least the maximum min_green_sec among group members.
    """
    optimizer = WebsterSignalOptimizer()
    approaches = [
        ApproachDemand("EB", "Eastbound", 300.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=6.0),
        ApproachDemand("WB", "Westbound", 250.0, lanes=1, min_green_sec=25.0, crosswalk_width_m=6.0),
        ApproachDemand("NB", "Northbound", 200.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=6.0),
        ApproachDemand("SB", "Southbound", 180.0, lanes=1, min_green_sec=15.0, crosswalk_width_m=6.0),
    ]
    plan = optimizer.compute_optimal_timing(
        intersection_id="INT-GROUP-MIN-GREEN",
        approaches=approaches,
        phase_plan=[["EB", "WB"], ["NB", "SB"]],
    )
    greens = {phase.approach_id: phase.green_sec for phase in plan.phases}
    # Phase 1 includes EB (15s) and WB (25s) -> phase must be >= 25s
    assert greens["EB"] == greens["WB"]
    assert greens["EB"] >= 25
    assert plan.safety_validation["minGreenSatisfied"] is True
    assert plan.status == "REQUIRES_HUMAN_APPROVAL"


def test_saturation_cap_certificate_exact_boundary():
    """
    BUG-57: Verifies that the saturation safety certificate enforces max_saturation_cap
    without an unconfigured +0.05 relaxation buffer.
    """
    optimizer = WebsterSignalOptimizer()

    # Pass case: flow=280 yields saturation = 0.848 <= 0.850 -> saturationCapSatisfied is True
    approaches_pass = [
        ApproachDemand("A", "Approach A", 280.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("B", "Approach B", 280.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("C", "Approach C", 280.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("D", "Approach D", 280.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
    ]
    plan_pass = optimizer.compute_optimal_timing(
        intersection_id="INT-SAT-EXACT-PASS",
        approaches=approaches_pass,
        constraints=SignalConstraints(max_saturation_cap=0.85, max_cycle_sec=60),
    )
    assert plan_pass.safety_validation["maxSaturation"] <= 0.850
    assert plan_pass.safety_validation["saturationCapSatisfied"] is True

    # Fail case: flow=290 yields saturation = 0.879 > 0.850.
    # The previous buggy code added +0.05 and certified 0.879 <= 0.90 as True.
    # The corrected code strictly reports False.
    approaches_fail = [
        ApproachDemand("A", "Approach A", 290.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("B", "Approach B", 290.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("C", "Approach C", 290.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
        ApproachDemand("D", "Approach D", 290.0, lanes=1, saturation_flow_vph_lane=1800.0, min_green_sec=10.0, crosswalk_width_m=6.0),
    ]
    plan_fail = optimizer.compute_optimal_timing(
        intersection_id="INT-SAT-EXACT-FAIL",
        approaches=approaches_fail,
        constraints=SignalConstraints(max_saturation_cap=0.85, max_cycle_sec=60),
    )
    assert plan_fail.safety_validation["maxSaturation"] > 0.850
    assert plan_fail.safety_validation["maxSaturation"] < 0.900
    assert plan_fail.safety_validation["saturationCapSatisfied"] is False


def test_optimal_timing_resolves_incoming_db_segments_and_concurrent_phases():
    """
    Verifies BUG-71 (#110): /intersection/{id}/optimal-timing bridges INT-VN-01 to DB VN-01,
    includes only incoming to_intersection approaches (excluding outbound from_intersection links),
    and groups opposing approaches into concurrent phases.
    """
    res = client.get("/api/v1/traffic/intersection/urn:ngsi-ld:Intersection:PUNE:INT-VN-01/optimal-timing")
    assert res.status_code == 200
    plan = res.json()

    approach_ids = {p["approachId"] for p in plan["phases"]}
    assert approach_ids == {
        "APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
        "APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02",
        "APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01",
    }
    # Outbound links from VN-01 and legacy static IDs must never appear
    assert "APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-02" not in approach_ids
    assert "APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-03" not in approach_ids
    assert "APP-NR-EB" not in approach_ids

    # Opposing EB+WB grouped into phase 1, NB into phase 2 => 2 phases * 4s = 8s total lost time
    assert plan["totalLostTimeSec"] == 8
    by_id = {p["approachId"]: p for p in plan["phases"]}
    assert (
        by_id["APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"]["greenSec"]
        == by_id["APP-urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02"]["greenSec"]
    )


@pytest.mark.asyncio
async def test_optimal_timing_preserves_zero_flow_and_ignores_empty_string_targets():
    """
    Verifies BUG-71 (#110): explicit 0.0 flow is not replaced by 45% capacity,
    outbound from_intersection segments are excluded, and empty to_intersection=''
    rows never match via wildcard LIKE '%%'.
    """
    import json
    from datetime import datetime, timezone
    from sqlalchemy import text
    from backend.core.database import AsyncSessionLocal

    sa_id = "urn:ngsi-ld:StudyArea:TEST:BUG71-SA"
    ix_id = "urn:ngsi-ld:Intersection:TEST:BUG71-J1"
    ix_other = "urn:ngsi-ld:Intersection:TEST:BUG71-OTHER"
    seg_eb = "urn:ngsi-ld:RoadSegment:TEST:BUG71-EB"
    seg_nb = "urn:ngsi-ld:RoadSegment:TEST:BUG71-NB"
    seg_out = "urn:ngsi-ld:RoadSegment:TEST:BUG71-OUT"
    seg_other = "urn:ngsi-ld:RoadSegment:TEST:BUG71-OTHERSEG"
    now_iso = datetime.now(timezone.utc).isoformat()
    geom_line = json.dumps({"type": "LineString", "coordinates": [[0.0, 0.0], [0.002, 0.0]]})

    async with AsyncSessionLocal() as session:
        await session.execute(
            text("""
                INSERT OR REPLACE INTO study_areas (id, name, city, state, country, boundary_version)
                VALUES (:id, 'Bug71 SA', 'TestCity', 'TestState', 'IN', '1.0')
            """),
            {"id": sa_id},
        )
        for jid, jname in [(ix_id, "Bug71 Junction"), (ix_other, "Other Junction")]:
            await session.execute(
                text("""
                    INSERT OR REPLACE INTO intersections (id, study_area_id, name, control_type, cycle_time_sec, phases_count, geom)
                    VALUES (:id, :sa_id, :jname, 'SIGNALIZED', 90, 2, :geom)
                """),
                {"id": jid, "sa_id": sa_id, "jname": jname, "geom": json.dumps({"type": "Point", "coordinates": [0.0, 0.0]})},
            )
        for sid, direction, from_ix, to_ix in [
            (seg_eb, "EASTBOUND", None, ix_id),
            (seg_nb, "NORTHBOUND", None, ix_id),
            (seg_out, "EASTBOUND", ix_id, None),
            (seg_other, "WESTBOUND", None, ix_other),
        ]:
            await session.execute(
                text("""
                    INSERT OR REPLACE INTO road_segments (
                        id, study_area_id, name, direction, from_intersection, to_intersection,
                        length_meters, lane_count, speed_limit_kmh, free_flow_speed_kmh, capacity_veh_per_hour, geom
                    ) VALUES (
                        :sid, :sa_id, :name, :direction, :from_ix, :to_ix,
                        300.0, 3, 50.0, 45.0, 3600, :geom
                    )
                """),
                {
                    "sid": sid,
                    "sa_id": sa_id,
                    "name": sid.split(":")[-1],
                    "direction": direction,
                    "from_ix": from_ix,
                    "to_ix": to_ix,
                    "geom": geom_line,
                },
            )
        await session.execute(
            text("""
                INSERT OR REPLACE INTO entity_current_state (
                    entity_id, entity_type, source_mode, observed_at, updated_at,
                    metrics, quality_status, freshness_seconds
                ) VALUES (
                    :seg_id, 'RoadSegment', 'REPLAY', :obs_ts, :obs_ts,
                    :metrics, 'VALID', 0.0
                )
            """),
            {
                "seg_id": seg_eb,
                "obs_ts": now_iso,
                "metrics": json.dumps({"averageSpeedKmh": 45.0, "vehicleFlowPerHour": 0.0}),
            },
        )
        await session.execute(
            text("""
                INSERT OR REPLACE INTO entity_current_state (
                    entity_id, entity_type, source_mode, observed_at, updated_at,
                    metrics, quality_status, freshness_seconds
                ) VALUES (
                    :seg_id, 'RoadSegment', 'REPLAY', :obs_ts, :obs_ts,
                    :metrics, 'VALID', 0.0
                )
            """),
            {
                "seg_id": seg_nb,
                "obs_ts": now_iso,
                "metrics": json.dumps({"averageSpeedKmh": 28.0, "vehicleFlowPerHour": 720.0}),
            },
        )
        await session.commit()

    try:
        res = client.get(f"/api/v1/traffic/intersection/{ix_id}/optimal-timing")
        assert res.status_code == 200
        plan = res.json()
        by_id = {p["approachId"]: p for p in plan["phases"]}

        assert set(by_id.keys()) == {f"APP-{seg_eb}", f"APP-{seg_nb}"}
        # Explicit 0.0 flow stays near zero (clamped only to 0.01 vps = 36 vph), NOT 45% of 3600 (1620 vph => y=0.30)
        assert by_id[f"APP-{seg_eb}"]["flowRatioY"] < 0.02
        assert by_id[f"APP-{seg_nb}"]["flowRatioY"] == pytest.approx(720.0 / 5400.0, abs=0.002)
    finally:
        async with AsyncSessionLocal() as session:
            for sid in (seg_eb, seg_nb, seg_out, seg_other):
                await session.execute(text("DELETE FROM entity_current_state WHERE entity_id = :sid"), {"sid": sid})
                await session.execute(text("DELETE FROM road_segments WHERE id = :sid"), {"sid": sid})
            for jid in (ix_id, ix_other):
                await session.execute(text("DELETE FROM intersections WHERE id = :ix"), {"ix": jid})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa"), {"sa": sa_id})
            await session.commit()


def test_oversaturated_two_phase_junction_expands_cycle_toward_max():
    """
    Verifies BUG-72 (#111): oversaturated regimes (y_sum >= 0.85) expand target_cycle_sec
    toward max_cycle_sec rather than stopping at C_0(0.85) = 113s when headroom remains.
    """
    approaches = [
        ApproachDemand("EB", "Eastbound", 1600.0, lanes=2, saturation_flow_vph_lane=1800.0, min_green_sec=15.0, crosswalk_width_m=12.0),
        ApproachDemand("NB", "Northbound", 1550.0, lanes=2, saturation_flow_vph_lane=1800.0, min_green_sec=15.0, crosswalk_width_m=12.0),
    ]
    plan = WebsterSignalOptimizer().compute_optimal_timing(
        intersection_id="INT-OVERSAT-2PHASE",
        approaches=approaches,
        constraints=SignalConstraints(max_cycle_sec=150, max_saturation_cap=0.85),
    )
    assert plan.critical_flow_ratio_y >= 0.85
    # With 2 phases (L=8s), C_0 at effective_y=0.85 is 113s; expansion must use headroom up to 150s.
    assert plan.target_cycle_sec == 150
    assert plan.safety_validation["oversaturatedRegime"] is True


def test_proportional_and_explicit_baseline_splits_and_api_exposure():
    """
    Verifies BUG-72 (#111): baseline_green_sec allocates proportionally to phase_y rather than
    equal division, honors explicit ApproachDemand.baseline_green_sec, and PhaseTimingResponse
    exposes baselineGreenSec without inflation of estimatedDelayReductionPct.
    """
    approaches = [
        ApproachDemand("MAJ", "Major Arterial", 1200.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=12.0),
        ApproachDemand("MIN", "Minor Street", 300.0, lanes=2, min_green_sec=15.0, crosswalk_width_m=12.0),
    ]
    plan = WebsterSignalOptimizer().compute_optimal_timing(
        intersection_id="INT-PROP-BASE",
        approaches=approaches,
        baseline_cycle_sec=90,
    )
    maj = next(p for p in plan.phases if p.approach_id == "MAJ")
    min_p = next(p for p in plan.phases if p.approach_id == "MIN")
    # Proportional baseline must give major approach substantially more than minor approach
    assert maj.baseline_green_sec > min_p.baseline_green_sec
    assert maj.baseline_green_sec + min_p.baseline_green_sec + plan.total_lost_time_sec == 90
    assert abs(plan.estimated_delay_reduction_pct) < 15.0

    # Explicit baselineGreenSec submitted via API must be preserved and returned in PhaseTimingResponse
    payload = {
        "intersectionId": "INT-EXPLICIT-BASE",
        "baselineCycleSec": 90,
        "phasePlan": [["EB", "WB"], ["NB", "SB"]],
        "approaches": [
            {"approachId": "EB", "description": "Eastbound", "flowVehHr": 1200.0, "lanes": 2, "minGreenSec": 15.0, "crosswalkWidthMeters": 12.0, "baselineGreenSec": 52},
            {"approachId": "WB", "description": "Westbound", "flowVehHr": 1000.0, "lanes": 2, "minGreenSec": 15.0, "crosswalkWidthMeters": 12.0, "baselineGreenSec": 52},
            {"approachId": "NB", "description": "Northbound", "flowVehHr": 400.0, "lanes": 2, "minGreenSec": 15.0, "crosswalkWidthMeters": 12.0, "baselineGreenSec": 30},
            {"approachId": "SB", "description": "Southbound", "flowVehHr": 350.0, "lanes": 2, "minGreenSec": 15.0, "crosswalkWidthMeters": 12.0, "baselineGreenSec": 30},
        ],
    }
    res = client.post("/api/v1/traffic/optimizer/webster", json=payload)
    assert res.status_code == 200
    body = res.json()
    by_id = {p["approachId"]: p for p in body["phases"]}
    assert by_id["EB"]["baselineGreenSec"] == 52
    assert by_id["WB"]["baselineGreenSec"] == 52
    assert by_id["NB"]["baselineGreenSec"] == 30
    assert by_id["SB"]["baselineGreenSec"] == 30

    # Distinct phaseIds and phaseCount must reflect 2 shared phases, not 4 approaches
    assert body["phaseCount"] == 2
    assert by_id["EB"]["phaseId"] == by_id["WB"]["phaseId"] == 1
    assert by_id["NB"]["phaseId"] == by_id["SB"]["phaseId"] == 2
    distinct_green = {}
    for p in body["phases"]:
        distinct_green[p["phaseId"]] = p["greenSec"]
    assert sum(distinct_green.values()) + body["totalLostTimeSec"] == body["targetCycleSec"]


