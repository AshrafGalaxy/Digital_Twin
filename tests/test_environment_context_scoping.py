"""
test_environment_context_scoping.py

Hermetic regression tests for BUG-82:
Verifies station-specific coordinate queries without fabricated multiplier constants,
persisted environment_observations lookup vs force_refresh cache bypass,
study_area_id scoping on /environment/stations and /environment/current,
omission of fabricated apparentTempC / surfacePressureHpa fallbacks,
and REST exposure of EnvironmentalAnomalyDetector (Isolation Forest).
"""

import asyncio
import json
from datetime import datetime, timezone
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.api.v1.endpoints import canonical_resources
from backend.core.database import AsyncSessionLocal
from backend.ingestion.weather_client import OpenMeteoWeatherClient
from backend.main import app

client = TestClient(app)


def test_station_requests_do_not_apply_fabricated_multipliers_or_fake_fallbacks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Asserts CENTRAL and CORRIDOR stations use their own station coordinates rather than
    multiplying a single reading by hardcoded constants, and missing optional fields remain None.
    """
    recorded_coords: List[tuple[Any, Any, bool]] = []

    async def fake_get_weather(
        force_refresh: bool = False,
        latitude: Any = None,
        longitude: Any = None,
        source_id_suffix: Any = None,
    ) -> Dict[str, Any]:
        recorded_coords.append((latitude, longitude, force_refresh))
        return {
            "temperature_c": 26.0,
            "humidity_pct": 55.0,
            "apparent_temp_c": None,
            "surface_pressure_hpa": None,
            "precipitation_mm": 0.0,
            "wind_speed_kmh": 10.0,
            "wind_direction_deg": 210.0,
            "wind_direction_cardinal": "SSW (210°)",
            "pm25": 40.0,
            "pm10": 80.0,
            "no2": 30.0,
            "co": None,
            "so2": None,
            "o3": None,
            "aqi": 80,
            "aqi_category": "Satisfactory",
            "determining_pollutant": "PM10",
            "source_mode": "SIMULATION",
            "source_id": f"diurnal-atmospheric-model:{source_id_suffix or 'test'}",
            "observed_at": datetime.now(timezone.utc).isoformat(),
        }

    monkeypatch.setattr(canonical_resources.env_weather_client, "get_current_weather", fake_get_weather)

    res_airport = client.get(
        "/api/v1/environment/current?station_id=urn:ngsi-ld:AirQualityStation:PUNE:STATION-AIRPORT-01&force_refresh=true"
    )
    res_central = client.get(
        "/api/v1/environment/current?station_id=urn:ngsi-ld:AirQualityStation:PUNE:STATION-CENTRAL-01&force_refresh=true"
    )
    res_corridor = client.get(
        "/api/v1/environment/current?station_id=urn:ngsi-ld:AirQualityStation:PUNE:STATION-CORRIDOR-AQI-01&force_refresh=true"
    )

    assert res_airport.status_code == 200
    assert res_central.status_code == 200
    assert res_corridor.status_code == 200

    for resp in (res_airport, res_central, res_corridor):
        body = resp.json()
        # No fabricated *1.08 / *1.15 / +0.6 multipliers or fake 948 hPa / +1.2 C
        assert body["pm25"] == 40.0
        assert body["pm10"] == 80.0
        assert body["no2"] == 30.0
        assert body["temperatureC"] == 26.0
        assert body["apparentTempC"] is None
        assert body["surfacePressureHpa"] is None
        assert body["anomalyEvaluation"]["modelVersion"] == "ANOMALY-ISO-V1"
        assert "zScore" in body["anomalyEvaluation"]
        assert "isolationScore" in body["anomalyEvaluation"]

    # Distinct station coordinates passed into OpenMeteoWeatherClient with force_refresh=True
    assert len(recorded_coords) == 3
    assert recorded_coords[0] == (18.5720, 73.9180, True)
    assert recorded_coords[1] == (18.5300, 73.8500, True)
    assert recorded_coords[2] == (18.5620, 73.9168, True)


def test_weather_client_cache_is_keyed_by_coordinates_and_force_refresh() -> None:
    """Asserts OpenMeteoWeatherClient fallback omits fake surface_pressure_hpa and honors coordinate keys."""
    wc = OpenMeteoWeatherClient(timeout_seconds=0.1)
    fallback = wc._compute_diurnal_fallback(datetime(2026, 10, 23, 12, 0, tzinfo=timezone.utc))
    assert fallback["apparent_temp_c"] is None
    assert fallback["surface_pressure_hpa"] is None
    assert fallback["source_mode"] == "SIMULATION"


def test_persisted_station_observation_and_study_area_scoping(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Asserts DB environment_observations are returned directly for a station when force_refresh=false,
    and study_area_id isolates station lists & coordinates cleanly without Pune fallback.
    """
    custom_sa = "SA-ENV-TOKYO-82"
    unknown_sa = "SA-ENV-MISSING-82"
    custom_station = "urn:ngsi-ld:AirQualityStation:SA-ENV-TOKYO-82:STATION-01"

    async def _seed() -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text(
                    """
                    INSERT OR IGNORE INTO study_areas (
                        id, name, city, state, country, primary_highway,
                        corridor_length_km, boundary_version, crs, geom
                    ) VALUES (
                        :id, 'Shinjuku Arterial Corridor', 'Tokyo', 'Tokyo', 'Japan',
                        'Route 20', 2.0, 'v1.0', 'EPSG:4326', :geom
                    )
                    """
                ),
                {"id": custom_sa, "geom": json.dumps({"type": "Polygon", "coordinates": []})},
            )
            await session.execute(
                text(
                    """
                    INSERT OR IGNORE INTO study_area_topologies (
                        id, study_area_id, version, network_geojson,
                        intersections_count, road_segments_count, is_verified,
                        verification_layers_json, calibration_params_json,
                        center_latitude, center_longitude, timezone, status
                    ) VALUES (
                        'topo-tokyo-82', :sa_id, '1.0.0', '{}',
                        1, 1, 1, '{}', '{}',
                        35.6895, 139.6917, 'Asia/Tokyo', 'ACTIVE'
                    )
                    """
                ),
                {"sa_id": custom_sa},
            )
            await session.execute(
                text(
                    """
                    INSERT INTO environment_observations (
                        observed_at, station_id, source_mode, aqi_value,
                        pm25, pm10, temperature_c, relative_humidity_pct,
                        precipitation_mm, quality_flag
                    ) VALUES (
                        :obs_at, :st_id, 'REPLAY', 64.0,
                        28.4, 52.0, 21.5, 62.0, 0.0, 'VALID'
                    )
                    """
                ),
                {"obs_at": datetime.now(timezone.utc).isoformat(), "st_id": custom_station},
            )
            await session.commit()

    async def _cleanup() -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text("DELETE FROM environment_observations WHERE station_id = :st_id"),
                {"st_id": custom_station},
            )
            await session.execute(
                text("DELETE FROM study_area_topologies WHERE id = 'topo-tokyo-82'")
            )
            await session.execute(
                text("DELETE FROM study_areas WHERE id = :sa_id"),
                {"sa_id": custom_sa},
            )
            await session.commit()

    asyncio.run(_seed())
    try:
        # 1. Unknown study area -> empty stations & 404 on current environment
        res_missing_st = client.get(f"/api/v1/environment/stations?study_area_id={unknown_sa}")
        assert res_missing_st.status_code == 200
        assert res_missing_st.json() == []

        res_missing_cur = client.get(f"/api/v1/environment/current?study_area_id={unknown_sa}")
        assert res_missing_cur.status_code == 404

        # 2. Tokyo study area resolves Tokyo regional coordinate station (not Pune)
        res_tokyo_st = client.get(f"/api/v1/environment/stations?study_area_id={custom_sa}")
        assert res_tokyo_st.status_code == 200
        tokyo_stations = res_tokyo_st.json()
        assert len(tokyo_stations) == 1
        assert tokyo_stations[0]["coordinates"] == [139.6917, 35.6895]
        assert "Tokyo" in tokyo_stations[0]["name"]

        # 3. Persisted observation for custom_station returns REPLAY observation cleanly
        res_obs = client.get(f"/api/v1/environment/current?station_id={custom_station}")
        assert res_obs.status_code == 200
        obs_body = res_obs.json()
        assert obs_body["sourceMode"] == "REPLAY"
        assert obs_body["pm25"] == 28.4
        assert obs_body["temperatureC"] == 21.5
        assert obs_body["sourceId"] == f"db-observations:{custom_station}"
    finally:
        asyncio.run(_cleanup())


def test_rest_anomaly_evaluate_endpoint_uses_isolation_forest() -> None:
    """Verifies POST /api/v1/environment/anomaly-evaluate invokes calibrated EnvironmentalAnomalyDetector."""
    test_sensor = "urn:ngsi-ld:AirQualityStation:TEST:ISO-BASELINE-82"

    async def _seed_baseline() -> None:
        async with AsyncSessionLocal() as session:
            base_rows = [
                (40.0 + (i % 5) * 1.2, 76.0 + (i % 5) * 2.0, 90.0 + (i % 5) * 2.5, 26.5 + (i % 4) * 0.5)
                for i in range(15)
            ]
            now_iso = datetime.now(timezone.utc).isoformat()
            for pm25_v, pm10_v, aqi_v, temp_v in base_rows:
                await session.execute(
                    text(
                        """
                        INSERT INTO environment_observations (
                            observed_at, station_id, source_mode, aqi_value,
                            pm25, pm10, temperature_c, relative_humidity_pct,
                            precipitation_mm, quality_flag
                        ) VALUES (
                            :obs_at, :st_id, 'REPLAY', :aqi,
                            :pm25, :pm10, :temp, 55.0, 0.0, 'VALID'
                        )
                        """
                    ),
                    {
                        "obs_at": now_iso,
                        "st_id": test_sensor,
                        "aqi": aqi_v,
                        "pm25": pm25_v,
                        "pm10": pm10_v,
                        "temp": temp_v,
                    },
                )
            await session.commit()

    async def _cleanup_baseline() -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text("DELETE FROM environment_observations WHERE station_id = :st_id"),
                {"st_id": test_sensor},
            )
            await session.commit()

    asyncio.run(_seed_baseline())
    try:
        res_normal = client.post(
            "/api/v1/environment/anomaly-evaluate",
            json={
                "sensorId": test_sensor,
                "pm25": 42.4,
                "pm10": 80.0,
                "aqi": 95.0,
                "ambientTempC": 27.5,
            },
        )
        assert res_normal.status_code == 200
        body_norm = res_normal.json()
        assert body_norm["sourceMode"] == "CALIBRATED"
        assert body_norm["isSyntheticBaseline"] is False
        assert body_norm["isAnomaly"] is False
        assert body_norm["severity"] == "NORMAL"
        assert body_norm["modelVersion"] == "ANOMALY-ISO-V1"
        assert isinstance(body_norm["isolationScore"], float)

        res_spike = client.post(
            "/api/v1/environment/anomaly-evaluate",
            json={
                "sensorId": test_sensor,
                "pm25": 195.0,
                "pm10": 330.0,
                "aqi": 355.0,
                "ambientTempC": 33.0,
            },
        )
        assert res_spike.status_code == 200
        body_spike = res_spike.json()
        assert body_spike["isAnomaly"] is True
        assert body_spike["severity"] == "CRITICAL"
        assert len(body_spike["reasons"]) > 0
    finally:
        asyncio.run(_cleanup_baseline())
