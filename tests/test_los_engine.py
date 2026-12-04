"""
test_los_engine.py

Comprehensive hermetic test suite for the Canonical Level of Service (LOS)
and Hydrodynamic State Engine, covering:
- Hydrodynamic continuity equations (q = k * v, V/C ratio, density, CI)
- Zero-division resilience and boundary conditions
- Dual criteria worse-grade selection policy
- Pluggable policy standards (Indo-HCM / IRC:106 vs US HCM 6th Edition)
- FastAPI REST endpoints (/traffic/policies, /traffic/corridor/los, /traffic/segment/{id}/los)
"""

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services.los_engine import (
    LOSEngine,
    PolicyStandard,
    INDO_HCM_THRESHOLDS,
    US_HCM_THRESHOLDS,
    los_engine
)

client = TestClient(app)


def test_hydrodynamics_free_flow():
    """Verifies hydrodynamic calculations under free-flow conditions."""
    engine = LOSEngine()
    res = engine.compute_hydrodynamics(
        speed_kmh=48.0,
        flow_vph=720.0,
        capacity_vph=2400.0,
        free_flow_speed_kmh=50.0
    )
    assert res["volume_capacity_ratio"] == 0.3
    assert res["density_veh_km"] == 15.0
    assert res["speed_ratio"] == 0.96
    assert res["congestion_index"] == 0.04


def test_hydrodynamics_congested():
    """Verifies hydrodynamic calculations under high-demand congested conditions."""
    engine = LOSEngine()
    res = engine.compute_hydrodynamics(
        speed_kmh=15.0,
        flow_vph=2100.0,
        capacity_vph=2400.0,
        free_flow_speed_kmh=50.0
    )
    assert res["volume_capacity_ratio"] == 0.875
    assert res["density_veh_km"] == 140.0
    assert res["speed_ratio"] == 0.3
    assert res["congestion_index"] == 0.7


def test_hydrodynamics_zero_speed_boundary():
    """A stopped speed is labeled STOPPED and density stays within jam density."""
    engine = LOSEngine()
    res = engine.compute_hydrodynamics(
        speed_kmh=0.0,
        flow_vph=1800.0,
        capacity_vph=1800.0,
        free_flow_speed_kmh=50.0
    )
    moving = engine.compute_hydrodynamics(
        speed_kmh=36.0,
        flow_vph=1800.0,
        capacity_vph=1800.0,
        free_flow_speed_kmh=50.0
    )
    assert res["density_veh_km"] != 1800.0
    assert res["density_veh_km"] == res["jam_density_veh_km"]
    assert res["density_veh_km"] <= 200.0
    assert res["speed_state"] == "STOPPED"
    assert res["speed_ratio"] == 0.0
    assert res["congestion_index"] == 1.0
    assert moving["density_veh_km"] == 50.0
    assert moving["speed_state"] == "MOVING"


def test_custom_district_policy_is_not_the_us_table():
    """At vc 0.28 and speed ratio 0.86 the district table is not the US grade, and Indo-HCM stays B."""
    engine = LOSEngine()
    grade_custom, _ = engine.classify_los(0.28, 0.86, PolicyStandard.CUSTOM_DISTRICT)
    grade_us, _ = engine.classify_los(0.28, 0.86, PolicyStandard.US_HCM_6TH)
    grade_indo, _ = engine.classify_los(0.28, 0.86, PolicyStandard.INDO_HCM)
    assert grade_us == "A"
    assert grade_indo == "B"
    assert grade_custom != grade_us
    assert grade_custom == "B"


def test_unknown_policy_is_rejected():
    """An unknown policy name is not silently graded with the US table."""
    engine = LOSEngine()
    with pytest.raises(ValueError):
        engine.classify_los(0.28, 0.86, "NOT_A_POLICY")


def test_worse_grade_boundary_rule_vc_dominant():
    """
    Verifies that when speed is high but V/C is high (e.g., flow near capacity with fast vehicles),
    the worse grade dictated by V/C is selected.
    """
    engine = LOSEngine()
    # Under Indo-HCM:
    # vc = 0.95 -> Grade E (max_vc 1.00)
    # speed_ratio = 0.92 -> Grade A (min_speed_ratio 0.90)
    # Worse grade must be E
    grade, condition = engine.classify_los(
        vc_ratio=0.95,
        speed_ratio=0.92,
        policy_standard=PolicyStandard.INDO_HCM
    )
    assert grade == "E"
    assert "capacity" in condition.lower() or "unstable" in condition.lower()


def test_worse_grade_boundary_rule_speed_dominant():
    """
    Verifies that when V/C is low but speed is severely degraded (e.g., incident or roadblock),
    the worse grade dictated by speed is selected.
    """
    engine = LOSEngine()
    # Under Indo-HCM:
    # vc = 0.25 -> Grade A (max_vc 0.35)
    # speed_ratio = 0.20 -> Grade F (below 0.30)
    # Worse grade must be F
    grade, condition = engine.classify_los(
        vc_ratio=0.25,
        speed_ratio=0.20,
        policy_standard=PolicyStandard.INDO_HCM
    )
    assert grade == "F"
    assert "breakdown" in condition.lower() or "forced" in condition.lower()


def test_policy_standard_differences():
    """Verifies that differing policy standards apply their specific criteria."""
    engine = LOSEngine()
    # vc = 0.33, speed_ratio = 0.88
    # Under Indo-HCM:
    #   vc 0.33 <= 0.35 -> A
    #   speed_ratio 0.88 < 0.90 -> B
    #   Worse -> B
    grade_indo, _ = engine.classify_los(
        vc_ratio=0.33,
        speed_ratio=0.88,
        policy_standard=PolicyStandard.INDO_HCM
    )
    assert grade_indo == "B"

    # Under US HCM 6th:
    #   vc 0.33 <= 0.50 -> B
    #   speed_ratio 0.88 >= 0.85 -> A
    #   Worse -> B
    grade_us, _ = engine.classify_los(
        vc_ratio=0.33,
        speed_ratio=0.88,
        policy_standard=PolicyStandard.US_HCM_6TH
    )
    assert grade_us == "B"


def test_compute_segment_los_contract():
    """Verifies compute_segment_los produces a valid data contract with provenance."""
    engine = LOSEngine()
    rec = engine.compute_segment_los(
        segment_id="urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
        speed_kmh=36.0,
        flow_vph=1450.0,
        capacity_vph=2400.0,
        free_flow_speed_kmh=50.0,
        policy_standard=PolicyStandard.INDO_HCM,
        source_mode="REPLAY"
    )

    assert rec["segmentId"] == "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    assert rec["speedKmh"] == 36.0
    assert rec["flowVehHr"] == 1450.0
    assert rec["capacityVehHr"] == 2400.0
    assert rec["volumeCapacityRatio"] == round(1450.0 / 2400.0, 3)
    assert rec["levelOfService"] in ("A", "B", "C", "D", "E", "F")
    assert "provenance" in rec
    assert rec["provenance"]["sourceMode"] == "REPLAY"
    assert rec["provenance"]["qualityScore"] >= 0.9


def test_corridor_summary_evaluation():
    """Verifies evaluate_corridor_summary computes correct corridor aggregates using space-mean speed."""
    engine = LOSEngine()
    segments = [
        engine.compute_segment_los("SEG-1", 45.0, 800.0, 2400.0, 50.0, length_m=500.0),
        engine.compute_segment_los("SEG-2", 20.0, 1900.0, 2400.0, 50.0, length_m=500.0),
        engine.compute_segment_los("SEG-3", 35.0, 1200.0, 2400.0, 50.0, length_m=500.0),
    ]

    summary = engine.evaluate_corridor_summary(segments, PolicyStandard.INDO_HCM)
    assert summary["totalSegmentsEvaluated"] == 3
    assert summary["criticalSegmentId"] == "SEG-2"  # Highest V/C
    # Harmonic space-mean speed across equal lengths: 3 / (1/45 + 1/20 + 1/35) = 29.8 km/h
    assert summary["averageSpeedKmh"] == 29.8
    assert summary["corridorLevelOfService"] in ("A", "B", "C", "D", "E", "F")


def test_corridor_summary_space_mean_speed_two_link():
    """
    Verifies length-weighted space-mean speed calculation for two unequal segments:
    50m link @ 10 km/h and 1000m link @ 50 km/h yields 42.0 km/h (not 30.0 km/h arithmetic).
    """
    engine = LOSEngine()
    seg_short = engine.compute_segment_los("SEG-SHORT", 10.0, 500.0, 2000.0, 50.0, length_m=50.0)
    seg_long = engine.compute_segment_los("SEG-LONG", 50.0, 1000.0, 2000.0, 50.0, length_m=1000.0)

    summary = engine.evaluate_corridor_summary([seg_short, seg_long], PolicyStandard.INDO_HCM)
    # Total distance: 1.05 km, Total time: (0.05/10) + (1.00/50) = 0.005 + 0.02 = 0.025 hr -> 42.0 km/h
    assert summary["averageSpeedKmh"] == 42.0


def test_corridor_summary_zero_speed_resilience():
    """
    Verifies that stopped segments (0 km/h) are handled without ZeroDivisionError
    and converge to 0.0 km/h rather than falsely inflating corridor space-mean speed.
    """
    engine = LOSEngine()
    seg_stopped = engine.compute_segment_los("SEG-STOPPED", 0.0, 0.0, 2000.0, 50.0, length_m=200.0)
    seg_crawl = engine.compute_segment_los("SEG-CRAWL", 0.5, 100.0, 2000.0, 50.0, length_m=200.0)
    seg_moving = engine.compute_segment_los("SEG-MOVING", 40.0, 800.0, 2000.0, 50.0, length_m=800.0)

    summary_crawl = engine.evaluate_corridor_summary([seg_crawl, seg_moving], PolicyStandard.INDO_HCM)
    assert summary_crawl["averageSpeedKmh"] == 2.4

    summary = engine.evaluate_corridor_summary([seg_stopped, seg_moving], PolicyStandard.INDO_HCM)
    assert summary["totalSegmentsEvaluated"] == 2
    assert summary["averageSpeedKmh"] == 0.0
    assert summary["corridorLevelOfService"] == "F"

    # All segments stopped
    summary_all_stopped = engine.evaluate_corridor_summary([seg_stopped], PolicyStandard.INDO_HCM)
    assert summary_all_stopped["averageSpeedKmh"] == 0.0
    assert summary_all_stopped["corridorLevelOfService"] == "F"


def test_corridor_summary_empty():
    """Verifies graceful and honest handling of empty segment list in corridor summary (no fabricated metrics)."""
    engine = LOSEngine()
    summary = engine.evaluate_corridor_summary([], PolicyStandard.INDO_HCM)
    assert summary["totalSegmentsEvaluated"] == 0
    assert summary["criticalSegmentId"] is None
    assert summary["corridorLevelOfService"] is None
    assert summary["averageSpeedKmh"] is None
    assert summary["averageVolumeCapacityRatio"] is None
    assert summary["averageDensityVehKm"] is None
    assert summary["averageCongestionIndex"] is None


# ============================================================================
# API Endpoint Tests
# ============================================================================

def test_api_traffic_policies():
    """Verifies GET /api/v1/traffic/policies returns supported standards."""
    res = client.get("/api/v1/traffic/policies")
    assert res.status_code == 200
    policies = res.json()
    assert isinstance(policies, list)
    assert len(policies) >= 2

    ids = [p["id"] for p in policies]
    assert "INDO_HCM" in ids
    assert "US_HCM_6TH" in ids

    default_policy = next(p for p in policies if p["id"] == "INDO_HCM")
    assert default_policy["isDefault"] is True


def test_api_corridor_los_default():
    """Verifies GET /api/v1/traffic/corridor/los returns valid corridor summary and segments."""
    res = client.get("/api/v1/traffic/corridor/los")
    assert res.status_code == 200
    data = res.json()
    assert "corridorSummary" in data
    assert "segments" in data

    summary = data["corridorSummary"]
    assert "corridorLevelOfService" in summary
    assert "averageSpeedKmh" in summary
    assert "averageVolumeCapacityRatio" in summary
    assert summary["policyStandard"] == "INDO_HCM"

    segments = data["segments"]
    assert len(segments) >= 8
    for seg in segments:
        assert "segmentId" in seg
        assert "speedKmh" in seg
        assert "flowVehHr" in seg
        assert "volumeCapacityRatio" in seg
        assert "levelOfService" in seg
        assert "provenance" in seg
        assert seg["provenance"]["sourceMode"] in ("REPLAY", "LIVE", "SIMULATION")


def test_api_corridor_los_us_hcm():
    """Verifies GET /api/v1/traffic/corridor/los with policy_standard=US_HCM_6TH."""
    res = client.get("/api/v1/traffic/corridor/los?policy_standard=US_HCM_6TH")
    assert res.status_code == 200
    data = res.json()
    assert data["corridorSummary"]["policyStandard"] == "US_HCM_6TH"


def test_api_corridor_los_invalid_policy():
    """Verifies GET /api/v1/traffic/corridor/los returns 400 for unknown policy standard."""
    res = client.get("/api/v1/traffic/corridor/los?policy_standard=NONEXISTENT_STANDARD")
    assert res.status_code == 400
    data = res.json()
    assert "Invalid policy standard" in data["detail"]


def test_api_segment_los_single():
    """Verifies GET /api/v1/traffic/segment/{segment_id}/los returns single segment detail using exact match."""
    res = client.get("/api/v1/traffic/segment/urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01/los")
    assert res.status_code == 200
    seg = res.json()
    assert seg["segmentId"] == "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    assert "levelOfService" in seg
    assert "volumeCapacityRatio" in seg
    assert "densityVehKm" in seg


def test_api_segment_los_suffix_rejected():
    """Verifies BUG-33: partial suffix without full URN returns 404."""
    res = client.get("/api/v1/traffic/segment/SEG-NR-EB-01/los")
    assert res.status_code == 404


def test_api_segment_los_not_found():
    """Verifies GET /api/v1/traffic/segment/{segment_id}/los returns 404 for unknown segment."""
    res = client.get("/api/v1/traffic/segment/SEG-UNKNOWN-999/los")
    assert res.status_code == 404


def test_compute_segment_los_provenance_honest_quality_scores():
    """
    Verifies that compute_segment_los assigns honest tier-0 synthetic quality score
    (0.70) for SIMULATION feeds per AGENTS.md Section 3, while assigning 0.98 for LIVE and 0.95 for REPLAY.
    """
    engine = LOSEngine()

    # 1. SIMULATION mode defaults to 0.70
    sim_res = engine.compute_segment_los(
        segment_id="SEG-NR-EB-01",
        speed_kmh=25.0,
        flow_vph=1200.0,
        capacity_vph=2400.0,
        source_mode="SIMULATION"
    )
    assert sim_res["provenance"]["sourceMode"] == "SIMULATION"
    assert sim_res["provenance"]["qualityScore"] == 0.70

    # 2. LIVE mode defaults to 0.98
    live_res = engine.compute_segment_los(
        segment_id="SEG-NR-EB-01",
        speed_kmh=25.0,
        flow_vph=1200.0,
        capacity_vph=2400.0,
        source_mode="LIVE"
    )
    assert live_res["provenance"]["sourceMode"] == "LIVE"
    assert live_res["provenance"]["qualityScore"] == 0.98

    # 3. REPLAY mode defaults to 0.95
    replay_res = engine.compute_segment_los(
        segment_id="SEG-NR-EB-01",
        speed_kmh=25.0,
        flow_vph=1200.0,
        capacity_vph=2400.0,
        source_mode="REPLAY"
    )
    assert replay_res["provenance"]["sourceMode"] == "REPLAY"
    assert replay_res["provenance"]["qualityScore"] == 0.95

    # 4. Explicit override preserved
    override_res = engine.compute_segment_los(
        segment_id="SEG-NR-EB-01",
        speed_kmh=25.0,
        flow_vph=1200.0,
        capacity_vph=2400.0,
        source_mode="SIMULATION",
        quality_score=0.85
    )
    assert override_res["provenance"]["qualityScore"] == 0.85


def test_compute_segment_los_forwards_lanes_for_jam_density():
    """
    Verifies BUG-68 (#107): compute_segment_los forwards explicit lanes to hydrodynamics
    so jam density reflects actual lane_count (e.g., 3 lanes * 180 = 540 veh/km).
    """
    engine = LOSEngine()
    stopped_three_lanes = engine.compute_segment_los(
        segment_id="SEG-3LANE",
        speed_kmh=0.0,
        flow_vph=0.0,
        capacity_vph=3600.0,
        free_flow_speed_kmh=45.0,
        lanes=3,
    )
    stopped_one_lane = engine.compute_segment_los(
        segment_id="SEG-1LANE",
        speed_kmh=0.0,
        flow_vph=0.0,
        capacity_vph=1800.0,
        free_flow_speed_kmh=40.0,
        lanes=1,
    )
    assert stopped_three_lanes["densityVehKm"] == 540.0
    assert stopped_one_lane["densityVehKm"] == 180.0


def test_corridor_los_endpoints_align_with_catalog_metadata():
    """
    Verifies BUG-68 (#107): FALLBACK_SEGMENTS and /corridor/los + /segment/{id}/los
    align with canonical capacities and free-flow speeds from corridor_assets.json.
    """
    import json
    from pathlib import Path
    from backend.api.v1.endpoints.traffic import FALLBACK_SEGMENTS

    assets_path = Path(__file__).resolve().parent.parent / "data" / "samples" / "corridor_assets.json"
    catalog = json.loads(assets_path.read_text(encoding="utf-8"))
    by_id = {seg["id"]: seg for seg in catalog["roadSegments"]}

    assert len(FALLBACK_SEGMENTS) == len(by_id)
    for fb in FALLBACK_SEGMENTS:
        cat_seg = by_id[fb["id"]]
        assert fb["capacity"] == cat_seg["capacityVehPerHour"]
        assert fb["free_flow"] == float(cat_seg["freeFlowSpeedKmh"])
        assert fb["lanes"] == cat_seg["laneCount"]

    single_res = client.get("/api/v1/traffic/segment/urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01/los")
    assert single_res.status_code == 200
    seg_payload = single_res.json()
    assert seg_payload["capacityVehHr"] == 3600.0
    assert seg_payload["freeFlowSpeedKmh"] == 45.0

    corridor_res = client.get("/api/v1/traffic/corridor/los")
    assert corridor_res.status_code == 200
    seg_map = {s["segmentId"]: s for s in corridor_res.json()["segments"]}
    eb_01 = seg_map["urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"]
    assert eb_01["capacityVehHr"] == 3600.0
    assert eb_01["freeFlowSpeedKmh"] == 45.0


@pytest.mark.asyncio
async def test_los_endpoints_reject_invalid_source_mode_and_forbid_cross_mode_fabrication():
    """
    Verifies BUG-69 (#108):
    1. Invalid source_mode returns 400.
    2. Requesting LIVE when only REPLAY/SIMULATION exists does not leak other modes
       or fabricate 35.0 km/h / 1200 vph defaults.
    3. A study area segment with zero telemetry returns empty corridor summary / 404 single LOS.
    """
    import json
    from sqlalchemy import text
    from backend.core.database import AsyncSessionLocal

    bad_corridor = client.get("/api/v1/traffic/corridor/los?source_mode=BOGUS")
    assert bad_corridor.status_code == 400

    bad_seg = client.get(
        "/api/v1/traffic/segment/urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01/los?source_mode=BOGUS"
    )
    assert bad_seg.status_code == 400

    # LIVE has no seeded or simulated telemetry in hermetic suite -> must not return REPLAY or 35/1200 defaults
    live_corridor = client.get("/api/v1/traffic/corridor/los?source_mode=LIVE")
    assert live_corridor.status_code == 200
    live_data = live_corridor.json()
    assert live_data["segments"] == []
    assert live_data["corridorSummary"]["corridorLevelOfService"] is None
    assert live_data["corridorSummary"]["averageSpeedKmh"] is None
    assert live_data["corridorSummary"]["totalSegmentsEvaluated"] == 0

    live_single = client.get(
        "/api/v1/traffic/segment/urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01/los?source_mode=LIVE"
    )
    assert live_single.status_code == 404

    # Insert an isolated custom study area + unobserved segment (no telemetry rows)
    sa_id = "urn:ngsi-ld:StudyArea:TEST:BUG69-EMPTY"
    seg_id = "urn:ngsi-ld:RoadSegment:TEST:BUG69-SEG-01"
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("""
                INSERT OR REPLACE INTO study_areas (id, name, city, state, country, boundary_version)
                VALUES (:id, 'Bug69 Empty Area', 'TestCity', 'TestState', 'IN', '1.0')
            """),
            {"id": sa_id},
        )
        await session.execute(
            text("""
                INSERT OR REPLACE INTO road_segments (
                    id, study_area_id, name, direction, length_meters, lane_count,
                    speed_limit_kmh, free_flow_speed_kmh, capacity_veh_per_hour, geom
                ) VALUES (
                    :seg_id, :sa_id, 'Unobserved Link', 'EB', 400.0, 2,
                    50.0, 45.0, 2400, :geom
                )
            """),
            {
                "seg_id": seg_id,
                "sa_id": sa_id,
                "geom": json.dumps({"type": "LineString", "coordinates": [[0.0, 0.0], [0.004, 0.0]]}),
            },
        )
        await session.commit()

    try:
        sa_corridor = client.get(f"/api/v1/traffic/corridor/los?source_mode=REPLAY&study_area_id={sa_id}")
        assert sa_corridor.status_code == 200
        sa_payload = sa_corridor.json()
        assert sa_payload["segments"] == []
        assert sa_payload["corridorSummary"]["corridorLevelOfService"] is None
        assert sa_payload["corridorSummary"]["totalSegmentsEvaluated"] == 0

        sa_single = client.get(f"/api/v1/traffic/segment/{seg_id}/los?source_mode=REPLAY")
        assert sa_single.status_code == 404
    finally:
        async with AsyncSessionLocal() as session:
            await session.execute(text("DELETE FROM road_segments WHERE id = :seg_id"), {"seg_id": seg_id})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa_id"), {"sa_id": sa_id})
            await session.commit()


@pytest.mark.asyncio
async def test_corridor_los_reads_simulation_observations_without_overwriting_replay():
    """
    Verifies BUG-69 (#108): querying ?source_mode=SIMULATION resolves SIMULATION observations
    even when entity_current_state retains protected REPLAY state for that segment.
    """
    import json
    from datetime import datetime, timezone
    from sqlalchemy import text
    from backend.core.database import AsyncSessionLocal

    sa_id = "urn:ngsi-ld:StudyArea:TEST:BUG69-SIM-AREA"
    seg_id = "urn:ngsi-ld:RoadSegment:TEST:BUG69-SIM-01"
    obs_ts = datetime.now(timezone.utc)
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("""
                INSERT OR REPLACE INTO study_areas (id, name, city, state, country, boundary_version)
                VALUES (:id, 'Bug69 Sim Area', 'TestCity', 'TestState', 'IN', '1.0')
            """),
            {"id": sa_id},
        )
        await session.execute(
            text("""
                INSERT OR REPLACE INTO road_segments (
                    id, study_area_id, name, direction, length_meters, lane_count,
                    speed_limit_kmh, free_flow_speed_kmh, capacity_veh_per_hour, geom
                ) VALUES (
                    :seg_id, :sa_id, 'Hermetic Sim Test Link', 'EB', 480.0, 3,
                    50.0, 45.0, 3600, :geom
                )
            """),
            {
                "seg_id": seg_id,
                "sa_id": sa_id,
                "geom": json.dumps({"type": "LineString", "coordinates": [[0.0, 0.0], [0.004, 0.0]]}),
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
                "seg_id": seg_id,
                "obs_ts": obs_ts.isoformat(),
                "metrics": json.dumps({"averageSpeedKmh": 41.0, "vehicleFlowPerHour": 1500.0}),
            },
        )
        await session.execute(
            text("""
                INSERT INTO traffic_observations (
                    observed_at, sensor_id, segment_id, source_mode,
                    average_speed_kmh, vehicle_flow_per_hour, occupancy_percent,
                    queue_length_meters, congestion_index, quality_flag
                ) VALUES (
                    :obs_ts, 'urn:ngsi-ld:TrafficSensor:TEST:BUG69', :seg_id, 'SIMULATION',
                    18.0, 2700.0, 65.0, 85.0, 0.6, 'VALID'
                )
            """),
            {"obs_ts": obs_ts, "seg_id": seg_id},
        )
        await session.commit()

    try:
        sim_single = client.get(f"/api/v1/traffic/segment/{seg_id}/los?source_mode=SIMULATION")
        assert sim_single.status_code == 200
        sim_body = sim_single.json()
        assert sim_body["speedKmh"] == 18.0
        assert sim_body["flowVehHr"] == 2700.0
        assert sim_body["provenance"]["sourceMode"] == "SIMULATION"
        assert sim_body["provenance"]["qualityScore"] == 0.7

        corridor_sim = client.get(f"/api/v1/traffic/corridor/los?source_mode=SIMULATION&study_area_id={sa_id}")
        assert corridor_sim.status_code == 200
        assert len(corridor_sim.json()["segments"]) == 1
        assert corridor_sim.json()["segments"][0]["speedKmh"] == 18.0

        replay_single = client.get(f"/api/v1/traffic/segment/{seg_id}/los?source_mode=REPLAY")
        assert replay_single.status_code == 200
        assert replay_single.json()["provenance"]["sourceMode"] == "REPLAY"
        assert replay_single.json()["speedKmh"] == 41.0
    finally:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text("DELETE FROM traffic_observations WHERE sensor_id = 'urn:ngsi-ld:TrafficSensor:TEST:BUG69'")
            )
            await session.execute(text("DELETE FROM entity_current_state WHERE entity_id = :seg_id"), {"seg_id": seg_id})
            await session.execute(text("DELETE FROM road_segments WHERE id = :seg_id"), {"seg_id": seg_id})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa_id"), {"sa_id": sa_id})
            await session.commit()

