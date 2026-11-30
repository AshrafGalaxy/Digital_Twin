"""
Hermetic verification suite for Issue #5 (TASK-11):
Location-Agnostic Study Area Onboarding & Network Topology Importer.
"""

import asyncio
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.core.database import AsyncSessionLocal
from backend.core.schema_migrator import init_db_schema
from backend.main import app


client = TestClient(app)


def _run(coro):
    return asyncio.run(coro)


def _auth_headers() -> dict:
    resp = client.post(
        "/api/v1/auth/login",
        json={"username_or_email": "analyst@pmc.gov.in", "password": "analyst123"},
    )
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['token']}"}


async def _cleanup_study_area(study_area_id: str) -> None:
    await init_db_schema()
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("DELETE FROM study_area_topologies WHERE study_area_id = :id"),
            {"id": study_area_id},
        )
        await session.execute(
            text("DELETE FROM study_areas WHERE id = :id"),
            {"id": study_area_id},
        )
        await session.commit()


def _sample_corridor_geojson() -> dict:
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"id": "INT-DEMO-A", "type": "intersection"},
                "geometry": {"type": "Point", "coordinates": [77.5946, 12.9716]},
            },
            {
                "type": "Feature",
                "properties": {"id": "INT-DEMO-B", "type": "intersection"},
                "geometry": {"type": "Point", "coordinates": [77.6046, 12.9716]},
            },
            {
                "type": "Feature",
                "properties": {"id": "SEG-DEMO-1", "type": "road_segment"},
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[77.5946, 12.9716], [77.6046, 12.9716]],
                },
            },
        ],
    }


def test_list_study_areas_returns_provenance() -> None:
    """GET /api/v1/study-areas returns registered study areas with provenance."""
    _run(init_db_schema())
    res = client.get("/api/v1/study-areas")
    assert res.status_code == 200
    body = res.json()
    assert "studyAreas" in body
    assert body["count"] == len(body["studyAreas"])
    assert body["provenance"]["sourceMode"] == "REPLAY"


def test_onboard_verify_and_read_topology_lifecycle() -> None:
    """Tests generic corridor onboarding, data honesty, 5-layer verification, and state separation."""
    sa_id = "corridor-hermetic-test-11"
    _run(_cleanup_study_area(sa_id))
    headers = _auth_headers()

    try:
        async def _entity_count() -> int:
            async with AsyncSessionLocal() as session:
                res = await session.execute(text("SELECT COUNT(*) FROM entity_current_state"))
                return int(res.scalar() or 0)

        before_count = _run(_entity_count())

        # 1. Reject unsafe pedestrian walk time (< crosswalk_width / 1.2)
        bad_res = client.post(
            "/api/v1/study-areas/onboard",
            json={
                "id": sa_id,
                "name": "MG Road Test Corridor",
                "city": "Bengaluru",
                "state": "Karnataka",
                "country": "India",
                "crosswalkWidthM": 12.0,
                "minWalkTimeSec": 5.0,
                "networkGeojson": _sample_corridor_geojson(),
            },
            headers=headers,
        )
        assert bad_res.status_code == 422

        # 2. Onboard valid corridor (12m / 1.2 = 10s -> minWalkTimeSec=12s)
        ok_res = client.post(
            "/api/v1/study-areas/onboard",
            json={
                "id": sa_id,
                "name": "MG Road Test Corridor",
                "city": "Bengaluru",
                "state": "Karnataka",
                "country": "India",
                "primaryHighway": "MG Road",
                "timezone": "Asia/Kolkata",
                "crosswalkWidthM": 12.0,
                "minWalkTimeSec": 12.0,
                "networkGeojson": _sample_corridor_geojson(),
            },
            headers=headers,
        )
        assert ok_res.status_code == 201
        created = ok_res.json()["studyArea"]
        assert created["id"] == sa_id
        assert created["intersectionsCount"] == 2
        assert created["roadSegmentsCount"] == 1
        assert created["isVerified"] is False
        assert created["canPromoteToAdvisory"] is False
        assert created["status"] == "UNVERIFIED_IMPORT"

        # 3. Detail & Topology endpoints
        detail_res = client.get(f"/api/v1/study-areas/{sa_id}")
        assert detail_res.status_code == 200
        assert detail_res.json()["studyArea"]["city"] == "Bengaluru"

        topo_res = client.get(f"/api/v1/study-areas/{sa_id}/topology")
        assert topo_res.status_code == 200
        topo = topo_res.json()["topology"]
        assert topo["intersectionsCount"] == 2
        assert topo["roadSegmentsCount"] == 1
        assert topo["isVerified"] is False

        # 4. Complete 5-layer verification -> promotes to ACTIVE
        verify_res = client.post(
            f"/api/v1/study-areas/{sa_id}/verify",
            json={
                "layers": {
                    "verified_network": True,
                    "connected_devices": True,
                    "calibration": True,
                }
            },
            headers=headers,
        )
        assert verify_res.status_code == 200
        verified = verify_res.json()["studyArea"]
        assert verified["isVerified"] is True
        assert verified["canPromoteToAdvisory"] is True
        assert verified["status"] == "ACTIVE"

        # 5. State separation: entity_current_state untouched
        assert _run(_entity_count()) == before_count
    finally:
        _run(_cleanup_study_area(sa_id))
