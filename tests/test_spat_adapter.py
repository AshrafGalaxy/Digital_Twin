"""
test_spat_adapter.py

Hermetic unit and integration test suite for the Real-Time Signal Phase and Timing
(SPaT) Controller Ingestion Adapter (TASK-08), verifying:
- Inbound NTCIP 1202 / SAE J2735 packet validation and cycle bounding
- Sub-second freshness SLA evaluation (VALID <= 3s, STALE 3-10s, DISCONNECTED > 10s)
- Virtual controller phase cycle progression and countdown calculation
- Database persistence in signal_phase_history and entity_current_state
- REST endpoints (/api/v1/traffic/signals/{id}/spat, /signals/spat/ingest, /signals/{id}/spat/history)
- Test isolation and order invariance
"""

from datetime import datetime, timedelta, timezone
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import text

from backend.core.database import AsyncSessionLocal
from backend.main import app
from backend.services.spat_adapter import (
    ControllerMode,
    IntersectionSPaTState,
    SPaTAdapter,
    SPaTPacket,
    SignalColor,
    spat_adapter
)

client = TestClient(app)


def _analyst_headers():
    res = client.post("/api/v1/auth/login", json={
        "username_or_email": "analyst@pmc.gov.in",
        "password": "analyst123",
    })
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['token']}"}


def test_spat_packet_validation_valid():
    """Verifies that a valid J2735 SPaT packet parses correctly."""
    now_iso = datetime.now(timezone.utc).isoformat()
    raw = {
        "intersection_id": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
        "timestamp": now_iso,
        "cycle_length_sec": 90,
        "elapsed_cycle_sec": 15.0,
        "active_phase": 1,
        "active_phase_name": "Nagar Road EB Through + Right",
        "phase_color": "GREEN",
        "time_to_next_phase_sec": 20.0,
        "preempt_status": "NONE",
        "controller_mode": "ACTUATED",
        "provenance": {
            "sourceMode": "LIVE",
            "protocol": "SAE_J2735_SPAT"
        }
    }
    packet = SPaTPacket(**raw)
    assert packet.intersection_id == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"
    assert packet.cycle_length_sec == 90
    assert packet.active_phase == 1
    assert packet.phase_color == SignalColor.GREEN
    assert packet.controller_mode == ControllerMode.ACTUATED


def test_spat_packet_invalid_cycle_bounds():
    """Verifies that cycle lengths outside physical bounds (40-240s) are rejected."""
    now_iso = datetime.now(timezone.utc).isoformat()
    # Cycle too small (<40s)
    with pytest.raises(ValidationError):
        SPaTPacket.model_validate({
            "intersection_id": "INT-TEST-01",
            "timestamp": now_iso,
            "cycle_length_sec": int("25"),
            "elapsed_cycle_sec": 5.0,
            "active_phase": 1,
            "active_phase_name": "Approach 1",
            "phase_color": SignalColor.GREEN,
            "time_to_next_phase_sec": 10.0
        })

    # Cycle too large (>240s)
    with pytest.raises(ValidationError):
        SPaTPacket.model_validate({
            "intersection_id": "INT-TEST-01",
            "timestamp": now_iso,
            "cycle_length_sec": int("300"),
            "elapsed_cycle_sec": 5.0,
            "active_phase": 1,
            "active_phase_name": "Approach 1",
            "phase_color": SignalColor.GREEN,
            "time_to_next_phase_sec": 10.0
        })


def test_spat_packet_invalid_color():
    """Verifies that non-standard aspect colors are rejected by schema."""
    now_iso = datetime.now(timezone.utc).isoformat()
    with pytest.raises(ValidationError):
        SPaTPacket(
            intersection_id="INT-TEST-01",
            timestamp=now_iso,
            cycle_length_sec=90,
            active_phase=1,
            active_phase_name="Approach 1",
            phase_color="BLUE",
            time_to_next_phase_sec=10.0
        )


def test_spat_freshness_sla_thresholds():
    """
    Verifies the 3-tier freshness SLA:
    - Age <= 3.0s -> VALID
    - 3.0s < Age <= 10.0s -> STALE
    - Age > 10.0s -> DISCONNECTED
    """
    state = IntersectionSPaTState(
        intersection_id="INT-SLA-01",
        intersection_name="SLA Test Intersection",
        cycle_length_sec=90
    )
    base_time = datetime(2026, 10, 21, 12, 0, 0, tzinfo=timezone.utc)
    state.last_heartbeat = base_time

    # 1. Fresh packet (age = 1.5s)
    t_fresh = base_time + timedelta(seconds=1.5)
    status, latency = state.evaluate_freshness(now=t_fresh)
    assert status == "VALID"
    assert round(latency, 1) == 1.5

    # 2. Stale packet (age = 4.5s)
    t_stale = base_time + timedelta(seconds=4.5)
    status, latency = state.evaluate_freshness(now=t_stale)
    assert status == "STALE"
    assert round(latency, 1) == 4.5

    # 3. Disconnected packet (age = 12.0s)
    t_disc = base_time + timedelta(seconds=12.0)
    status, latency = state.evaluate_freshness(now=t_disc)
    assert status == "DISCONNECTED"
    assert round(latency, 1) == 12.0


def test_spat_synthetic_tick_progression():
    """
    Verifies that virtual controller simulation advances stage elapsed seconds
    and transitions correctly through green, yellow, and red intervals.
    """
    adapter = SPaTAdapter()
    int_id = "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"

    # Initial state
    s0 = adapter.get_current_spat(int_id)
    assert s0 is not None
    assert s0.cycle_length_sec == 90

    # Advance by 10 seconds
    s1 = adapter.generate_synthetic_tick(int_id, elapsed_seconds_delta=10.0)
    assert s1 is not None
    assert s1.elapsed_cycle_sec == pytest.approx(15.0, abs=1.0)
    assert s1.time_to_next_phase_sec > 0.0

    # Advance past Phase 1 duration into yellow/all-red
    s2 = adapter.generate_synthetic_tick(int_id, elapsed_seconds_delta=12.0)
    assert s2 is not None
    assert s2.elapsed_cycle_sec == pytest.approx(27.0, abs=1.0)
    # At 27s in a 25s green + 3s yellow interval, aspect should be YELLOW
    assert s2.phase_color in (SignalColor.YELLOW, SignalColor.RED)


@pytest.mark.asyncio
async def test_spat_phase_transition_db_persistence():
    """
    Verifies that when a phase transition is ingested, a record is inserted
    into signal_phase_history and entity_current_state is updated.
    """
    adapter = SPaTAdapter()
    int_id = "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"
    now1 = datetime(2026, 10, 21, 14, 0, 0, tzinfo=timezone.utc)
    now2 = datetime(2026, 10, 21, 14, 0, 25, tzinfo=timezone.utc)

    async with AsyncSessionLocal() as session:
        # Initial packet: Phase 1 Green
        p1 = {
            "intersection_id": int_id,
            "timestamp": now1.isoformat(),
            "cycle_length_sec": 90,
            "elapsed_cycle_sec": 0.0,
            "active_phase": 1,
            "active_phase_name": "Nagar Road EB Through + Right",
            "phase_color": SignalColor.GREEN,
            "time_to_next_phase_sec": 25.0,
            "provenance": {"sourceMode": "LIVE"}
        }
        await adapter.ingest_packet(p1, session=session)

        # Transition packet: Phase 1 Yellow
        p2 = {
            "intersection_id": int_id,
            "timestamp": now2.isoformat(),
            "cycle_length_sec": 90,
            "elapsed_cycle_sec": 25.0,
            "active_phase": 1,
            "active_phase_name": "Nagar Road EB Through + Right",
            "phase_color": SignalColor.YELLOW,
            "time_to_next_phase_sec": 3.0,
            "provenance": {"sourceMode": "LIVE"}
        }
        await adapter.ingest_packet(p2, session=session)

        # Verify entry in signal_phase_history
        hist_res = await session.execute(
            text("SELECT phase_id, color, duration_sec FROM signal_phase_history WHERE intersection_id = :id ORDER BY id DESC LIMIT 1"),
            {"id": int_id}
        )
        row = hist_res.fetchone()
        assert row is not None
        assert row[0] == 1
        assert row[1] == "GREEN"
        assert row[2] >= 20.0

        # Verify entry in entity_current_state
        state_res = await session.execute(
            text("SELECT entity_type, source_mode, metrics FROM entity_current_state WHERE entity_id = :id"),
            {"id": int_id}
        )
        state_row = state_res.fetchone()
        assert state_row is not None
        assert state_row[0] == "TrafficSignal"
        assert state_row[1] == "LIVE"


# ============================================================================
# API Endpoint Tests
# ============================================================================

def test_api_get_spat_current():
    """Verifies GET /api/v1/traffic/signals/{id}/spat returns current state."""
    res = client.get("/api/v1/traffic/signals/urn:ngsi-ld:Intersection:PUNE:INT-VN-01/spat")
    assert res.status_code == 200
    data = res.json()
    assert "intersectionId" in data
    assert "activePhase" in data
    assert "activePhaseName" in data
    assert "phaseColor" in data
    assert data["phaseColor"] in ("GREEN", "YELLOW", "RED", "FLASHING_YELLOW")
    assert "timeToNextPhaseSec" in data
    assert "freshnessStatus" in data
    assert data["freshnessStatus"] in ("VALID", "STALE", "DISCONNECTED")
    assert "provenance" in data


def test_api_post_spat_ingest_valid():
    """Verifies POST /api/v1/traffic/signals/spat/ingest processes incoming frames."""
    now_iso = datetime.now(timezone.utc).isoformat()
    payload = {
        "intersectionId": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
        "timestamp": now_iso,
        "cycleLengthSec": 90,
        "elapsedCycleSec": 30.0,
        "activePhase": 2,
        "activePhaseName": "Nagar Road WB Through",
        "phaseColor": "GREEN",
        "timeToNextPhaseSec": 15.0,
        "preemptStatus": "NONE",
        "controllerMode": "ACTUATED",
        "provenance": {
            "sourceMode": "LIVE",
            "protocol": "SAE_J2735_SPAT"
        }
    }
    res = client.post("/api/v1/traffic/signals/spat/ingest", json=payload, headers=_analyst_headers())
    assert res.status_code == 200
    data = res.json()
    assert data["activePhase"] == 2
    assert data["phaseColor"] == "GREEN"
    assert data["timeToNextPhaseSec"] == 15.0


def test_api_post_spat_ingest_invalid():
    """Verifies that an invalid SPaT packet triggers a 422 Unprocessable Entity."""
    payload = {
        "intersectionId": "INT-INVALID",
        "timestamp": "not-a-timestamp",
        "cycleLengthSec": 10,  # Invalid: < 40s
        "activePhase": 99,     # Invalid: > 8
        "activePhaseName": "Invalid Phase",
        "phaseColor": "PURPLE", # Invalid color
        "timeToNextPhaseSec": -5.0
    }
    res = client.post("/api/v1/traffic/signals/spat/ingest", json=payload, headers=_analyst_headers())
    assert res.status_code == 422


def test_api_get_spat_history():
    """Verifies GET /api/v1/traffic/signals/{id}/spat/history returns phase intervals."""
    res = client.get("/api/v1/traffic/signals/urn:ngsi-ld:Intersection:PUNE:INT-VN-01/spat/history?limit=10")
    assert res.status_code == 200
    records = res.json()
    assert isinstance(records, list)


def test_api_spat_ingest_anonymous_is_rejected():
    """A frame with no session is refused and is not stored."""
    payload = {
        "intersectionId": "INT-PROOF-ANON",
        "timestamp": "2026-11-02T12:00:00+00:00",
        "cycleLengthSec": 90,
        "elapsedCycleSec": 0.0,
        "activePhase": 2,
        "activePhaseName": "Proof phase",
        "phaseColor": "GREEN",
        "timeToNextPhaseSec": 20.0,
        "controllerMode": "ACTUATED",
    }
    res = client.post("/api/v1/traffic/signals/spat/ingest", json=payload)
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_api_first_frame_without_provenance_is_stored_and_not_live():
    """An omitted provenance claim is not stored as LIVE, and the first frame is readable."""
    payload = {
        "intersectionId": "INT-PROOF-SPAT",
        "timestamp": "2026-11-02T12:00:00+00:00",
        "cycleLengthSec": 90,
        "elapsedCycleSec": 0.0,
        "activePhase": 2,
        "activePhaseName": "Proof phase",
        "phaseColor": "GREEN",
        "timeToNextPhaseSec": 20.0,
        "controllerMode": "ACTUATED",
    }
    res = client.post("/api/v1/traffic/signals/spat/ingest", json=payload, headers=_analyst_headers())
    assert res.status_code == 200
    body = res.json()
    assert body["sourceMode"] != "LIVE"
    assert body["phaseColor"] == "GREEN"
    assert body["activePhase"] == 2

    async with AsyncSessionLocal() as session:
        hist = await session.execute(
            text("SELECT source_mode, color, phase_id FROM signal_phase_history WHERE intersection_id = :id"),
            {"id": "INT-PROOF-SPAT"},
        )
        hist_row = hist.fetchone()
        state = await session.execute(
            text("SELECT source_mode, metrics FROM entity_current_state WHERE entity_id = :id"),
            {"id": "INT-PROOF-SPAT"},
        )
        state_row = state.fetchone()
    assert hist_row is not None
    assert hist_row[0] != "LIVE"
    assert hist_row[1] == "GREEN"
    assert hist_row[2] == 2
    assert state_row is not None
    assert state_row[0] != "LIVE"
    assert "GREEN" in state_row[1]


@pytest.mark.asyncio
async def test_api_simulation_frame_does_not_replace_live_state():
    """A later generated frame cannot replace a stored LIVE controller row."""
    intersection_id = "urn:ngsi-ld:Intersection:PUNE:INT-SN-01"
    headers = _analyst_headers()
    live_payload = {
        "intersectionId": intersection_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "cycleLengthSec": 90,
        "elapsedCycleSec": 0.0,
        "activePhase": 1,
        "activePhaseName": "Opening phase",
        "phaseColor": "GREEN",
        "timeToNextPhaseSec": 20.0,
        "controllerMode": "ACTUATED",
        "provenance": {"sourceMode": "LIVE"},
    }
    live_res = client.post("/api/v1/traffic/signals/spat/ingest", json=live_payload, headers=headers)
    assert live_res.status_code == 200
    assert live_res.json()["sourceMode"] == "LIVE"

    simulated_payload = dict(live_payload)
    simulated_payload["timestamp"] = datetime.now(timezone.utc).isoformat()
    simulated_payload["activePhase"] = 2
    simulated_payload["phaseColor"] = "YELLOW"
    simulated_payload["provenance"] = {"sourceMode": "SIMULATION"}
    sim_res = client.post("/api/v1/traffic/signals/spat/ingest", json=simulated_payload, headers=headers)
    assert sim_res.status_code == 200

    async with AsyncSessionLocal() as session:
        state = await session.execute(
            text("SELECT source_mode, metrics FROM entity_current_state WHERE entity_id = :id"),
            {"id": intersection_id},
        )
        row = state.fetchone()
    assert row is not None
    assert row[0] == "LIVE"
    assert '"activePhase": 1' in row[1]


def test_spat_unregistered_intersection_rejected():
    """Verifies that querying an unregistered intersection returns None and does not create synthetic state."""
    adapter = SPaTAdapter()
    initial_len = len(adapter._states)
    state = adapter.get_current_spat("INT-NEW-DISTRICT-09")
    assert state is None
    assert len(adapter._states) == initial_len


def test_api_spat_exact_match_and_unregistered_rejection():
    """
    Verifies that:
    - Partial substrings ('1', 'SN') return HTTP 404 and do not match seeded intersections.
    - Unregistered identifiers return HTTP 404 and do not expand in-memory state count.
    - Exact canonical URN returns HTTP 200 with matching intersectionId.
    - Exact registered alias ('INT-VN-01', 'INT-SN-01') returns HTTP 200 with matching intersectionId.
    - Unregistered history lookup returns HTTP 404.
    """
    initial_len = len(spat_adapter._states)

    # Substrings must return 404
    res_1 = client.get("/api/v1/traffic/signals/1/spat")
    assert res_1.status_code == 404

    res_sn = client.get("/api/v1/traffic/signals/SN/spat")
    assert res_sn.status_code == 404

    # Unknown identifier must return 404 and not allocate in memory
    res_unknown = client.get("/api/v1/traffic/signals/NOT-A-REAL-INTERSECTION-99/spat")
    assert res_unknown.status_code == 404
    assert len(spat_adapter._states) == initial_len

    # Exact registered canonical URN
    res_exact_urn = client.get("/api/v1/traffic/signals/urn:ngsi-ld:Intersection:PUNE:INT-VN-01/spat")
    assert res_exact_urn.status_code == 200
    assert res_exact_urn.json()["intersectionId"] == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"

    # Exact registered short alias
    res_exact_alias = client.get("/api/v1/traffic/signals/INT-VN-01/spat")
    assert res_exact_alias.status_code == 200
    assert res_exact_alias.json()["intersectionId"] == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01"

    # Corridor spatial URN aliases (VN-01 / SN-01)
    for asset_urn in (
        "urn:ngsi-ld:Intersection:PUNE:VN-01",
        "urn:ngsi-ld:Intersection:PUNE:SN-01",
    ):
        res_asset = client.get(f"/api/v1/traffic/signals/{asset_urn}/spat")
        assert res_asset.status_code == 200
        assert res_asset.json()["timeToNextPhaseSec"] >= 0.0

    # History lookup for unregistered intersection must return 404
    res_hist_unknown = client.get("/api/v1/traffic/signals/NOT-A-REAL-INTERSECTION-99/spat/history")
    assert res_hist_unknown.status_code == 404

    res_hist_substring = client.get("/api/v1/traffic/signals/1/spat/history")
    assert res_hist_substring.status_code == 404


def test_spat_canonical_cycle_consistency_across_init_and_ticks():
    """
    Verifies BUG-75 (#114): canonical phases, default states, and synthetic ticks share
    harmonized cycle durations (90s) rather than drifting between 90s and 100s/101s.
    """
    from backend.services.spat_adapter import CANONICAL_INTERSECTION_PHASES

    adapter = SPaTAdapter()
    for int_id, phases in CANONICAL_INTERSECTION_PHASES.items():
        phase_sum = sum(p.total_stage_duration_sec for p in phases)
        init_state = adapter.get_current_spat(int_id)
        tick_state = adapter.generate_synthetic_tick(int_id, elapsed_delta_sec=1.0)
        assert init_state is not None
        assert tick_state is not None
        assert int(phase_sum) == init_state.cycle_length_sec == tick_state.cycle_length_sec == 90


@pytest.mark.asyncio
async def test_spat_db_registered_custom_intersection_and_synthetic_transition_history():
    """
    Verifies BUG-75 (#114): DB-registered intersections outside hardcoded aliases resolve on
    /signals/{id}/spat and /signals/{id}/spat/history, and generate_synthetic_tick()
    logs phase transitions into signal_phase_history.
    """
    import json

    sa_id = "urn:ngsi-ld:StudyArea:TEST:BUG75-SA"
    custom_id = "urn:ngsi-ld:Intersection:TEST:J-CITY-01"
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("""
                INSERT OR REPLACE INTO study_areas (id, name, city, state, country, boundary_version)
                VALUES (:id, 'Bug75 Custom Corridor', 'TestCity', 'TestState', 'IN', '1.0')
            """),
            {"id": sa_id},
        )
        await session.execute(
            text("""
                INSERT OR REPLACE INTO intersections (id, study_area_id, name, control_type, cycle_time_sec, phases_count, geom)
                VALUES (:id, :sa_id, 'Central Ring Junction', 'SIGNALIZED', 120, 3, :geom)
            """),
            {"id": custom_id, "sa_id": sa_id, "geom": json.dumps({"type": "Point", "coordinates": [77.2, 28.6]})},
        )
        await session.commit()

    try:
        # Resolve both full URN and exact trailing ID on SPaT endpoint
        res = client.get(f"/api/v1/traffic/signals/{custom_id}/spat")
        assert res.status_code == 200
        body = res.json()
        assert body["intersectionId"] == custom_id
        assert body["intersectionName"] == "Central Ring Junction"
        assert body["cycleLengthSec"] == 120

        res_tail = client.get("/api/v1/traffic/signals/J-CITY-01/spat")
        assert res_tail.status_code == 200
        assert res_tail.json()["intersectionId"] == custom_id

        # Phase 1 in a 3-phase 120s cycle has 35s green + 3s yellow + 2s red (40s total)
        # Stepping 36s from elapsed=0 transitions GREEN -> YELLOW and persists history
        tick_res = spat_adapter.generate_synthetic_tick(custom_id, elapsed_delta_sec=36.0, source_mode="SIMULATION")
        assert tick_res is not None
        assert tick_res.cycle_length_sec == 120
        assert tick_res.phase_color == SignalColor.YELLOW

        hist_res = client.get("/api/v1/traffic/signals/J-CITY-01/spat/history?limit=10")
        assert hist_res.status_code == 200
        records = hist_res.json()
        assert len(records) >= 1
        assert records[0]["intersectionId"] == custom_id
        assert records[0]["color"] == "GREEN"
    finally:
        spat_adapter._states.pop(custom_id, None)
        async with AsyncSessionLocal() as session:
            await session.execute(text("DELETE FROM signal_phase_history WHERE intersection_id = :ix"), {"ix": custom_id})
            await session.execute(text("DELETE FROM intersections WHERE id = :ix"), {"ix": custom_id})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa"), {"sa": sa_id})
            await session.commit()
