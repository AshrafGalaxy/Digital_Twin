"""
test_energy_study_area_scoping.py

Hermetic integration regression tests for BUG-81:
Verifies strict study_area_id scoping across energy topology, telemetry ticks,
microgrid summary, Kirchhoff power balance, feeder thermal margins, building
thermal zones, solar PV arrays, demand-response advisories, BESS schedule lookup,
and /assets/energy without cross-corridor leakage.
"""

import asyncio
import json
from typing import Any, Dict

from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.core.database import AsyncSessionLocal
from backend.main import app

client = TestClient(app)

REFERENCE_CORRIDOR_ID = "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR"
CUSTOM_STUDY_AREA_ID = "SA-TEST-SYDNEY-81"
EMPTY_STUDY_AREA_ID = "SA-TEST-EMPTY-81"


def _auth_header() -> Dict[str, str]:
    res = client.post(
        "/api/v1/auth/login",
        json={"username_or_email": "analyst@pmc.gov.in", "password": "analyst123"},
    )
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['token']}"}


async def _seed_custom_study_area_fixtures() -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(
            text(
                """
                INSERT OR IGNORE INTO study_areas (
                    id, name, city, state, country, primary_highway,
                    corridor_length_km, boundary_version, crs, geom
                ) VALUES (
                    :id, :name, :city, :state, :country, :highway,
                    2.5, 'v1.0', 'EPSG:4326', :geom
                )
                """
            ),
            {
                "id": CUSTOM_STUDY_AREA_ID,
                "name": "Sydney Parramatta Energy Corridor",
                "city": "Sydney",
                "state": "NSW",
                "country": "Australia",
                "highway": "Parramatta Rd",
                "geom": json.dumps({"type": "Polygon", "coordinates": []}),
            },
        )
        await session.execute(
            text(
                """
                INSERT OR IGNORE INTO study_areas (
                    id, name, city, state, country, primary_highway,
                    corridor_length_km, boundary_version, crs, geom
                ) VALUES (
                    :id, :name, :city, :state, :country, :highway,
                    1.2, 'v1.0', 'EPSG:4326', :geom
                )
                """
            ),
            {
                "id": EMPTY_STUDY_AREA_ID,
                "name": "Uninstrumented Test Corridor",
                "city": "Bristol",
                "state": "SW",
                "country": "UK",
                "highway": "A38",
                "geom": json.dumps({"type": "Polygon", "coordinates": []}),
            },
        )
        await session.execute(
            text(
                """
                INSERT OR IGNORE INTO building_zones (
                    id, study_area_id, name, category, gross_floor_area_sqm,
                    occupancy_type, sanctioned_load_kva, contract_demand_kw,
                    geom, properties
                ) VALUES (
                    'BLD-SYD-TEST-01', :sa_id, 'Sydney Civic Precinct', 'COMMERCIAL_OFFICE',
                    8200.0, 'OFFICE', 2000.0, 1700.0, :geom, :props
                )
                """
            ),
            {
                "sa_id": CUSTOM_STUDY_AREA_ID,
                "geom": json.dumps({"type": "Point", "coordinates": [151.003, -33.815]}),
                "props": json.dumps({"substation": "SUB-SYD-TEST-01", "averageDaytimeDemandKW": 950.0}),
            },
        )

        nodes = [
            ("SUB-SYD-TEST-01", CUSTOM_STUDY_AREA_ID, "Sydney Primary 33kV/11kV", "SUBSTATION", None, 33.0, 5000.0, 87.5, "{}"),
            ("FDR-SYD-TEST-01", CUSTOM_STUDY_AREA_ID, "Feeder Sydney Central", "FEEDER", "SUB-SYD-TEST-01", 11.0, 3000.0, 157.5, json.dumps({"feederLengthKm": 1.1})),
            ("PV-SYD-TEST-01", CUSTOM_STUDY_AREA_ID, "Sydney Civic Rooftop PV", "SOLAR_PV", "FDR-SYD-TEST-01", 0.415, 500.0, 695.0, "{}"),
            ("LOAD-SYD-TEST-01", CUSTOM_STUDY_AREA_ID, "Sydney Civic Building Load", "BUILDING_LOAD", "FDR-SYD-TEST-01", 0.415, 1700.0, 2365.0, json.dumps({"category": "COMMERCIAL_OFFICE"})),
        ]
        for node_id, sa_id, name, ntype, pid, v_kv, cap_kva, amps, props in nodes:
            await session.execute(
                text(
                    """
                    INSERT OR IGNORE INTO energy_network_nodes (
                        node_id, study_area_id, name, node_type, parent_node_id,
                        nominal_voltage_kv, rated_capacity_kva, rated_current_amps,
                        phase_count, properties
                    ) VALUES (
                        :node_id, :sa_id, :name, :ntype, :pid,
                        :v_kv, :cap_kva, :amps, 3, :props
                    )
                    """
                ),
                {
                    "node_id": node_id,
                    "sa_id": sa_id,
                    "name": name,
                    "ntype": ntype,
                    "pid": pid,
                    "v_kv": v_kv,
                    "cap_kva": cap_kva,
                    "amps": amps,
                    "props": props,
                },
            )

        await session.execute(
            text(
                """
                INSERT OR IGNORE INTO building_thermal_zones (
                    id, study_area_id, building_id, zone_name, floor_number, floor_area_sqm,
                    thermal_capacitance_cin, thermal_capacitance_cenv,
                    thermal_resistance_r1, thermal_resistance_r2,
                    chiller_cooling_cop, nominal_setpoint_c
                ) VALUES (
                    'ZONE-SYD-TEST-01', :sa_id, 'BLD-SYD-TEST-01', 'Sydney Trading Floor', 3, 2400.0,
                    48000.0, 260000.0, 0.014, 0.005, 4.4, 23.5
                )
                """
            ),
            {"sa_id": CUSTOM_STUDY_AREA_ID},
        )
        await session.execute(
            text(
                """
                INSERT OR IGNORE INTO solar_pv_arrays (
                    id, study_area_id, facility_id, inverter_id, collector_area_sqm,
                    nominal_efficiency, thermal_derating_coeff, tilt_degrees, azimuth_degrees,
                    rated_peak_power_kw
                ) VALUES (
                    'PV-SYD-TEST-01', :sa_id, 'BLD-SYD-TEST-01', 'INV-SYD-01', 2702.7,
                    0.185, 0.004, 22.0, 0.0, 500.0
                )
                """
            ),
            {"sa_id": CUSTOM_STUDY_AREA_ID},
        )
        await session.commit()


async def _cleanup_custom_study_area_fixtures() -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("DELETE FROM entity_current_state WHERE entity_id IN ('SUB-SYD-TEST-01', 'FDR-SYD-TEST-01', 'PV-SYD-TEST-01', 'LOAD-SYD-TEST-01')")
        )
        await session.execute(
            text("DELETE FROM energy_asset_telemetry WHERE asset_id IN ('SUB-SYD-TEST-01', 'FDR-SYD-TEST-01', 'PV-SYD-TEST-01', 'LOAD-SYD-TEST-01')")
        )
        await session.execute(
            text("DELETE FROM energy_power_balance_history WHERE substation_id = 'SUB-SYD-TEST-01'")
        )
        await session.execute(
            text("DELETE FROM solar_pv_arrays WHERE id = 'PV-SYD-TEST-01'")
        )
        await session.execute(
            text("DELETE FROM building_thermal_zones WHERE id = 'ZONE-SYD-TEST-01'")
        )
        await session.execute(
            text("DELETE FROM energy_network_nodes WHERE study_area_id = :sa_id"),
            {"sa_id": CUSTOM_STUDY_AREA_ID},
        )
        await session.execute(
            text("DELETE FROM building_zones WHERE study_area_id = :sa_id"),
            {"sa_id": CUSTOM_STUDY_AREA_ID},
        )
        await session.execute(
            text("DELETE FROM study_areas WHERE id IN (:sa1, :sa2)"),
            {"sa1": CUSTOM_STUDY_AREA_ID, "sa2": EMPTY_STUDY_AREA_ID},
        )
        await session.commit()


def test_energy_endpoints_strictly_scope_by_study_area_id() -> None:
    """
    Verifies non-reference study areas never leak hardcoded Pune/Phoenix assets,
    topologies, telemetry ticks, thermal zones, solar arrays, or BESS defaults.
    """
    asyncio.run(_seed_custom_study_area_fixtures())
    try:
        headers = _auth_header()

        # 1. Empty study area must not leak Pune buildings, nodes, zones, or arrays
        res_empty_assets = client.get(f"/api/v1/assets/energy?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_assets.status_code == 200
        assert res_empty_assets.json() == []

        res_empty_topo = client.get(f"/api/v1/energy/topology?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_topo.status_code == 200
        topo_empty: Dict[str, Any] = res_empty_topo.json()
        assert topo_empty["studyAreaId"] == EMPTY_STUDY_AREA_ID
        assert topo_empty["totalNodes"] == 0
        assert topo_empty["substation"] is None

        res_empty_tick = client.post(
            f"/api/v1/energy/telemetry/tick?step_seconds=60&study_area_id={EMPTY_STUDY_AREA_ID}",
            headers=headers,
        )
        assert res_empty_tick.status_code == 200
        assert res_empty_tick.json() == []

        res_empty_live = client.get(f"/api/v1/energy/telemetry/live?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_live.status_code == 200
        assert res_empty_live.json() == []

        res_empty_summary = client.get(f"/api/v1/energy/summary?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_summary.status_code == 200
        assert res_empty_summary.json()["qualityStatus"] == "AWAITING_TELEMETRY"
        assert res_empty_summary.json()["gridImportKw"] == 0.0

        res_empty_margins = client.get(f"/api/v1/energy/feeders/thermal-margins?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_margins.status_code == 200
        assert res_empty_margins.json() == []

        res_empty_balance = client.get(f"/api/v1/energy/power-balance?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_balance.status_code == 404

        res_empty_zones = client.get(f"/api/v1/energy/zones?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_zones.status_code == 200
        assert res_empty_zones.json() == []

        res_empty_arrays = client.get(f"/api/v1/energy/solar/arrays?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_arrays.status_code == 200
        assert res_empty_arrays.json() == []

        res_empty_advisories = client.get(f"/api/v1/energy/advisories?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_advisories.status_code == 200
        assert res_empty_advisories.json() == []

        res_empty_bess = client.get(f"/api/v1/energy/bess/schedule?study_area_id={EMPTY_STUDY_AREA_ID}")
        assert res_empty_bess.status_code == 404

        # 2. Custom study area with registered nodes/zones/arrays returns ONLY its own scoped entities
        res_syd_assets = client.get(f"/api/v1/assets/energy?study_area_id={CUSTOM_STUDY_AREA_ID}")
        assert res_syd_assets.status_code == 200
        syd_assets = res_syd_assets.json()
        assert [a["id"] for a in syd_assets] == ["BLD-SYD-TEST-01"]

        res_syd_tick = client.post(
            f"/api/v1/energy/telemetry/tick?step_seconds=60&study_area_id={CUSTOM_STUDY_AREA_ID}",
            headers=headers,
        )
        assert res_syd_tick.status_code == 200
        ticked_ids = {item["assetId"] for item in res_syd_tick.json()}
        assert ticked_ids == {"SUB-SYD-TEST-01", "FDR-SYD-TEST-01", "PV-SYD-TEST-01", "LOAD-SYD-TEST-01"}

        res_syd_topo = client.get(f"/api/v1/energy/topology?study_area_id={CUSTOM_STUDY_AREA_ID}")
        assert res_syd_topo.status_code == 200
        syd_topo = res_syd_topo.json()
        assert syd_topo["studyAreaId"] == CUSTOM_STUDY_AREA_ID
        assert syd_topo["totalNodes"] == 4
        assert syd_topo["substation"]["nodeId"] == "SUB-SYD-TEST-01"

        res_syd_balance = client.get(f"/api/v1/energy/power-balance?study_area_id={CUSTOM_STUDY_AREA_ID}")
        assert res_syd_balance.status_code == 200
        assert res_syd_balance.json()["substationId"] == "SUB-SYD-TEST-01"

        res_syd_zones = client.get(f"/api/v1/energy/zones?study_area_id={CUSTOM_STUDY_AREA_ID}")
        assert res_syd_zones.status_code == 200
        assert [z["zoneId"] for z in res_syd_zones.json()] == ["ZONE-SYD-TEST-01"]

        res_syd_arrays = client.get(f"/api/v1/energy/solar/arrays?study_area_id={CUSTOM_STUDY_AREA_ID}")
        assert res_syd_arrays.status_code == 200
        assert [a["arrayId"] for a in res_syd_arrays.json()] == ["PV-SYD-TEST-01"]

        # 3. Reference Pune corridor preserves reference pilot entities when explicitly requested
        res_pune_zones = client.get(f"/api/v1/energy/zones?study_area_id={REFERENCE_CORRIDOR_ID}")
        assert res_pune_zones.status_code == 200
        pune_zone_ids = {z["zoneId"] for z in res_pune_zones.json()}
        assert "ZONE-PHOENIX-RETAIL-01" in pune_zone_ids
        assert "ZONE-SYD-TEST-01" not in pune_zone_ids
    finally:
        asyncio.run(_cleanup_custom_study_area_fixtures())
