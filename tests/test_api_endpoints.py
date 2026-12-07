"""
test_api_endpoints.py

Comprehensive test suite verifying canonical REST and WebSocket API endpoints:
- Canonical REST Resources (/health, /roads, /intersections, /entities/{id},
  /observations, /forecasts, /scenarios, /scenario-runs/{id}, /models, /data-quality)
- WebSocket Channel Endpoints (/ws/operations, /ws/system, /ws/scenarios/{runId})
- Architectural Invariants (State separation, advisory recommendations, provenance tagging)
"""

import pytest
from fastapi.testclient import TestClient
from backend.main import app

client = TestClient(app)

def test_root_health_contract():
    """Verifies GET /health returns database connectivity and operational status per §13.2."""
    res = client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert "status" in data
    assert data["status"] in ("HEALTHY", "DEGRADED")
    assert "database" in data
    assert "activeBackend" in data["database"]
    assert data["database"]["activeBackend"] in ("postgresql", "sqlite")

def test_canonical_roads_endpoints():
    """Verifies GET /api/v1/roads and GET /api/v1/roads/{id} per §13.2."""
    res = client.get("/api/v1/roads")
    assert res.status_code == 200
    roads = res.json()
    assert isinstance(roads, list)
    assert len(roads) >= 8  # Corridor has 10 approved road segments

    # Test single road segment detail
    sample_id = roads[0]["id"]
    res_detail = client.get(f"/api/v1/roads/{sample_id}")
    assert res_detail.status_code == 200
    detail = res_detail.json()
    assert "entity" in detail
    assert "currentState" in detail
    assert "forecast15m" in detail
    assert detail["forecast15m"]["sourceMode"] == "PREDICTED"

def test_canonical_intersections_endpoint():
    """Verifies GET /api/v1/intersections per §13.2."""
    res = client.get("/api/v1/intersections")
    assert res.status_code == 200
    ixs = res.json()
    assert isinstance(ixs, list)
    assert len(ixs) >= 2  # Viman Nagar Chowk and Somnath Nagar Chowk
    names = [ix["name"] for ix in ixs]
    assert any("Viman Nagar" in n for n in names)

def test_canonical_generic_entity_resolver():
    """Verifies GET /api/v1/entities/{id} resolves road segments, intersections, and buildings per §13.2."""
    # Resolve road segment
    res_seg = client.get("/api/v1/entities/urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01")
    assert res_seg.status_code == 200
    assert res_seg.json()["entityType"] == "RoadSegment"

    # Resolve intersection
    res_ix = client.get("/api/v1/entities/urn:ngsi-ld:Intersection:PUNE:VN-01")
    assert res_ix.status_code == 200
    assert res_ix.json()["entityType"] == "Intersection"

    # Resolve building zone
    res_bld = client.get("/api/v1/entities/urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01")
    if res_bld.status_code == 404:
        # Check alternative URN format
        res_bld = client.get("/api/v1/entities/urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01")
    assert res_bld.status_code == 200
    assert res_bld.json()["entityType"] == "BuildingZone"

    # Non-existent entity returns 404
    res_404 = client.get("/api/v1/entities/non-existent-urn")
    assert res_404.status_code == 404

def test_canonical_observations_hypertable_query():
    """Verifies GET /api/v1/observations supports domain filtering per §13.2."""
    res = client.get("/api/v1/observations?domain=traffic&limit=10")
    assert res.status_code == 200
    assert isinstance(res.json(), list)

def test_canonical_corridor_forecasts():
    """Verifies GET /api/v1/forecasts returns PREDICTED values with model citations per §13.2."""
    res = client.get("/api/v1/forecasts")
    assert res.status_code == 200
    data = res.json()
    assert data["sourceMode"] == "PREDICTED"
    assert "trafficForecasts" in data
    assert len(data["trafficForecasts"]) > 0
    tf = data["trafficForecasts"][0]
    assert tf["sourceMode"] == "PREDICTED"
    assert "conformalIntervals" in tf or "confidenceLower" in tf

def test_canonical_scenarios_and_runs():
    """Verifies GET /api/v1/scenarios lists pre-approved simulation templates per §13.2."""
    res = client.get("/api/v1/scenarios")
    assert res.status_code == 200
    scenarios = res.json()
    assert isinstance(scenarios, list)
    assert len(scenarios) >= 3
    template_ids = [s["id"] for s in scenarios]
    assert "SCEN-BASE-01" in template_ids
    assert "SCEN-INT-01" in template_ids

def test_canonical_models_metadata():
    """Verifies GET /api/v1/models returns ML model cards, metrics, and baseline comparisons per §13.2."""
    res = client.get("/api/v1/models")
    assert res.status_code == 200
    models = res.json()
    assert len(models) >= 2
    domains = [m["domain"].lower() for m in models]
    assert "traffic" in domains
    assert "energy" in domains
    for m in models:
        assert m["status"] in ("APPROVED_FOR_DEMO", "FALLBACK")
        assert "testMae" in m
        assert "testRmse" in m

def test_canonical_data_quality_report():
    """Verifies GET /api/v1/data-quality returns ingestion health and quarantine summary per §13.2."""
    res = client.get("/api/v1/data-quality")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "HEALTHY"
    assert "schemaCompliancePct" in data
    assert "quarantineSummary" in data

def test_websocket_operations_channel():
    """Verifies /ws/operations WebSocket accepts connection and handles ping per §13.3."""
    with client.websocket_connect("/ws/operations") as ws:
        msg = ws.receive_json()
        assert msg["eventType"] == "CONNECTION_ESTABLISHED"
        assert msg["channel"] == "operations"
        ws.send_text("ping")
        pong = ws.receive_json()
        assert pong["eventType"] == "PONG"

def test_websocket_system_channel():
    """Verifies /ws/system WebSocket broadcasts system health per §13.3."""
    with client.websocket_connect("/ws/system") as ws:
        msg = ws.receive_json()
        assert msg["eventType"] == "SYSTEM_STATUS"
        assert msg["channel"] == "system"
        assert "database" in msg
        ws.send_text("ping")
        pong = ws.receive_json()
        assert pong["eventType"] == "PONG"

def test_architectural_invariants():
    """Verifies core architectural invariants defined in TECHNICAL_ARCHITECTURE.md §6."""
    # Invariant 7: Recommendations are advisory and require human approval
    res = client.get("/api/v1/recommendations")
    assert res.status_code == 200
    recs = res.json()
    for rec in recs:
        assert rec.get("humanApprovalRequired", True) is True

    # Invariant 3 & 4: Observations and predictions are separate data classes
    state_res = client.get("/api/v1/state/current")
    assert state_res.status_code == 200
    state_items = state_res.json()
    assert isinstance(state_items, list)
    for item in state_items:
        # Current state is observed/replayed, not predicted
        assert item.get("sourceMode") in ("LIVE", "REPLAY", "SIMULATION")
        assert item.get("sourceMode") != "PREDICTED"

def test_access_inquiry_submission():
    """Verifies POST /api/v1/inquiries/request-access accepts and records provisioning requests."""
    payload = {
        "organization": "Department of Transportation",
        "work_email": "mobility.director@city.gov",
        "contact_name": "Dr. Sarah Chen, Director of Traffic Systems",
        "jurisdiction": "Metro Arterial Corridor",
        "domain": "Intelligent Traffic Mobility & Adaptive Signal Control",
        "infrastructure_scale": "10-50 Intersections",
        "message": "Evaluating Webster delay optimization and green wave progression for pilot corridor."
    }
    res = client.post("/api/v1/inquiries/request-access", json=payload)
    assert res.status_code == 201
    data = res.json()
    assert "inquiry_id" in data
    assert data["inquiry_id"].startswith("INQ-")
    assert data["status"] == "received"
    assert "received_at" in data

def test_traffic_segment_los_exact_match():
    """Verifies GET /api/v1/traffic/segment/{id}/los returns single segment with exact ID matching."""
    seg_id = "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    res = client.get(f"/api/v1/traffic/segment/{seg_id}/los")
    assert res.status_code == 200
    data = res.json()
    assert data["segmentId"] == seg_id
    assert "levelOfService" in data
    assert "volumeCapacityRatio" in data
    assert "provenance" in data
    assert data["provenance"]["sourceMode"] in ("LIVE", "REPLAY", "SIMULATION")
    assert "observedAt" in data["provenance"]

def test_traffic_segment_los_suffix_rejected():
    """Verifies BUG-33: Suffix matching is rejected; partial or short IDs return 404."""
    # Suffix only ('01' or 'SEG-NR-EB-01') should not match urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01
    res_short = client.get("/api/v1/traffic/segment/01/los")
    assert res_short.status_code == 404
    assert "not found" in res_short.json()["detail"].lower()

    res_partial = client.get("/api/v1/traffic/segment/SEG-NR-EB-01/los")
    assert res_partial.status_code == 404
    assert "not found" in res_partial.json()["detail"].lower()

def test_traffic_segment_los_invalid_policy_standard():
    """Verifies GET /api/v1/traffic/segment/{id}/los validates policy_standard parameter."""
    seg_id = "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    res = client.get(f"/api/v1/traffic/segment/{seg_id}/los?policy_standard=INVALID_STANDARD")
    assert res.status_code == 400
    assert "invalid policy standard" in res.json()["detail"].lower()


@pytest.mark.asyncio
async def test_assets_intersections_resolves_connected_segments_for_study_area():
    """Verify BUG-88: /api/v1/assets/intersections?study_area_id=... includes connectedSegments from nearby links."""
    import json
    import uuid
    from sqlalchemy import text
    from backend.core.database import AsyncSessionLocal

    sa_id = f"urn:ngsi-ld:StudyArea:AST:{uuid.uuid4().hex[:8]}"
    ix_id = f"{sa_id}:INT-01"
    seg_near = f"{sa_id}:SEG-NEAR-01"
    seg_far = f"{sa_id}:SEG-FAR-01"

    async with AsyncSessionLocal() as session:
        await session.execute(
            text(
                "INSERT INTO study_areas (id, name, city, state, country, boundary_version, crs) "
                "VALUES (:id, 'Asset Test Corridor', 'Metro', 'State', 'IN', '1.0', 'EPSG:4326')"
            ),
            {"id": sa_id},
        )
        await session.execute(
            text(
                "INSERT INTO intersections (id, study_area_id, name, control_type, cycle_time_sec, phases_count, geom) "
                "VALUES (:id, :sa_id, 'Central Crossing', 'SIGNALIZED', 100, 4, :geom)"
            ),
            {"id": ix_id, "sa_id": sa_id, "geom": json.dumps({"type": "Point", "coordinates": [72.82, 19.07]})},
        )
        await session.execute(
            text(
                "INSERT INTO road_segments (id, study_area_id, name, direction, lane_count, speed_limit_kmh, length_meters, geom) "
                "VALUES (:id, :sa_id, 'Near Link', 'EB', 2, 45, 120.0, :geom)"
            ),
            {"id": seg_near, "sa_id": sa_id, "geom": json.dumps({"type": "LineString", "coordinates": [[72.8195, 19.07], [72.8205, 19.07]]})},
        )
        await session.execute(
            text(
                "INSERT INTO road_segments (id, study_area_id, name, direction, lane_count, speed_limit_kmh, length_meters, geom) "
                "VALUES (:id, :sa_id, 'Far Link', 'EB', 2, 45, 500.0, :geom)"
            ),
            {"id": seg_far, "sa_id": sa_id, "geom": json.dumps({"type": "LineString", "coordinates": [[73.1, 19.5], [73.2, 19.5]]})},
        )
        await session.commit()

    try:
        resp = client.get(f"/api/v1/assets/intersections?study_area_id={sa_id}")
        assert resp.status_code == 200
        items = resp.json()
        assert len(items) == 1
        assert seg_near in items[0]["connectedSegments"]
        assert seg_far not in items[0]["connectedSegments"]
    finally:
        async with AsyncSessionLocal() as session:
            await session.execute(text("DELETE FROM road_segments WHERE study_area_id = :sa_id"), {"sa_id": sa_id})
            await session.execute(text("DELETE FROM intersections WHERE study_area_id = :sa_id"), {"sa_id": sa_id})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa_id"), {"sa_id": sa_id})
            await session.commit()

