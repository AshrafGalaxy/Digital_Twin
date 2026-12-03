"""
Hermetic verification suite for Issue #5 (TASK-11):
Location-Agnostic Study Area Onboarding & Network Topology Importer.
"""

import asyncio
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.core.database import AsyncSessionLocal
from backend.core.schema_migrator import init_db_schema
from backend.main import app
from backend.services.osm_topology_service import build_geojson_from_overpass_elements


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


def _mock_overpass_elements() -> list:
    return [
        {"type": "node", "id": 1001, "lat": 12.9756, "lon": 77.6001, "tags": {"highway": "traffic_signals"}},
        {"type": "node", "id": 1002, "lat": 12.9752, "lon": 77.6068, "tags": {"highway": "traffic_signals"}},
        {"type": "node", "id": 1003, "lat": 12.9765, "lon": 77.6030},
        {"type": "node", "id": 1004, "lat": 12.9735, "lon": 77.6030},
        {"type": "node", "id": 1005, "lat": 12.9748, "lon": 77.6020},
        {"type": "node", "id": 1006, "lat": 12.9748, "lon": 77.6028},
        {"type": "node", "id": 1007, "lat": 12.9742, "lon": 77.6028},
        {"type": "node", "id": 1008, "lat": 12.9742, "lon": 77.6020},
        {"type": "node", "id": 1009, "lat": 12.9755, "lon": 77.6015, "tags": {"highway": "bus_stop", "name": "MG Road Bus Stop"}},
        {
            "type": "way",
            "id": 2001,
            "nodes": [1001, 1002],
            "tags": {"highway": "primary", "name": "MG Road", "lanes": "3", "maxspeed": "50"},
        },
        {
            "type": "way",
            "id": 2002,
            "nodes": [1003, 1004],
            "tags": {"highway": "secondary", "name": "Church Street"},
        },
        {
            "type": "way",
            "id": 3001,
            "nodes": [1005, 1006, 1007, 1008, 1005],
            "tags": {"building": "commercial", "name": "Barton Centre", "building:levels": "8"},
        },
    ]


def test_build_geojson_from_overpass_and_enrich_endpoints() -> None:
    """Tests Overpass GeoJSON multi-layer synthesis, /fetch-osm, and /{id}/enrich-osm hermetically."""
    bbox = (12.9710, 77.5960, 12.9790, 77.6110)
    built = build_geojson_from_overpass_elements(
        elements=_mock_overpass_elements(),
        bbox=bbox,
        study_area_id="corridor-osm-mgr",
        name="MG Road OSM Corridor",
        primary_highway="MG Road",
    )
    layers = [f["properties"]["layer"] for f in built["features"]]
    assert "study_area" in layers
    assert "roads" in layers
    assert "secondary_streets" in layers
    assert "intersections" in layers
    assert "buildings" in layers
    assert "transit_stops" in layers

    _run(init_db_schema())
    headers = _auth_headers()
    sa_id = "corridor-enrich-test-11"
    _run(_cleanup_study_area(sa_id))

    try:
        with (
            patch(
                "backend.services.osm_topology_service.geocode_corridor_bbox",
                new=AsyncMock(
                    return_value={
                        "centerLatitude": 12.9750,
                        "centerLongitude": 77.6035,
                        "boundingBox": bbox,
                        "displayName": "MG Road, Bengaluru, Karnataka, India",
                    }
                ),
            ),
            patch(
                "backend.services.osm_topology_service.query_overpass_bbox",
                new=AsyncMock(return_value=_mock_overpass_elements()),
            ),
        ):
            fetch_res = client.post(
                "/api/v1/study-areas/fetch-osm",
                json={
                    "studyAreaId": "corridor-osm-mgr",
                    "name": "MG Road OSM",
                    "city": "Bengaluru",
                    "country": "India",
                    "primaryHighway": "MG Road",
                },
                headers=headers,
            )
            assert fetch_res.status_code == 200
            fetch_body = fetch_res.json()
            assert fetch_body["summary"]["buildingsCount"] == 1
            assert fetch_body["summary"]["secondaryStreetsCount"] == 1
            assert fetch_body["summary"]["roadSegmentsCount"] == 1
            assert fetch_body["summary"]["intersectionsCount"] >= 2

            # Onboard minimal study area, then enrich via /{id}/enrich-osm
            onboard_res = client.post(
                "/api/v1/study-areas/onboard",
                json={
                    "id": sa_id,
                    "name": "Minimal Stub Corridor",
                    "city": "Bengaluru",
                    "state": "Karnataka",
                    "country": "India",
                    "primaryHighway": "MG Road",
                    "crosswalkWidthM": 12.0,
                    "minWalkTimeSec": 12.0,
                    "networkGeojson": _sample_corridor_geojson(),
                },
                headers=headers,
            )
            assert onboard_res.status_code == 201
            assert onboard_res.json()["studyArea"]["hasRichGis"] is False

            enrich_res = client.post(
                f"/api/v1/study-areas/{sa_id}/enrich-osm",
                json={"primaryHighway": "MG Road"},
                headers=headers,
            )
            assert enrich_res.status_code == 200
            enrich_body = enrich_res.json()
            assert enrich_body["studyArea"]["hasRichGis"] is True
            assert enrich_body["summary"]["buildingsCount"] == 1
            assert enrich_body["summary"]["secondaryStreetsCount"] == 1
    finally:
        _run(_cleanup_study_area(sa_id))
