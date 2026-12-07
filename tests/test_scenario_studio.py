"""
test_scenario_studio.py

Hermetic unit and integration tests for Scenario Studio:
- Template registry validation
- Microscopic simulation execution for SCEN-INT-01 and SCEN-INT-02
- Comparative KPI extraction & state separation invariant
- Human-governed advisory proposal workflow from simulation runs
"""

import pytest
from fastapi.testclient import TestClient
from backend.main import app
from backend.services.scenario_service import scenario_service
from backend.services.rule_engine import rule_engine

client = TestClient(app)


def test_list_scenario_templates():
    """Verify all approved scenario templates are present."""
    response = client.get("/api/v1/scenarios/templates")
    assert response.status_code == 200
    templates = response.json()
    assert len(templates) >= 3
    template_ids = {t["id"] for t in templates}
    assert "SCEN-BASE-01" in template_ids
    assert "SCEN-INT-01" in template_ids
    assert "SCEN-INT-02" in template_ids


def test_execute_scen_int_01_green_extension():
    """Verify execution of dynamic green split re-allocation scenario."""
    payload = {
        "templateId": "SCEN-INT-01",
        "greenExtensionSec": 20.0,
        "demandMultiplier": 1.1,
        "randomSeed": 101
    }
    response = client.post("/api/v1/scenarios/run", json=payload)
    assert response.status_code == 200
    data = response.json()

    assert data["sourceMode"] == "SIMULATION"
    assert "SIMULATION OUTPUT" in data["governanceNotice"]
    assert data["randomSeed"] == 101
    assert data["parameters"]["greenExtensionSec"] == 20.0

    # Baseline vs Intervention checks
    assert data["baseline"]["templateId"] == "SCEN-BASE-01"
    assert data["intervention"]["templateId"] == "SCEN-INT-01"

    kpis_base = data["baseline"]["kpis"]
    kpis_int = data["intervention"]["kpis"]
    assert kpis_int["average_delay_sec"] < kpis_base["average_delay_sec"]
    assert data["deltas"]["delay_saved_sec"] > 0
    assert "POSITIVE" in data["deltas"]["overall_verdict"] or "RECOMMENDED" in data["deltas"]["overall_verdict"]


def test_execute_scen_int_02_arterial_coordination():
    """Verify execution of arterial progression offset scenario."""
    payload = {
        "templateId": "SCEN-INT-02",
        "coordinationOffsetSec": 35.0,
        "demandMultiplier": 1.0,
        "randomSeed": 42
    }
    response = client.post("/api/v1/scenarios/run", json=payload)
    assert response.status_code == 200
    data = response.json()

    assert data["sourceMode"] == "SIMULATION"
    assert data["templateId"] == "SCEN-INT-02"
    assert data["parameters"]["coordinationOffsetSec"] == 35.0

    deltas = data["deltas"]
    assert deltas["travel_time_saved_sec"] > 0
    assert deltas["delay_saved_sec"] > 0


def test_propose_advisory_from_run():
    """Verify transforming simulation run into a non-actuating human advisory."""
    # 1. Run simulation
    run_res = client.post("/api/v1/scenarios/run", json={
        "templateId": "SCEN-INT-01",
        "greenExtensionSec": 15.0,
        "demandMultiplier": 1.0,
        "randomSeed": 42
    })
    assert run_res.status_code == 200
    run_id = run_res.json()["runId"]

    # 2. Propose advisory
    prop_res = client.post(
        f"/api/v1/scenarios/runs/{run_id}/propose-advisory",
        json={
            "reviewer": "Traffic Operations Chief",
            "notes": "Validated against 18:30 queue spillback telemetry."
        }
    )
    assert prop_res.status_code == 200
    advisory = prop_res.json()

    assert advisory["recommendationId"].startswith("REC-SCEN-")
    assert advisory["domain"] == "TRAFFIC"
    assert advisory["humanApprovalRequired"] is True
    assert advisory["evidence"]["sourceMode"] == "SIMULATION"
    assert "Physical traffic signals are NOT actuated" in advisory["governanceNotice"]
    assert len(advisory["auditTrail"]) >= 1
    assert advisory["auditTrail"][0]["reviewer"] == "Traffic Operations Chief"

    # 3. Verify it appears in active recommendations endpoint
    rec_list_res = client.get("/api/v1/recommendations")
    assert rec_list_res.status_code == 200
    all_recs = rec_list_res.json()
    matching = [r for r in all_recs if r["recommendationId"] == advisory["recommendationId"]]
    assert len(matching) == 1
    assert matching[0]["title"] == advisory["title"]


def test_propose_advisory_nonexistent_run():
    """Verify 404 returned for unknown run ID."""
    res = client.post(
        "/api/v1/scenarios/runs/urn:ngsi-ld:ScenarioRun:NONEXISTENT/propose-advisory",
        json={"reviewer": "Nobody"}
    )
    assert res.status_code == 404


def test_canonical_scenario_run_coordination_and_persistence():
    """Verify POST /api/v1/scenario-runs passes coordination offset and persists to DB."""
    payload = {
        "scenarioTemplateId": "SCEN-INT-02",
        "coordinationOffsetSec": 45.0,
        "demandMultiplier": 1.15,
        "randomSeed": 888
    }
    response = client.post("/api/v1/scenario-runs", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["sourceMode"] == "SIMULATION"
    assert data["scenarioTemplateId"] == "SCEN-INT-02"
    assert data["parameters"]["coordinationOffsetSec"] == 45.0
    run_id = data["runId"]

    # Verify retrieval from canonical GET endpoint
    get_res = client.get(f"/api/v1/scenario-runs/{run_id}")
    assert get_res.status_code == 200
    retrieved = get_res.json()
    assert retrieved["runId"] == run_id
    assert retrieved["scenarioTemplateId"] == "SCEN-INT-02"

    # Verify DB persistence by clearing in-memory cache and fetching directly
    scenario_service._RUNS_CACHE.clear()
    db_run = scenario_service.get_run(run_id)
    assert db_run is not None
    assert db_run["runId"] == run_id
    assert db_run["templateId"] == "SCEN-INT-02"
    assert db_run["parameters"]["coordinationOffsetSec"] == 45.0
    assert "baseline" in db_run
    assert "intervention" in db_run
    assert "deltas" in db_run


def test_runner_native_sumo_cmd_and_dynamic_signal_control() -> None:
    """Verify BUG-83: native SUMO cmd applies --scale, mutates signal splits/offsets dynamically, and samples active edges."""
    from types import SimpleNamespace
    from pathlib import Path
    from simulation.runner import SUMOCorridorRunner

    runner = SUMOCorridorRunner()
    cmd = runner._build_native_sumo_cmd("SCEN-INT-01", seed=99, params={"demand_multiplier": 1.35})
    assert "--scale" in cmd
    scale_idx = cmd.index("--scale")
    assert cmd[scale_idx + 1] == "1.350"

    # Verify TraCI dynamic phase mutation & multi-edge sampling on mocked traci
    applied_logics = []
    phase_durations = []

    class _MockTrafficLight:
        @staticmethod
        def getAllProgramLogics(tl_id: str):
            return [SimpleNamespace(phases=[SimpleNamespace(duration=35.0), SimpleNamespace(duration=5.0), SimpleNamespace(duration=35.0)])]

        @staticmethod
        def setProgramLogic(tl_id: str, logic):
            applied_logics.append((tl_id, [p.duration for p in logic.phases]))

        @staticmethod
        def setPhaseDuration(tl_id: str, dur: float):
            phase_durations.append((tl_id, dur))

    class _MockEdge:
        @staticmethod
        def getIDList():
            return [":internal_0", "EDGE-A", "EDGE-B"]

        @staticmethod
        def getLastStepHaltingNumber(eid: str):
            return 4 if eid == "EDGE-A" else 2

        @staticmethod
        def getWaitingTime(eid: str):
            return 30.0 if eid == "EDGE-A" else 10.0

    mock_traci = SimpleNamespace(trafficlight=_MockTrafficLight(), edge=_MockEdge())
    runner._apply_native_signal_parameters(mock_traci, "SCEN-INT-01", {"green_extension_sec": 20.0})
    assert len(applied_logics) == 1
    assert applied_logics[0][0] == "VN-01"
    assert applied_logics[0][1][0] == 55.0

    runner._apply_native_signal_parameters(mock_traci, "SCEN-INT-02", {"coordination_offset_sec": 25.0})
    assert len(phase_durations) == 1
    assert phase_durations[0][0] == "SN-01"

    avg_q, avg_w = runner._sample_native_edges(mock_traci, {})
    assert avg_q == pytest.approx(22.5)
    assert avg_w == pytest.approx(20.0)

    # ScenarioService uses SQLAlchemy without raw sqlite3
    svc_src = (Path(__file__).resolve().parent.parent / "backend" / "services" / "scenario_service.py").read_text(encoding="utf-8")
    assert "import sqlite3" not in svc_src
    assert "sqlite3.connect" not in svc_src


def test_scen_tsp_01_max_green_extension_and_baseline_advisory_guard() -> None:
    """Verify BUG-83: SCEN-TSP-01 honors maxGreenExtensionSec, exposes engineUsed, and SCEN-BASE-01 cannot propose advisories."""
    tsp_res = client.post(
        "/api/v1/scenarios/run",
        json={
            "templateId": "SCEN-TSP-01",
            "maxGreenExtensionSec": 10.0,
            "demandMultiplier": 1.0,
            "randomSeed": 42,
        },
    )
    assert tsp_res.status_code == 200
    tsp_body = tsp_res.json()
    assert tsp_body["parameters"]["maxGreenExtensionSec"] == 10.0
    assert tsp_body["engineUsed"] in ("SUMO_TRACI", "CALIBRATED_KINEMATIC_FALLBACK")

    base_res = client.post(
        "/api/v1/scenarios/run",
        json={
            "templateId": "SCEN-BASE-01",
            "demandMultiplier": 1.0,
            "randomSeed": 42,
        },
    )
    assert base_res.status_code == 200
    base_run_id = base_res.json()["runId"]
    prop_base = client.post(
        f"/api/v1/scenarios/runs/{base_run_id}/propose-advisory",
        json={"reviewer": "Tester", "notes": "Should reject baseline"},
    )
    assert prop_base.status_code == 400


def test_scenario_scoping_by_study_area_id() -> None:
    """Verify BUG-83: templates and runs scope cleanly by study_area_id without Pune hardcoding leakage."""
    tmpl_res = client.get("/api/v1/scenarios/templates?study_area_id=SA-BERLIN-ALEX")
    assert tmpl_res.status_code == 200
    templates = tmpl_res.json()
    assert all("Viman Nagar" not in t["name"] for t in templates)
    assert any("SA-BERLIN-ALEX" in t["name"] for t in templates)

    run_res = client.post(
        "/api/v1/scenarios/run",
        json={
            "templateId": "SCEN-INT-01",
            "studyAreaId": "SA-BERLIN-ALEX",
            "greenExtensionSec": 12.0,
            "demandMultiplier": 1.0,
            "randomSeed": 77,
        },
    )
    assert run_res.status_code == 200
    run_body = run_res.json()
    assert run_body["studyAreaId"] == "SA-BERLIN-ALEX"

    scoped_list = client.get("/api/v1/scenarios/runs?study_area_id=SA-BERLIN-ALEX")
    assert scoped_list.status_code == 200
    assert all(r["studyAreaId"] == "SA-BERLIN-ALEX" for r in scoped_list.json())
    assert any(r["runId"] == run_body["runId"] for r in scoped_list.json())

