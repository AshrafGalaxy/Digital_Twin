"""
test_recommendations_and_health.py

Unit and integration tests for Phase 6: Advisory Recommendation & Governance Workflow (D-10)
and Platform Reliability, Security, and Diagnostics (D-11).
Tests rule evaluation, human governance invariants, audit trail logging, and subsystem health checks.
"""

from pathlib import Path
import sys
import pytest
from fastapi.testclient import TestClient

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from backend.main import app
from backend.schemas.recommendations import (
    AdvisoryRecommendation,
    RecommendationDomain,
    RecommendationSeverity,
    RecommendationStatus
)
from backend.services.rule_engine import AdvisoryRuleEngine, rule_engine


@pytest.fixture(autouse=True)
def reset_rule_engine_state():
    """Hermetic isolation fixture: resets rule engine singleton to initial seed state."""
    rule_engine.reset_state()
    yield
    rule_engine.reset_state()


@pytest.fixture
def client():
    return TestClient(app)


def _analyst_headers(client: TestClient):
    res = client.post("/api/v1/auth/login", json={
        "username_or_email": "analyst@pmc.gov.in",
        "password": "analyst123",
    })
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['token']}"}


def test_rule_engine_initial_seeding_and_invariants():
    """Verifies that the rule engine initializes with realistic seeded advisories and mandatory governance flags."""
    recs = rule_engine.list_recommendations()
    assert all(r.recommendationId != "REC-TRF-20260920-001" for r in recs)
    assert all(not r.isFixture for r in recs)

    trf_rec = rule_engine.get_recommendation("REC-TRF-20260920-001")
    assert trf_rec is not None
    assert trf_rec.isFixture is True
    assert trf_rec.domain == RecommendationDomain.TRAFFIC
    assert trf_rec.humanApprovalRequired is True
    assert "human verification" in trf_rec.governanceNotice.lower()
    assert trf_rec.evidence.modelVersion != "traffic-xgb-v1"
    assert trf_rec.evidence.observedOrPredictedValue != 17.8

    nrg_rec = rule_engine.get_recommendation("REC-NRG-20260920-002")
    assert nrg_rec is not None
    assert nrg_rec.isFixture is True
    assert nrg_rec.humanApprovalRequired is True
    assert nrg_rec.evidence.threshold == 4800.0


def test_review_lifecycle_and_audit_trail_preservation():
    """Verifies that human governance review updates status and appends to the chronological audit log."""
    engine = AdvisoryRuleEngine()
    rec_id = "REC-TRF-20260920-001"

    # Initial state should be ACTIVE
    rec = engine.get_recommendation(rec_id)
    assert rec is not None
    assert rec.status == RecommendationStatus.ACTIVE
    initial_audit_len = len(rec.auditTrail)

    # 1. Transition to UNDER_REVIEW
    updated = engine.review_recommendation(
        rec_id=rec_id,
        new_status=RecommendationStatus.UNDER_REVIEW,
        reviewer="Traffic Cell Senior Engineer",
        notes="Field CCTV confirms eastbound queue spillback at Viman Nagar Chowk."
    )
    assert updated is not None
    assert updated.status == RecommendationStatus.UNDER_REVIEW
    assert len(updated.auditTrail) == initial_audit_len + 1
    assert updated.auditTrail[-1].reviewer == "Traffic Cell Senior Engineer"
    assert updated.auditTrail[-1].previousStatus == RecommendationStatus.ACTIVE
    assert updated.auditTrail[-1].newStatus == RecommendationStatus.UNDER_REVIEW

    # 2. Transition to ACKNOWLEDGED
    final_rec = engine.review_recommendation(
        rec_id=rec_id,
        new_status=RecommendationStatus.ACKNOWLEDGED,
        reviewer="Municipal Deputy Commissioner",
        notes="Approved manual cycle adjustment outside platform."
    )
    assert final_rec is not None
    assert final_rec.status == RecommendationStatus.ACKNOWLEDGED
    assert len(final_rec.auditTrail) == initial_audit_len + 2
    assert final_rec.auditTrail[-1].newStatus == RecommendationStatus.ACKNOWLEDGED


def test_api_recommendation_filtering_and_review(client):
    """Verifies REST endpoints for listing, filtering, and reviewing recommendations."""
    # 1. Filter by TRAFFIC domain
    res = client.get("/api/v1/recommendations?domain=TRAFFIC")
    assert res.status_code == 200
    traffic_recs = res.json()
    assert all(r["recommendationId"] != "REC-TRF-20260920-001" for r in traffic_recs)
    assert all(r.get("evidence", {}).get("observedOrPredictedValue") != 17.8 for r in traffic_recs)
    for r in traffic_recs:
        assert r["domain"] == "TRAFFIC"

    # 2. Summary stats
    res_sum = client.get("/api/v1/recommendations/summary")
    assert res_sum.status_code == 200
    summary = res_sum.json()
    assert summary["totalActive"] >= 0
    assert "TRAFFIC" in summary["byDomain"]

    # 3. Execute review via API. The stored reviewer is the token subject.
    rec_id = "REC-NRG-20260920-002"
    headers = _analyst_headers(client)
    review_res = client.post(
        f"/api/v1/recommendations/{rec_id}/review",
        headers=headers,
        json={
            "newStatus": "UNDER_REVIEW",
            "reviewer": "anonymous",
            "notes": "Checking chiller stage schedule."
        }
    )
    assert review_res.status_code == 200
    updated = review_res.json()
    assert updated["status"] == "UNDER_REVIEW"
    assert updated["auditTrail"][-1]["reviewer"] == "usr-analyst-01"
    assert updated["auditTrail"][-1]["reviewer"] != "anonymous"


def test_api_review_records_token_subject_for_each_transition(client):
    """Dismiss, acknowledge, and under-review each store the authenticated subject."""
    source = rule_engine.get_recommendation("REC-TRF-20260920-001")
    assert source is not None
    rec_id = "REC-REVIEW-SESSION-01"
    rule_engine.add_custom_recommendation(source.model_copy(update={"recommendationId": rec_id}))
    headers = _analyst_headers(client)
    for new_status in ("UNDER_REVIEW", "ACKNOWLEDGED", "DISMISSED"):
        res = client.post(
            f"/api/v1/recommendations/{rec_id}/review",
            headers=headers,
            json={"newStatus": new_status, "reviewer": "anonymous", "notes": "Session bound review."},
        )
        assert res.status_code == 200
        entry = res.json()["auditTrail"][-1]
        assert entry["newStatus"] == new_status
        assert entry["reviewer"] == "usr-analyst-01"


def test_api_review_anonymous_does_not_change_status(client):
    """A review call without a session returns 401 and leaves the advisory unchanged."""
    rec_id = "REC-TRF-20260920-001"
    before = client.get(f"/api/v1/recommendations/{rec_id}")
    assert before.status_code == 200
    before_body = before.json()
    res = client.post(
        f"/api/v1/recommendations/{rec_id}/review",
        json={"newStatus": "DISMISSED", "reviewer": "anonymous"},
    )
    assert res.status_code == 401
    after = client.get(f"/api/v1/recommendations/{rec_id}").json()
    assert after["status"] == before_body["status"]
    assert len(after["auditTrail"]) == len(before_body["auditTrail"])


def test_health_check_deep_subsystem_reporting(client):
    """Verifies that /api/v1/health returns detailed diagnostic indicators for all subsystems."""
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    data = res.json()

    assert data["status"] in ("HEALTHY", "DEGRADED")
    assert data["governanceMode"] == "HUMAN_ADVISORY"
    assert "subsystems" in data

    subsystems = data["subsystems"]
    assert "database" in subsystems
    assert subsystems["mlTrafficModel"] is True
    assert subsystems["mlEnergyModel"] is True
    assert subsystems["simulationEngine"] is True
    assert subsystems["scenarioTemplatesCount"] >= 3
    assert subsystems["activeAdvisoriesCount"] >= 0
    assert isinstance(subsystems["mqttBrokerHost"], str) and ":" in subsystems["mqttBrokerHost"]
    assert isinstance(subsystems["mqttBrokerConnected"], bool)
    assert 0.0 <= subsystems["schemaCompliancePct"] <= 100.0
    assert subsystems["activeRoadSegmentsCount"] >= 1
    assert subsystems["activeSensorsCount"] >= 1


def test_recommendation_non_actuation_invariant():
    """Verifies that recommendations contain no physical actuator triggers and remain strictly advisory."""
    for rec in rule_engine.list_recommendations():
        assert rec.humanApprovalRequired is True
        assert "no physical intervention" in rec.governanceNotice.lower() or "requires human verification" in rec.governanceNotice.lower()
        # Verify no external actuation URLs or webhook triggers
        assert not hasattr(rec, "actuatorEndpoint")
        assert not hasattr(rec, "autoExecute")


def test_api_authorize_rejects_dismissed_and_under_review_decisions(client):
    """Dismissed and under-review decisions must go through /review, never minting MDO-* in /authorize."""
    headers = _analyst_headers(client)
    for bad_decision in ("DISMISSED", "UNDER_REVIEW"):
        res = client.post(
            "/api/v1/recommendations/REC-TRF-20260920-001/authorize",
            headers=headers,
            json={
                "shiftId": "SHIFT-B",
                "decision": bad_decision,
                "notes": "Should be routed to /review",
                "concurringToken": headers["Authorization"].split(" ")[1],
            },
        )
        assert res.status_code == 400
        assert "review" in res.json()["detail"].lower()
    assert rule_engine.get_dispatch_order("REC-TRF-20260920-001") is None


def test_recommendations_and_audit_logs_custom_study_area_isolation(client):
    """Recommendations, summary, and audit logs scope strictly by study_area_id."""
    import asyncio
    from sqlalchemy import text as sql_text
    from backend.core.database import AsyncSessionLocal

    custom_sa = "urn:ngsi-ld:StudyArea:TEST:REC-SCOPE"
    custom_seg = "urn:ngsi-ld:RoadSegment:TEST:SEG-REC-01"
    custom_rec_id = "REC-CUSTOM-SCOPE-01"

    base_rec = rule_engine.get_recommendation("REC-TRF-20260920-001")
    assert base_rec is not None
    scoped_rec = base_rec.model_copy(
        update={
            "recommendationId": custom_rec_id,
            "targetEntityId": custom_seg,
            "isFixture": False,
            "status": RecommendationStatus.ACTIVE,
        }
    )
    rule_engine.add_custom_recommendation(scoped_rec)

    async def _seed_and_cleanup(seed: bool):
        async with AsyncSessionLocal() as session:
            if seed:
                await session.execute(
                    sql_text(
                        "INSERT OR REPLACE INTO study_areas (id, name, city, state, country, corridor_length_km, boundary_version, crs) "
                        "VALUES (:id, 'Scoped Area', 'TestCity', 'TS', 'India', 1.2, '1.0.0', 'EPSG:4326')"
                    ),
                    {"id": custom_sa},
                )
                await session.execute(
                    sql_text(
                        "INSERT OR REPLACE INTO road_segments (id, study_area_id, name, direction, length_meters, lane_count, speed_limit_kmh, free_flow_speed_kmh, geom) "
                        "VALUES (:id, :sa, 'Scoped Link', 'EB', 300.0, 2, 50.0, 45.0, '{}')"
                    ),
                    {"id": custom_seg, "sa": custom_sa},
                )
                await session.commit()
            else:
                await session.execute(sql_text("DELETE FROM advisory_recommendations WHERE recommendation_id = :r"), {"r": custom_rec_id})
                await session.execute(sql_text("DELETE FROM road_segments WHERE id = :id"), {"id": custom_seg})
                await session.execute(sql_text("DELETE FROM study_areas WHERE id = :id"), {"id": custom_sa})
                await session.commit()

    asyncio.run(_seed_and_cleanup(True))
    try:
        res_list = client.get(f"/api/v1/recommendations?study_area_id={custom_sa}")
        assert res_list.status_code == 200
        ids = [r["recommendationId"] for r in res_list.json()]
        assert custom_rec_id in ids
        assert all("PUNE" not in r["targetEntityId"] for r in res_list.json())

        res_sum = client.get(f"/api/v1/recommendations/summary?study_area_id={custom_sa}")
        assert res_sum.status_code == 200
        assert res_sum.json()["totalActive"] == 1

        res_logs = client.get(f"/api/v1/recommendations/audit/logs?study_area_id={custom_sa}")
        assert res_logs.status_code == 200
        assert all("PUNE" not in log["targetEntityId"] for log in res_logs.json())
    finally:
        asyncio.run(_seed_and_cleanup(False))
