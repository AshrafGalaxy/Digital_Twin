"""
test_sumo_simulation.py

Hermetic unit and integration tests for TASK-04 (Issue #8):
- Multimodal Indian mixed-traffic vehicle mix and bus stop XML assets
- TraCI Transit Signal Priority (TSP) controller bounds & safety invariants
- Person-delay evaluation (O_car=1.3, O_two_wheeler=1.1, O_bus=42.0)
- Headless native TraCI path (via mocked traci) and kinematic SCEN-TSP-01 comparison
- Scenario Studio /api/v1/scenarios endpoints and DB persistence
"""

import sys
import types
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Dict, List

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services.scenario_service import scenario_service
from simulation.kpi_calculator import ScenarioKPICalculator
from simulation.runner import SUMOCorridorRunner
from simulation.tsp_controller import TransitSignalPriorityController, check_and_apply_tsp

SIM_DIR = Path(__file__).resolve().parent.parent / "simulation"
client = TestClient(app)


class _FakeInductionLoop:
    def __init__(self, detections: Dict[str, List[str]]):
        self.detections = detections
        self.subscribed: List[str] = []

    def subscribe(self, detector_id: str) -> None:
        self.subscribed.append(detector_id)

    def getLastStepVehicleIDs(self, detector_id: str) -> List[str]:
        return list(self.detections.get(detector_id, []))


class _FakeVehicle:
    def __init__(self, classes: Dict[str, str], speeds: Dict[str, float]):
        self.classes = classes
        self.speeds = speeds

    def getVehicleClass(self, vid: str) -> str:
        return self.classes.get(vid, "passenger")

    def getTypeID(self, vid: str) -> str:
        return self.classes.get(vid, "passenger")

    def getSpeed(self, vid: str) -> float:
        return self.speeds.get(vid, 10.0)


class _FakeTrafficLight:
    def __init__(
        self,
        phase: int = 0,
        next_switch: float = 20.0,
        nominal_duration: float = 35.0,
        state: str = "GGgrrrGGgrrr",
    ):
        self.phase = phase
        self.next_switch = next_switch
        self.nominal_duration = nominal_duration
        self.state = state
        self.duration_updates: List[float] = []
        self.programs: List[str] = []

    def getPhase(self, _jid: str) -> int:
        return self.phase

    def getNextSwitch(self, _jid: str) -> float:
        return self.next_switch

    def getPhaseDuration(self, _jid: str) -> float:
        return self.nominal_duration

    def getRedYellowGreenState(self, _jid: str) -> str:
        return self.state

    def setPhaseDuration(self, _jid: str, duration: float) -> None:
        self.duration_updates.append(float(duration))
        self.nominal_duration = float(duration)

    def setProgram(self, _jid: str, program_id: str) -> None:
        self.programs.append(str(program_id))


class _FakeSimulation:
    def __init__(self, sim_time: float = 10.0):
        self.sim_time = sim_time
        self.steps = 0

    def getTime(self) -> float:
        return self.sim_time

    def getDepartedIDList(self):
        if self.steps == 1:
            return ["bus_01", "car_01", "bike_01"]
        return []

    def getArrivedIDList(self):
        if self.steps == 40:
            return ["bus_01", "car_01", "bike_01"]
        return []

    def getArrivedNumber(self) -> int:
        return 3


class _FakeEdge:
    def getLastStepHaltingNumber(self, _edge: str) -> int:
        return 4

    def getWaitingTime(self, _edge: str) -> float:
        return 14.0


class _FakeTraciConn:
    def __init__(
        self,
        detections: Dict[str, List[str]],
        classes: Dict[str, str],
        speeds: Dict[str, float],
        tl: _FakeTrafficLight,
        sim_time: float = 10.0,
    ):
        self.inductionloop = _FakeInductionLoop(detections)
        self.vehicle = _FakeVehicle(classes, speeds)
        self.trafficlight = tl
        self.simulation = _FakeSimulation(sim_time=sim_time)
        self.edge = _FakeEdge()
        self.closed = False

    def start(self, _cmd):
        return None

    def simulationStep(self):
        self.simulation.steps += 1
        self.simulation.sim_time += 1.0

    def close(self):
        self.closed = True


def test_transit_sumo_xml_assets_and_calibrated_fleet_mix():
    """Verify sumocfg, bus stops, 150m detectors, calibrated Indian fleet mix, and dwell times."""
    sumocfg_root = ET.parse(SIM_DIR / "viman_nagar.sumocfg").getroot()
    add_files = sumocfg_root.find("./input/additional-files")
    assert add_files is not None
    assert "viman_nagar_transit.add.xml" in add_files.attrib["value"]

    add_root = ET.parse(SIM_DIR / "net" / "viman_nagar_transit.add.xml").getroot()
    bus_stop_ids = {el.attrib["id"] for el in add_root.findall("busStop")}
    assert {"bus_stop_vn_eb", "bus_stop_sn_eb", "bus_stop_phx_wb"}.issubset(bus_stop_ids)

    detectors = {el.attrib["id"]: float(el.attrib["pos"]) for el in add_root.findall("inductionLoop")}
    assert {"det_tsp_vn_eb", "det_tsp_sn_eb", "det_tsp_vn_wb"}.issubset(detectors.keys())
    # Edge EB-01=480m -> 330m is 150m upstream; EB-02/WB-02=1180m -> 1030m is 150m upstream
    assert detectors["det_tsp_vn_eb"] == pytest.approx(330.0, abs=1.0)
    assert detectors["det_tsp_sn_eb"] == pytest.approx(1030.0, abs=1.0)
    assert detectors["det_tsp_vn_wb"] == pytest.approx(1030.0, abs=1.0)

    rou_root = ET.parse(SIM_DIR / "routes" / "viman_nagar_transit.rou.xml").getroot()
    dist = rou_root.find("./vTypeDistribution[@id='calibrated_mixed_fleet']")
    assert dist is not None
    probs = {vt.attrib["vClass"]: float(vt.attrib["probability"]) for vt in dist.findall("vType")}
    assert probs["motorcycle"] == pytest.approx(0.45)
    assert probs["bus"] == pytest.approx(0.10)
    total_prob = sum(float(vt.attrib["probability"]) for vt in dist.findall("vType"))
    assert total_prob == pytest.approx(1.0)

    stops = rou_root.findall(".//stop")
    assert len(stops) >= 3
    for stop in stops:
        dwell = float(stop.attrib["duration"])
        assert 15.0 <= dwell <= 25.0


def test_tsp_controller_green_extension_and_safety_bounds():
    """Verify TSP extends green up to +15s, protects yellow intervals, and obeys g_min=15s."""
    # 1. Green extension when bus ETA (150m / 10m/s = 15s) > remaining green (5s)
    tl_extend = _FakeTrafficLight(phase=0, next_switch=15.0, nominal_duration=35.0, state="GGgrrrGGgrrr")
    conn_extend = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["pmpml_01"]},
        classes={"pmpml_01": "bus"},
        speeds={"pmpml_01": 10.0},
        tl=tl_extend,
        sim_time=10.0,
    )
    res_ext = check_and_apply_tsp(conn_extend, "VN-01", "det_tsp_vn_eb")
    assert res_ext["action"] == "GREEN_EXTENSION"
    assert 0.0 < res_ext["appliedDeltaSec"] <= 15.0
    assert len(tl_extend.duration_updates) == 1

    # 2. Sufficient green remaining -> no intervention needed
    tl_ok = _FakeTrafficLight(phase=0, next_switch=35.0, nominal_duration=35.0, state="GGgrrrGGgrrr")
    conn_ok = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["pmpml_02"]},
        classes={"pmpml_02": "bus"},
        speeds={"pmpml_02": 12.0},
        tl=tl_ok,
        sim_time=5.0,
    )
    res_ok = check_and_apply_tsp(conn_ok, "VN-01", "det_tsp_vn_eb")
    assert res_ok["action"] == "NO_OP"
    assert res_ok["reason"] == "SUFFICIENT_GREEN_REMAINING"

    # 3. Yellow clearance protected -> never truncated
    tl_yellow = _FakeTrafficLight(phase=1, next_switch=13.0, nominal_duration=3.0, state="yygrrryygrrr")
    conn_yellow = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["pmpml_03"]},
        classes={"pmpml_03": "bus"},
        speeds={"pmpml_03": 10.0},
        tl=tl_yellow,
        sim_time=11.0,
    )
    res_yellow = check_and_apply_tsp(conn_yellow, "VN-01", "det_tsp_vn_eb")
    assert res_yellow["action"] == "NO_OP"
    assert res_yellow["reason"] == "INTERGREEN_CLEARANCE_PROTECTED"

    # 4. Conflicting green < g_min (remaining 27s of 35s => elapsed 8s < 15s) -> protected
    tl_min_guard = _FakeTrafficLight(phase=2, next_switch=37.0, nominal_duration=35.0, state="rrrGGgrrrGGg")
    conn_min_guard = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["pmpml_04"]},
        classes={"pmpml_04": "bus"},
        speeds={"pmpml_04": 10.0},
        tl=tl_min_guard,
        sim_time=10.0,
    )
    res_guard = check_and_apply_tsp(conn_min_guard, "VN-01", "det_tsp_vn_eb")
    assert res_guard["action"] == "NO_OP"
    assert res_guard["reason"] == "MIN_GREEN_PROTECTED"

    # 5. Conflicting green >= g_min (remaining 15s of 35s => elapsed 20s >= 15s) -> safe early red truncation
    tl_trunc = _FakeTrafficLight(phase=2, next_switch=35.0, nominal_duration=35.0, state="rrrGGgrrrGGg")
    conn_trunc = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["pmpml_05"]},
        classes={"pmpml_05": "bus"},
        speeds={"pmpml_05": 10.0},
        tl=tl_trunc,
        sim_time=20.0,
    )
    res_trunc = check_and_apply_tsp(conn_trunc, "VN-01", "det_tsp_vn_eb")
    assert res_trunc["action"] == "EARLY_RED_TRUNCATION"
    assert tl_trunc.duration_updates == [0.0]


def test_person_delay_equation_and_tsp_kpi_improvement():
    """Verify exact occupancy-weighted person delay and bus delay reduction under SCEN-TSP-01."""
    delays = {
        "car": [30.0],
        "motorcycle": [20.0],
        "bus": [40.0],
    }
    expected_hours = round((30.0 * 1.3 + 20.0 * 1.1 + 40.0 * 42.0) / 3600.0, 2)
    assert ScenarioKPICalculator.calculate_person_delay_hours(delays) == expected_hours

    runner = SUMOCorridorRunner()
    runner.has_native_sumo = False
    base = runner.run_scenario("SCEN-BASE-01", seed=42, include_transit_metrics=True)
    tsp = runner.run_scenario(
        "SCEN-TSP-01",
        seed=42,
        parameters={"green_extension_sec": 15.0},
        include_transit_metrics=True,
    )

    assert base["source_mode"] == "SIMULATION"
    assert tsp["source_mode"] == "SIMULATION"
    assert tsp["kpis"]["bus_average_delay_sec"] < base["kpis"]["bus_average_delay_sec"]
    assert tsp["kpis"]["total_person_delay_hours"] < base["kpis"]["total_person_delay_hours"]
    assert tsp["kpis"]["transit_punctuality_score"] > base["kpis"]["transit_punctuality_score"]

    deltas = ScenarioKPICalculator.calculate_deltas(base["kpis"], tsp["kpis"])
    assert deltas["bus_delay_delta_pct"] < 0.0
    assert deltas["person_delay_delta_pct"] < 0.0
    assert deltas["overall_verdict"] == "POSITIVE_MOBILITY_IMPACT"


def test_headless_native_traci_tsp_execution_with_mock(monkeypatch):
    """Verify headless native TraCI runner executes SCEN-TSP-01 without TraCI errors."""
    tl = _FakeTrafficLight(phase=0, next_switch=18.0, nominal_duration=35.0, state="GGgrrrGGgrrr")
    fake_traci = _FakeTraciConn(
        detections={"det_tsp_vn_eb": ["bus_01"]},
        classes={"bus_01": "bus", "car_01": "passenger", "bike_01": "motorcycle"},
        speeds={"bus_01": 9.0},
        tl=tl,
        sim_time=0.0,
    )
    fake_module = types.ModuleType("traci")
    fake_module.start = fake_traci.start
    fake_module.simulationStep = fake_traci.simulationStep
    fake_module.close = fake_traci.close
    fake_module.inductionloop = fake_traci.inductionloop
    fake_module.vehicle = fake_traci.vehicle
    fake_module.trafficlight = fake_traci.trafficlight
    fake_module.simulation = fake_traci.simulation
    fake_module.edge = fake_traci.edge
    monkeypatch.setitem(sys.modules, "traci", fake_module)

    runner = SUMOCorridorRunner()
    runner.has_native_sumo = True
    result = runner.run_scenario(
        "SCEN-TSP-01",
        seed=42,
        duration_sec=45,
        parameters={"green_extension_sec": 15.0},
    )

    assert result["engine_used"] == "SUMO_TRACI"
    assert result["source_mode"] == "SIMULATION"
    assert fake_traci.closed is True
    assert len(fake_traci.inductionloop.subscribed) == 3
    assert result["raw_stats"]["tsp_interventions"] >= 1
    assert "total_person_delay_hours" in result["kpis"]


def test_api_scenario_tsp_execution_and_state_isolation():
    """Verify /api/v1/scenarios endpoints list, execute, and persist SCEN-TSP-01 safely."""
    tmpl_resp = client.get("/api/v1/scenarios/templates")
    assert tmpl_resp.status_code == 200
    tmpl_ids = {t["id"] for t in tmpl_resp.json()}
    assert "SCEN-TSP-01" in tmpl_ids

    run_resp = client.post(
        "/api/v1/scenarios/run",
        json={
            "templateId": "SCEN-TSP-01",
            "maxGreenExtensionSec": 15.0,
            "demandMultiplier": 1.0,
            "randomSeed": 42,
        },
    )
    assert run_resp.status_code == 200
    data = run_resp.json()
    assert data["sourceMode"] == "SIMULATION"
    assert data["templateId"] == "SCEN-TSP-01"
    assert data["deltas"]["bus_delay_delta_pct"] < 0
    assert data["deltas"]["person_delay_delta_pct"] < 0

    adv_resp = client.post(
        f"/api/v1/scenarios/runs/{data['runId']}/propose-advisory",
        json={"reviewer": "Corridor Transit Planner", "notes": "Approve TSP schedule trial."},
    )
    assert adv_resp.status_code == 200
    adv = adv_resp.json()
    assert adv["humanApprovalRequired"] is True
    assert adv["evidence"]["sourceMode"] == "SIMULATION"
    assert scenario_service.get_run(data["runId"]) is not None
