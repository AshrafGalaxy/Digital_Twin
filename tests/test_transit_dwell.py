"""
test_transit_dwell.py

Hermetic test suite for TASK-06 (Issue #10):
Multimodal Transit Stop Crowd Flow & Dynamic Dwell Time Forecaster.
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from fastapi.testclient import TestClient

from backend.core.config import settings
from backend.main import app
from backend.services.transit_dwell_service import (
    evaluate_crowd_surge,
    predict_dwell_time,
    transit_dwell_service,
)
from ml.pipelines.transit_dwell_pipeline import (
    BETA_BOARDING_SEC_PER_PAX,
    GAMMA_ALIGHTING_SEC_PER_PAX,
    T_DOOR_SEC,
)
from simulation.tsp_controller import TransitSignalPriorityController, check_and_apply_tsp


def _make_mock_traci(
    bus_id: str = "bus_158_0",
    bus_speed_ms: float = 10.0,
    sim_time: float = 100.0,
    current_phase: int = 0,
    next_switch: float = 105.0,
    phase_duration: float = 30.0,
    state: str = "GGrr",
    is_stopped: bool = False,
):
    set_duration_calls = []

    class _InductionLoop:
        @staticmethod
        def subscribe(_det_id: str):
            return None

        @staticmethod
        def getLastStepVehicleIDs(_det_id: str):
            return [bus_id] if bus_id else []

    class _Vehicle:
        @staticmethod
        def getVehicleClass(_vid: str):
            return "bus"

        @staticmethod
        def getTypeID(_vid: str):
            return "city_bus"

        @staticmethod
        def getSpeed(_vid: str):
            return bus_speed_ms

        @staticmethod
        def isStopped(_vid: str):
            return is_stopped

    class _Simulation:
        @staticmethod
        def getTime():
            return sim_time

    class _TrafficLight:
        @staticmethod
        def getPhase(_jid: str):
            return current_phase

        @staticmethod
        def getNextSwitch(_jid: str):
            return next_switch

        @staticmethod
        def getPhaseDuration(_jid: str):
            return phase_duration

        @staticmethod
        def getRedYellowGreenState(_jid: str):
            return state

        @staticmethod
        def setPhaseDuration(jid: str, dur: float):
            set_duration_calls.append((jid, float(dur)))

    return (
        SimpleNamespace(
            inductionloop=_InductionLoop(),
            vehicle=_Vehicle(),
            simulation=_Simulation(),
            trafficlight=_TrafficLight(),
        ),
        set_duration_calls,
    )


def test_transit_schema_tables_and_seed_records_exist():
    """Verify transit tables and initial reference stops are hermetically seeded."""
    db_path = settings.resolved_sqlite_path
    assert db_path.exists()
    with sqlite3.connect(str(db_path)) as conn:
        cur = conn.cursor()
        tables = {
            row[0]
            for row in cur.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        }
        assert {"transit_stops", "transit_stop_observations", "transit_dwell_forecasts"}.issubset(tables)
        stops = {row[0] for row in cur.execute("SELECT id FROM transit_stops").fetchall()}
        assert {"STOP-VN-01", "STOP-SN-01", "STOP-PHX-02"}.issubset(stops)
        model_row = cur.execute(
            "SELECT id, domain FROM model_versions WHERE id = 'transit-dwell-xgb-v1'"
        ).fetchone()
        assert model_row is not None
        assert model_row[1] == "TRAFFIC"


def test_linear_dwell_scaling_with_passenger_load():
    """
    Verify expected dwell time accounts for door clearance (t_door=3.5s) and scales
    monotonically/linearly with boarding and alighting passenger load (beta=1.8, gamma=1.2).
    """
    loads = [0, 10, 20, 40, 80]
    predictions = [
        predict_dwell_time(
            stop_id="STOP-VN-01",
            route_id="BUS-158",
            current_crowd=crowd,
            hour=9,
            alighting_count=5,
        )
        for crowd in loads
    ]

    for pred in predictions:
        assert pred.tDoorSec == T_DOOR_SEC
        assert pred.betaBoardingSecPerPax == BETA_BOARDING_SEC_PER_PAX
        assert pred.gammaAlightingSecPerPax == GAMMA_ALIGHTING_SEC_PER_PAX
        assert pred.expectedDwellSec >= T_DOOR_SEC + GAMMA_ALIGHTING_SEC_PER_PAX * 5.0
        assert pred.provenance["sourceMode"] == "PREDICTED"
        lo, hi = pred.confidenceInterval90
        assert lo <= pred.expectedDwellSec <= hi

    # Strictly increasing across passenger load tiers
    expected_values = [p.expectedDwellSec for p in predictions]
    assert all(expected_values[i] < expected_values[i + 1] for i in range(len(expected_values) - 1))

    # Incremental dwell per waiting passenger matches beta * boarding_fraction (~1.8 * 0.65 = 1.17 s/pax)
    slope = (expected_values[3] - expected_values[1]) / float(loads[3] - loads[1])
    assert 1.0 <= slope <= 1.8


def test_crowd_surge_threshold_boundary_condition():
    """
    Verify D_stop = N_waiting / A_platform boundary at strictly > 2.5 pax/m^2:
      - 112 / 45.0 = 2.49 -> no surge alert
      - 125 / 50.0 = 2.50 (exact threshold) -> no surge alert
      - 113 / 45.0 = 2.51 -> CROWD_SURGE_ALERT triggered
    """
    below = evaluate_crowd_surge(waiting_passengers=112, platform_area_m2=45.0)
    assert below["crowdDensityPaxM2"] == 2.49
    assert below["surgeAlertActive"] is False
    assert below["alertCode"] is None
    assert below["surgeRisk"] == "HIGH"

    exact_boundary = evaluate_crowd_surge(waiting_passengers=125, platform_area_m2=50.0)
    assert exact_boundary["crowdDensityPaxM2"] == 2.5
    assert exact_boundary["surgeAlertActive"] is False
    assert exact_boundary["alertCode"] is None
    assert exact_boundary["surgeRisk"] == "HIGH"

    exceeded = evaluate_crowd_surge(waiting_passengers=113, platform_area_m2=45.0)
    assert exceeded["crowdDensityPaxM2"] == 2.51
    assert exceeded["surgeAlertActive"] is True
    assert exceeded["alertCode"] == "CROWD_SURGE_ALERT"
    assert exceeded["surgeRisk"] == "CRITICAL"


def test_ml_artifact_conformal_and_treeshap_quality():
    """Verify trained transit dwell XGBoost artifact outperforms persistence baseline with conformal & SHAP."""
    assert transit_dwell_service.artifact is not None
    meta = transit_dwell_service.get_model_metadata()
    assert meta["modelId"] == "transit-dwell-xgb-v1"
    assert meta["status"] == "APPROVED_FOR_DEMO"
    assert isinstance(meta["testMae"], float)
    assert meta["improvementVsPersistencePct"] > 50.0

    pred = predict_dwell_time("STOP-PHX-02", "BUS-165", current_crowd=45, hour=18)
    assert pred.conformalIntervals.get("available") is True
    cov90 = pred.conformalIntervals["interval90"]["empiricalTestCoverage"]
    assert cov90 is not None and cov90 >= 0.85
    assert pred.explanation.get("available") is True
    assert len(pred.shapAttributions) >= 1


def test_tsp_withholds_green_extension_until_t_ready_minus_8s():
    """
    Verify TSP dwell synchronization hook computes T_ready = T_arrival + t_dwell
    and withholds green extension when sim_time < T_ready - 8s, releasing TSP once within 8s.
    """
    def fixed_dwell_predictor(**_kwargs):
        return SimpleNamespace(expectedDwellSec=30.0)

    # Arrival at t=100.0, t_dwell=30.0 => T_ready = 130.0 => withhold until 122.0
    conn_hold, calls_hold = _make_mock_traci(sim_time=115.0, next_switch=120.0, is_stopped=True)
    res_hold = check_and_apply_tsp(
        traci_conn=conn_hold,
        junction_id="VN-01",
        detector_id="det_tsp_vn_eb",
        dwell_predictor=fixed_dwell_predictor,
        dwell_context={"stop_id": "STOP-VN-01", "arrival_time_sec": 100.0, "current_crowd": 40},
    )
    assert res_hold["action"] == "NO_OP"
    assert res_hold["reason"] == "DWELL_SYNC_HOLD_ACTIVE"
    assert res_hold["tReadySec"] == 130.0
    assert res_hold["withholdUntilSec"] == 122.0
    assert calls_hold == []

    # At sim_time = 123.0 >= T_ready - 8.0 (122.0), remaining phase is 5s vs eta=15s -> grants GREEN_EXTENSION
    conn_release, calls_release = _make_mock_traci(sim_time=123.0, next_switch=128.0, is_stopped=False)
    ctrl = TransitSignalPriorityController(dwell_predictor=fixed_dwell_predictor)
    res_release = ctrl.check_and_apply_tsp(
        traci_conn=conn_release,
        junction_id="VN-01",
        detector_id="det_tsp_vn_eb",
        dwell_context={"stop_id": "STOP-VN-01", "arrival_time_sec": 100.0, "current_crowd": 40},
    )
    assert res_release["action"] == "GREEN_EXTENSION"
    assert res_release["appliedDeltaSec"] > 0.0
    assert len(calls_release) == 1


def test_transit_api_endpoints_and_state_separation():
    """Verify /api/v1/transit/stops, /dwell-forecast, and observation vs forecast separation."""
    client = TestClient(app)

    stops_resp = client.get("/api/v1/transit/stops")
    assert stops_resp.status_code == 200
    stops_data = stops_resp.json()
    assert stops_data["count"] >= 3
    assert stops_data["surgeThresholdPaxM2"] == 2.5
    stop_ids = {s["stopId"] for s in stops_data["stops"]}
    assert {"STOP-VN-01", "STOP-SN-01", "STOP-PHX-02"}.issubset(stop_ids)

    dwell_resp = client.get(
        "/api/v1/transit/stops/STOP-VN-01/dwell-forecast",
        params={"route_id": "BUS-158", "current_crowd": 120, "hour": 9, "arrival_eta_sec": 12.0, "persist": True},
    )
    assert dwell_resp.status_code == 200
    dwell_data = dwell_resp.json()
    assert dwell_data["stopId"] == "STOP-VN-01"
    assert dwell_data["surgeAlertActive"] is True
    assert dwell_data["alertCode"] == "CROWD_SURGE_ALERT"
    assert dwell_data["tspHoldLeadSec"] == 8.0
    assert dwell_data["tspWithholdExtension"] is True
    assert dwell_data["provenance"]["sourceMode"] == "PREDICTED"
    assert dwell_data["expectedDwellSec"] == dwell_data["predictedDwellTimeSec"]["expected"]

    # State separation: writing observation updates transit_stop_observations without mutating forecasts
    db_path = settings.resolved_sqlite_path
    with sqlite3.connect(str(db_path)) as conn:
        fc_before = conn.execute("SELECT COUNT(*) FROM transit_dwell_forecasts").fetchone()[0]
        obs_before = conn.execute("SELECT COUNT(*) FROM transit_stop_observations").fetchone()[0]

    obs_resp = client.post(
        "/api/v1/transit/stops/STOP-VN-01/observations",
        json={
            "waitingPassengers": 22,
            "alightingEstimate": 7,
            "platformAreaM2": 45.0,
            "sourceMode": "LIVE",
            "sensorType": "TOF_OPTICAL_GRID",
            "qualityScore": 0.99,
        },
    )
    assert obs_resp.status_code == 200
    assert obs_resp.json()["provenance"]["sourceMode"] == "LIVE"
    assert obs_resp.json()["surgeAlertActive"] is False

    with sqlite3.connect(str(db_path)) as conn:
        fc_after = conn.execute("SELECT COUNT(*) FROM transit_dwell_forecasts").fetchone()[0]
        obs_after = conn.execute("SELECT COUNT(*) FROM transit_stop_observations").fetchone()[0]
    assert obs_after == obs_before + 1
    assert fc_after == fc_before


def test_unknown_transit_stop_observation_returns_404():
    """Verify unknown transit stop_id returns 404 without inventing phantom transit_stops rows."""
    client = TestClient(app)
    db_path = settings.resolved_sqlite_path
    with sqlite3.connect(str(db_path)) as conn:
        stops_before = conn.execute("SELECT COUNT(*) FROM transit_stops").fetchone()[0]

    resp = client.post(
        "/api/v1/transit/stops/STOP-UNKNOWN-999/observations",
        json={
            "waitingPassengers": 15,
            "alightingEstimate": 3,
            "sourceMode": "LIVE",
        },
    )
    assert resp.status_code == 404

    with sqlite3.connect(str(db_path)) as conn:
        stops_after = conn.execute("SELECT COUNT(*) FROM transit_stops").fetchone()[0]
    assert stops_after == stops_before
