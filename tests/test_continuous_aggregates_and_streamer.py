"""
test_continuous_aggregates_and_streamer.py

Automated tests for Track 4, Task P4-B: Native Continuous Aggregates & Background Telemetry Worker.
Verifies:
1. In-process telemetry streamer physics execution, DB writes, and state updates.
2. 15-minute continuous aggregates rollups engine across SQLite and PostgreSQL.
3. Analytics rollup endpoints (GET and POST compute).
4. Streamer control API (start, stop, pause, resume, tick_once, set_interval).
5. Health diagnostic reporting of streamer metrics and 19 initialized tables.
"""

import asyncio
import json
import random
from datetime import datetime, timezone
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.main import app
from backend.core.database import persistence_manager, get_db_session
from backend.core.schema_migrator import init_db_schema
from backend.ingestion.telemetry_streamer import (
    CORRIDOR_SEGMENTS,
    compute_link_kinematics,
    telemetry_streamer,
)
from backend.services.continuous_aggregator import continuous_aggregator


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


def _analyst_headers(client: TestClient):
    res = client.post("/api/v1/auth/login", json={
        "username_or_email": "analyst@pmc.gov.in",
        "password": "analyst123",
    })
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['token']}"}


@pytest.mark.asyncio
async def test_schema_includes_traffic_15m_aggregates():
    """Verifies that the schema migrator creates table 19 (traffic_15m_aggregates)."""
    res = await init_db_schema()
    assert res["status"] == "INITIALIZED"
    assert res["tablesCount"] >= 19

    async with persistence_manager.session_factory() as session:
        check = await session.execute(text("SELECT COUNT(*) FROM traffic_15m_aggregates"))
        count = check.scalar()
        assert count is not None
        assert count >= 0


@pytest.mark.asyncio
async def test_telemetry_streamer_physics_tick_and_persistence():
    """Verifies that a single physics tick persists observations and updates entity current state."""
    initial_ticks = telemetry_streamer.ticks_count
    tick_res = await telemetry_streamer.tick_once()

    assert tick_res["status"] == "TICK_SUCCESS"
    assert tick_res["tickNumber"] == initial_ticks + 1
    assert tick_res["segmentsUpdated"] == 10
    assert tick_res["buildingPowerKw"] >= 2000.0
    assert tick_res["aqi"] > 0.0

    # Verify DB records
    async with persistence_manager.session_factory() as session:
        # 1. Traffic observations
        t_res = await session.execute(
            text("SELECT COUNT(*) FROM traffic_observations WHERE source_mode = :m"),
            {"m": telemetry_streamer.mode}
        )
        assert (t_res.scalar() or 0) >= 10

        # 2. Energy observations
        e_res = await session.execute(
            text("SELECT COUNT(*) FROM energy_observations WHERE building_id = 'urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01'")
        )
        assert (e_res.scalar() or 0) >= 1

        # 3. Air quality observations
        env_res = await session.execute(
            text("SELECT COUNT(*) FROM environment_observations WHERE station_id = 'urn:ngsi-ld:AirQualityStation:PUNE:STATION-VIMAN-AQI-01'")
        )
        assert (env_res.scalar() or 0) >= 1

        # 4. Entity current state updated
        state_res = await session.execute(
            text("SELECT COUNT(*) FROM entity_current_state WHERE entity_type = 'RoadSegment'")
        )
        assert (state_res.scalar() or 0) >= 10


def test_high_demand_kinematics_emit_spillback_above_storage():
    """A blocked high-demand approach can queue past its storage. Speed and flow are not floored."""
    segment = next(item for item in CORRIDOR_SEGMENTS if str(item["id"]).endswith("SEG-NR-EB-01"))
    storage = float(segment["approachStorageMeters"])
    assert storage >= 200.0

    row = compute_link_kinematics(
        speed_limit_kmh=float(segment["speedLimit"]),
        base_speed_kmh=float(segment["baseSpeed"]),
        capacity_vph=float(segment["capacity"]),
        approach_storage_m=storage,
        rush_intensity=1.0,
        speed_jitter=0.0,
        flow_jitter=0.0,
        demand_vph=2880.0,
        discharge_vph=150.0,
    )

    assert row["queueLengthMeters"] > 200.0
    assert row["queueLengthMeters"] > storage
    assert row["spillbackMeters"] > 0.0
    assert 0.0 <= row["averageSpeedKmh"] < 14.0
    assert row["averageSpeedKmh"] <= 120.0
    assert 0.0 <= row["vehicleFlowPerHour"] < 400.0


@pytest.mark.asyncio
async def test_peak_tick_persists_simulation_spillback():
    """A peak-hour generated tick stays SIMULATION and can store a queue above 200 m."""
    peak = datetime(2026, 6, 15, 18, 30, tzinfo=timezone.utc)
    tick_res = await telemetry_streamer.tick_once(now=peak, rng=random.Random(42))

    assert tick_res["status"] == "TICK_SUCCESS"
    assert telemetry_streamer.mode == "SIMULATION"

    async with persistence_manager.session_factory() as session:
        result = await session.execute(
            text("""
                SELECT average_speed_kmh, vehicle_flow_per_hour, queue_length_meters, source_mode
                FROM traffic_observations
                WHERE observed_at = :observed_at
            """),
            {"observed_at": peak},
        )
        rows = result.fetchall()

    assert len(rows) >= 10
    assert all(row.source_mode == "SIMULATION" for row in rows)
    assert all(0.0 <= float(row.average_speed_kmh) <= 120.0 for row in rows)
    assert max(float(row.queue_length_meters) for row in rows) > 200.0
    assert min(float(row.average_speed_kmh) for row in rows) < 14.0
    assert min(float(row.vehicle_flow_per_hour) for row in rows) < 400.0


@pytest.mark.asyncio
async def test_continuous_aggregator_seed_and_compute():
    """Verifies 15-minute continuous aggregates rollups seeding and computation."""
    async with persistence_manager.session_factory() as session:
        # Seed synthetic historical rollups
        seeded = await continuous_aggregator.seed_synthetic_historical_rollups(session)
        # Even if already seeded, query should return rollups
        rollups = await continuous_aggregator.get_traffic_rollups(session, hours_ago=24, limit=50)
        assert len(rollups) > 0
        first = rollups[0]
        assert "bucket15m" in first
        assert "segmentId" in first
        assert "avgSpeedKmh" in first
        assert "totalFlowVeh" in first
        assert "sourceMode" in first
        assert first["sourceMode"] in ("SIMULATION", "REPLAY", "LIVE")
        assert "avgOccupancyPercent" in first
        assert "avgQueueLengthMeters" in first
        assert "avgCongestionIndex" in first

        # Test compute and materialize pass from raw observations
        rows = await continuous_aggregator.compute_and_materialize_rollups(session, hours_back=24)
        assert rows >= 0


def test_analytics_api_traffic_rollups(client):
    """Verifies GET /api/v1/analytics/rollups/traffic endpoint."""
    resp = client.get("/api/v1/analytics/rollups/traffic?hours_ago=24&limit=50")
    assert resp.status_code == 200
    data = resp.json()

    assert "totalRecords" in data
    assert "rollups" in data
    assert data["totalRecords"] >= 1
    assert len(data["rollups"]) >= 1

    first_item = data["rollups"][0]
    assert "bucket15m" in first_item
    assert "segmentId" in first_item
    assert "avgSpeedKmh" in first_item
    assert "totalFlowVeh" in first_item


def test_analytics_api_traffic_rollups_segment_filter(client):
    """Verifies segment filtering on GET /api/v1/analytics/rollups/traffic."""
    seg_id = "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    resp = client.get(f"/api/v1/analytics/rollups/traffic?segment_id={seg_id}&hours_ago=24")
    assert resp.status_code == 200
    data = resp.json()

    assert data["segmentId"] == seg_id
    for r in data["rollups"]:
        assert r["segmentId"] == seg_id


def test_analytics_api_compute_endpoint(client):
    """Verifies POST /api/v1/analytics/rollups/compute endpoint."""
    resp = client.post("/api/v1/analytics/rollups/compute?hours_back=12")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "COMPUTED"
    assert "rowsAffected" in data
    assert data["hoursBack"] == 12


def test_streamer_api_status_and_controls(client):
    """Verifies GET /api/v1/stream/simulator/status and POST /api/v1/stream/simulator/control."""
    # 1. Get status
    resp = client.get("/api/v1/stream/simulator/status")
    assert resp.status_code == 200
    data = resp.json()
    assert "isRunning" in data
    assert "isPaused" in data
    assert "ticksCount" in data
    assert "intervalSec" in data
    assert data["sourceMode"] in ("SIMULATION", "REPLAY")

    initial_ticks = data["ticksCount"]
    headers = _analyst_headers(client)

    # 2. Pause
    pause_resp = client.post("/api/v1/stream/simulator/control", json={"action": "pause"}, headers=headers)
    assert pause_resp.status_code == 200
    assert pause_resp.json()["isPaused"] is True

    # 3. Resume
    resume_resp = client.post("/api/v1/stream/simulator/control", json={"action": "resume"}, headers=headers)
    assert resume_resp.status_code == 200
    assert resume_resp.json()["isPaused"] is False

    # 4. Trigger manual tick
    tick_resp = client.post("/api/v1/stream/simulator/control", json={"action": "tick_once"}, headers=headers)
    assert tick_resp.status_code == 200
    assert tick_resp.json()["ticksCount"] >= initial_ticks + 1

    # 5. Set interval
    int_resp = client.post(
        "/api/v1/stream/simulator/control",
        json={"action": "set_interval", "interval_sec": 8.0},
        headers=headers,
    )
    assert int_resp.status_code == 200
    assert int_resp.json()["intervalSec"] == 8.0

    # Reset back to 5.0
    client.post(
        "/api/v1/stream/simulator/control",
        json={"action": "set_interval", "interval_sec": 5.0},
        headers=headers,
    )


def test_simulator_control_anonymous_does_not_pause(client):
    """An anonymous pause request returns 401 and leaves the streamer running state unchanged."""
    before = client.get("/api/v1/stream/simulator/status")
    assert before.status_code == 200
    paused_before = before.json()["isPaused"]
    res = client.post("/api/v1/stream/simulator/control", json={"action": "pause"})
    assert res.status_code == 401
    after = client.get("/api/v1/stream/simulator/status")
    assert after.status_code == 200
    assert after.json()["isPaused"] is paused_before


def test_health_reports_streamer_and_tables(client):
    """Verifies /api/v1/health exposes streamer diagnostics and 19 tables."""
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    data = resp.json()

    subsystems = data["subsystems"]
    assert subsystems["database"] is True
    assert subsystems["databaseTablesCount"] >= 19
    assert "telemetryStreamerActive" in subsystems
    assert "telemetryStreamerTicks" in subsystems
    assert subsystems["telemetryStreamerTicks"] >= 0

@pytest.mark.asyncio
async def test_simulation_tick_does_not_overwrite_observed_current_state():
    """
    Verifies Non-Negotiable Invariant #2 (State Separation Invariant):
    A seeded LIVE or REPLAY current-state row in entity_current_state must survive
    telemetry_streamer.tick_once() with its source_mode, speed, and queue length untouched.
    Simulations must still record their time-series rows into history tables with honest
    tier-0 synthetic quality score (0.70).
    """
    import json

    seg_id = "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    bld_id = "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01"
    now_iso = datetime.now(timezone.utc).isoformat()

    try:
        # 1. Seed a LIVE road segment and a LIVE building into entity_current_state
        async with persistence_manager.session_factory() as session:
            live_seg_metrics = {
                "averageSpeedKmh": 6.5,
                "vehicleFlowPerHour": 450.0,
                "occupancyPercent": 85.0,
                "queueLengthMeters": 420.0,
                "congestionIndex": 0.87
            }
            await session.execute(
                text("""
                    INSERT INTO entity_current_state (
                        entity_id, entity_type, source_mode, observed_at, updated_at,
                        metrics, quality_status, freshness_seconds
                    ) VALUES (
                        :entity_id, :entity_type, :source_mode, :observed_at, :updated_at,
                        :metrics, :quality_status, :freshness_seconds
                    ) ON CONFLICT(entity_id) DO UPDATE SET
                        source_mode = EXCLUDED.source_mode,
                        observed_at = EXCLUDED.observed_at,
                        updated_at = EXCLUDED.updated_at,
                        metrics = EXCLUDED.metrics,
                        quality_status = EXCLUDED.quality_status,
                        freshness_seconds = EXCLUDED.freshness_seconds
                """),
                {
                    "entity_id": seg_id,
                    "entity_type": "RoadSegment",
                    "source_mode": "LIVE",
                    "observed_at": now_iso,
                    "updated_at": now_iso,
                    "metrics": json.dumps(live_seg_metrics),
                    "quality_status": "VALID",
                    "freshness_seconds": 0.0,
                }
            )

            live_bld_metrics = {
                "activePowerKw": 3333.0,
                "reactivePowerKvar": 1050.0,
                "powerFactor": 0.95,
                "energyConsumptionKwh": 80000.0
            }
            await session.execute(
                text("""
                    INSERT INTO entity_current_state (
                        entity_id, entity_type, source_mode, observed_at, updated_at,
                        metrics, quality_status, freshness_seconds
                    ) VALUES (
                        :entity_id, :entity_type, :source_mode, :observed_at, :updated_at,
                        :metrics, :quality_status, :freshness_seconds
                    ) ON CONFLICT(entity_id) DO UPDATE SET
                        source_mode = EXCLUDED.source_mode,
                        observed_at = EXCLUDED.observed_at,
                        updated_at = EXCLUDED.updated_at,
                        metrics = EXCLUDED.metrics,
                        quality_status = EXCLUDED.quality_status,
                        freshness_seconds = EXCLUDED.freshness_seconds
                """),
                {
                    "entity_id": bld_id,
                    "entity_type": "Building",
                    "source_mode": "LIVE",
                    "observed_at": now_iso,
                    "updated_at": now_iso,
                    "metrics": json.dumps(live_bld_metrics),
                    "quality_status": "VALID",
                    "freshness_seconds": 0.0,
                }
            )
            await session.commit()

        # 2. Trigger streamer tick in SIMULATION mode
        assert telemetry_streamer.mode == "SIMULATION"
        tick_res = await telemetry_streamer.tick_once()
        assert tick_res["status"] == "TICK_SUCCESS"

        # 3. Verify entity_current_state was NOT overwritten by simulation
        async with persistence_manager.session_factory() as session:
            seg_row = (await session.execute(
                text("SELECT source_mode, metrics, quality_status FROM entity_current_state WHERE entity_id = :id"),
                {"id": seg_id}
            )).fetchone()
            assert seg_row is not None
            assert seg_row[0] == "LIVE"
            seg_metrics = json.loads(seg_row[1]) if isinstance(seg_row[1], str) else seg_row[1]
            assert seg_metrics["averageSpeedKmh"] == 6.5
            assert seg_metrics["queueLengthMeters"] == 420.0

            bld_row = (await session.execute(
                text("SELECT source_mode, metrics FROM entity_current_state WHERE entity_id = :id"),
                {"id": bld_id}
            )).fetchone()
            assert bld_row is not None
            assert bld_row[0] == "LIVE"
            bld_metrics = json.loads(bld_row[1]) if isinstance(bld_row[1], str) else bld_row[1]
            assert bld_metrics["activePowerKw"] == 3333.0

            # 4. Verify historical tables DID receive SIMULATION observation with honest quality score
            sim_obs = (await session.execute(
                text("SELECT source_mode, average_speed_kmh FROM traffic_observations WHERE segment_id = :id ORDER BY observed_at DESC LIMIT 1"),
                {"id": seg_id}
            )).fetchone()
            assert sim_obs is not None
            assert sim_obs[0] == "SIMULATION"

            sim_los = (await session.execute(
                text("SELECT source_mode, quality_score FROM segment_los_history WHERE segment_id = :id ORDER BY observed_at DESC LIMIT 1"),
                {"id": seg_id}
            )).fetchone()
            assert sim_los is not None
            assert sim_los[0] == "SIMULATION"
            assert sim_los[1] == 0.70
    finally:
        # Hermetic order-invariance: restore pristine REPLAY state for SEG-NR-EB-01
        async with persistence_manager.session_factory() as session:
            await session.execute(
                text("""
                    UPDATE entity_current_state
                    SET source_mode = 'REPLAY',
                        metrics = :metrics
                    WHERE entity_id = :id
                """),
                {
                    "id": seg_id,
                    "metrics": json.dumps({
                        "averageSpeedKmh": 42.5,
                        "vehicleFlowPerHour": 1820.0,
                        "occupancyPercent": 32.0,
                        "queueLengthMeters": 15.0,
                        "congestionIndex": 0.35
                    })
                }
            )
            await session.commit()


@pytest.mark.asyncio
async def test_rollup_computes_quarter_hour_vehicle_count():
    """A steady flow rate of 400 veh/h over a 15-minute bucket stores total_flow_veh = 100.0."""
    from datetime import timedelta
    seg_id = "urn:ngsi-ld:RoadSegment:TEST:SEG-ROLLUP-FLOW"
    sensor_id = "TEST-SENSOR-FLOW-01"
    now_utc = datetime.now(timezone.utc)
    minute = (now_utc.minute // 15) * 15
    bucket_dt = now_utc.replace(minute=minute, second=0, microsecond=0)

    async with persistence_manager.session_factory() as session:
        try:
            for i in range(4):
                obs_time = (bucket_dt + timedelta(seconds=i * 60)).isoformat()
                await session.execute(
                    text("""
                        INSERT INTO traffic_observations (
                            observed_at, sensor_id, segment_id, source_mode,
                            average_speed_kmh, vehicle_flow_per_hour, occupancy_percent,
                            queue_length_meters, congestion_index
                        ) VALUES (
                            :obs_time, :sensor_id, :segment_id, 'REPLAY',
                            45.0, 400.0, 25.0, 10.0, 0.20
                        )
                    """),
                    {"obs_time": obs_time, "sensor_id": sensor_id, "segment_id": seg_id}
                )
            await session.commit()

            rows = await continuous_aggregator.compute_and_materialize_rollups(session, hours_back=2)
            assert rows > 0

            rollups = await continuous_aggregator.get_traffic_rollups(session, segment_id=seg_id, hours_ago=2)
            assert len(rollups) >= 1
            matching = [r for r in rollups if r["segmentId"] == seg_id]
            assert len(matching) >= 1
            target = matching[0]
            # 400 veh/h * 0.25 h = 100.0 vehicles (not 400.0)
            assert target["totalFlowVeh"] == 100.0
            assert target["sourceMode"] == "REPLAY"
            assert target["sampleCount"] == 4
        finally:
            await session.execute(text("DELETE FROM traffic_observations WHERE segment_id = :seg_id"), {"seg_id": seg_id})
            await session.execute(text("DELETE FROM traffic_15m_aggregates WHERE segment_id = :seg_id"), {"seg_id": seg_id})
            await session.commit()


@pytest.mark.asyncio
async def test_rollup_computes_true_85th_percentile_speed():
    """85th percentile speed is computed from actual sample distribution, not by multiplying mean by 1.08."""
    from datetime import timedelta
    seg_id = "urn:ngsi-ld:RoadSegment:TEST:SEG-ROLLUP-SPEED"
    sensor_id = "TEST-SENSOR-SPEED-01"
    now_utc = datetime.now(timezone.utc)
    minute = (now_utc.minute // 15) * 15
    bucket_dt = now_utc.replace(minute=minute, second=0, microsecond=0)

    # 8 sample speeds: [20, 30, 40, 50, 60, 70, 80, 90]
    # Mean = 55.0. Mean * 1.08 would be 59.4 km/h.
    # True continuous percentile (PERCENTILE_CONT 0.85):
    # k = (8 - 1) * 0.85 = 5.95 -> index 5 (70.0) * 0.05 + index 6 (80.0) * 0.95 = 79.5 km/h.
    sample_speeds = [20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0]

    async with persistence_manager.session_factory() as session:
        try:
            for i, spd in enumerate(sample_speeds):
                obs_time = (bucket_dt + timedelta(seconds=i * 30)).isoformat()
                await session.execute(
                    text("""
                        INSERT INTO traffic_observations (
                            observed_at, sensor_id, segment_id, source_mode,
                            average_speed_kmh, vehicle_flow_per_hour, occupancy_percent,
                            queue_length_meters, congestion_index
                        ) VALUES (
                            :obs_time, :sensor_id, :segment_id, 'REPLAY',
                            :spd, 500.0, 30.0, 15.0, 0.30
                        )
                    """),
                    {"obs_time": obs_time, "sensor_id": sensor_id, "segment_id": seg_id, "spd": spd}
                )
            await session.commit()

            await continuous_aggregator.compute_and_materialize_rollups(session, hours_back=2)

            rollups = await continuous_aggregator.get_traffic_rollups(session, segment_id=seg_id, hours_ago=2)
            matching = [r for r in rollups if r["segmentId"] == seg_id]
            assert len(matching) >= 1
            target = matching[0]

            assert target["avgSpeedKmh"] == 55.0
            # Must match continuous 85th percentile 79.5 km/h (distinct from 55.0 * 1.08 = 59.4 km/h)
            assert target["p85SpeedKmh"] == 79.5
            assert target["p85SpeedKmh"] > 70.0
        finally:
            await session.execute(text("DELETE FROM traffic_observations WHERE segment_id = :seg_id"), {"seg_id": seg_id})
            await session.execute(text("DELETE FROM traffic_15m_aggregates WHERE segment_id = :seg_id"), {"seg_id": seg_id})
            await session.commit()


@pytest.mark.asyncio
async def test_seeded_historical_rollups_have_simulation_provenance():
    """Seeded synthetic historical rollups carry provenance distinction (source_mode = 'SIMULATION')."""
    async with persistence_manager.session_factory() as session:
        rollups = await continuous_aggregator.get_traffic_rollups(
            session, source_mode="SIMULATION", hours_ago=24, limit=100
        )
        assert len(rollups) > 0
        for r in rollups:
            assert r["sourceMode"] == "SIMULATION"
            # Quarter-hour scaled volume stays within quarter-hour capacity bound (<= 950 veh for 3600 vph, not unscaled 2200-3600)
            assert r["totalFlowVeh"] <= 950.0


@pytest.mark.asyncio
async def test_segment_los_history_write_failure_surfacing(client, caplog):
    """
    Verifies BUG-31:
    When a database insert to segment_los_history fails:
    1. An ERROR log is emitted with segment ID, exception type, and error details.
    2. The rejected record is persisted to quarantine with reason SEGMENT_HISTORY_WRITE_FAILURE.
    3. telemetry_streamer.history_write_failures_count is incremented.
    4. The current-state write for that tick remains intact and committed.
    5. The health endpoint reports historyWriteFailuresCount > 0.
    """
    import logging
    from sqlalchemy.ext.asyncio import AsyncSession
    from backend.ingestion.quarantine import quarantine_manager

    orig_execute = AsyncSession.execute
    target_seg_id = "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
    test_loop = asyncio.get_running_loop()
    batch_failed = False
    row_failed = False

    async def mock_execute(self, statement, *args, **kwargs):
        nonlocal batch_failed, row_failed
        if asyncio.get_running_loop() is test_loop:
            stmt_str = str(statement)
            if "INSERT INTO segment_los_history" in stmt_str:
                params = args[0] if args else kwargs.get("params")
                if (
                    isinstance(params, list)
                    and not batch_failed
                    and any(isinstance(p, dict) and p.get("segment_id") == target_seg_id for p in params)
                ):
                    batch_failed = True
                    raise RuntimeError("Simulated table lock on segment_los_history")
                if isinstance(params, dict) and not row_failed and params.get("segment_id") == target_seg_id:
                    row_failed = True
                    raise RuntimeError("Simulated table lock on segment_los_history")
        return await orig_execute(self, statement, *args, **kwargs)

    telemetry_streamer.pause()
    AsyncSession.execute = mock_execute
    initial_failures = telemetry_streamer.history_write_failures_count

    try:
        with caplog.at_level(logging.ERROR):
            await telemetry_streamer.tick_once()

        # 1. Verify failure counter was incremented
        assert telemetry_streamer.history_write_failures_count == initial_failures + 1

        # 2. Verify ERROR log was emitted with segment ID and exception type
        error_logs = [
            r for r in caplog.records
            if r.levelno == logging.ERROR
            and target_seg_id in r.getMessage()
            and "RuntimeError" in r.getMessage()
            and "segment_los_history" in r.getMessage()
        ]
        assert len(error_logs) >= 1

        # 3. Verify record was sent to quarantine
        quarantined = quarantine_manager.get_quarantined_records(limit=10, reason="SEGMENT_HISTORY_WRITE_FAILURE")
        matching = [q for q in quarantined if q["entityId"] == target_seg_id]
        assert len(matching) >= 1
        record = matching[0]
        assert record["rejectionReason"] == "SEGMENT_HISTORY_WRITE_FAILURE"
        assert record["validationDetails"]["exceptionType"] == "RuntimeError"
        assert record["validationDetails"]["targetTable"] == "segment_los_history"

        # 4. Verify current-state write for the tick remains intact
        async with persistence_manager.session_factory() as session:
            state_res = (await session.execute(
                text("SELECT quality_status, source_mode, metrics FROM entity_current_state WHERE entity_id = :id"),
                {"id": target_seg_id}
            )).fetchone()
            assert state_res is not None
            assert state_res[0] == "VALID"
            metrics = json.loads(state_res[2])
            assert "averageSpeedKmh" in metrics

        # 5. Verify /api/v1/health reports the failure counter
        res = client.get("/api/v1/health")
        assert res.status_code == 200
        health_data = res.json()
        assert health_data["subsystems"]["historyWriteFailuresCount"] >= 1
    finally:
        AsyncSession.execute = orig_execute
        telemetry_streamer.resume()
        quarantine_manager.clear_quarantine()


def test_bpr_calibration_emits_healthy_offpeak_and_midday_regimes():
    """Off-peak and mid-morning flows produce LOS A-C and low congestion without breaking peak breakdown."""
    from backend.services.los_engine import los_engine

    segment = next(item for item in CORRIDOR_SEGMENTS if str(item["id"]).endswith("SEG-NR-EB-01"))
    storage = float(segment["approachStorageMeters"])
    limit = float(segment["speedLimit"])
    cap = float(segment["capacity"])

    offpeak = compute_link_kinematics(
        speed_limit_kmh=limit,
        base_speed_kmh=float(segment["baseSpeed"]),
        capacity_vph=cap,
        approach_storage_m=storage,
        rush_intensity=0.15,
    )
    midday = compute_link_kinematics(
        speed_limit_kmh=limit,
        base_speed_kmh=float(segment["baseSpeed"]),
        capacity_vph=cap,
        approach_storage_m=storage,
        rush_intensity=0.40,
    )

    offpeak_los = los_engine.compute_segment_los(
        segment_id=segment["id"],
        speed_kmh=offpeak["averageSpeedKmh"],
        flow_vph=offpeak["vehicleFlowPerHour"],
        capacity_vph=cap,
        free_flow_speed_kmh=limit,
    )
    midday_los = los_engine.compute_segment_los(
        segment_id=segment["id"],
        speed_kmh=midday["averageSpeedKmh"],
        flow_vph=midday["vehicleFlowPerHour"],
        capacity_vph=cap,
        free_flow_speed_kmh=limit,
    )

    assert offpeak_los["levelOfService"] in ("A", "B")
    assert offpeak_los["congestionIndex"] < 0.25
    assert midday_los["levelOfService"] in ("B", "C", "D")
    assert midday_los["congestionIndex"] < 0.35


def test_congested_density_grows_monotonically_under_pressure():
    """
    Verifies BUG-67 (#106): congested breakdown density rises monotonically toward jam
    density instead of collapsing to the constant capacity / limit ratio.
    """
    segment = next(item for item in CORRIDOR_SEGMENTS if str(item["id"]).endswith("SEG-NR-EB-01"))
    storage = float(segment["approachStorageMeters"])
    limit = float(segment["speedLimit"])
    base = float(segment["baseSpeed"])
    cap = float(segment["capacity"])

    pressures = [0.40, 0.70, 0.90, 1.00, 1.15]
    samples = [
        compute_link_kinematics(
            speed_limit_kmh=limit,
            base_speed_kmh=base,
            capacity_vph=cap,
            approach_storage_m=storage,
            rush_intensity=0.5,
            speed_jitter=0.0,
            flow_jitter=0.0,
            demand_vph=cap * p,
        )
        for p in pressures
    ]

    densities = [s["densityVehKm"] for s in samples]
    speeds = [s["averageSpeedKmh"] for s in samples]

    # Speed decreases while density strictly increases into congestion (not constant 48.0)
    assert all(speeds[i] > speeds[i + 1] for i in range(len(speeds) - 1))
    assert all(densities[i] < densities[i + 1] for i in range(len(densities) - 1))
    assert densities[-1] > (cap / limit) * 2.0


def test_corridor_segments_match_asset_catalog_capacities_and_free_flow():
    """
    Verifies BUG-68 (#107): CORRIDOR_SEGMENTS aligns 1-to-1 with corridor_assets.json
    on capacity, freeFlowSpeed, speedLimit, and lanes.
    """
    import json
    from pathlib import Path

    assets_path = Path(__file__).resolve().parent.parent / "data" / "samples" / "corridor_assets.json"
    catalog = json.loads(assets_path.read_text(encoding="utf-8"))
    by_id = {seg["id"]: seg for seg in catalog["roadSegments"]}

    assert len(CORRIDOR_SEGMENTS) == len(by_id)
    for seg in CORRIDOR_SEGMENTS:
        cat_seg = by_id[seg["id"]]
        assert seg["capacity"] == cat_seg["capacityVehPerHour"]
        assert seg["speedLimit"] == float(cat_seg["speedLimitKmh"])
        assert seg["freeFlowSpeed"] == float(cat_seg["freeFlowSpeedKmh"])
        assert seg["lanes"] == int(cat_seg["laneCount"])


@pytest.mark.asyncio
async def test_telemetry_streamer_supports_custom_study_area_tick():
    """Verify BUG-87: telemetry_streamer simulates entities belonging to an onboarded custom study_area_id."""
    import uuid

    sa_id = f"urn:ngsi-ld:StudyArea:STREAM:{uuid.uuid4().hex[:8]}"
    topo_id = f"topo-{uuid.uuid4().hex[:8]}"
    seg_id = f"{sa_id}:SEG-WEST-01"
    bld_id = f"{sa_id}:BLD-DEPOT-01"
    custom_geo = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "id": seg_id,
                "properties": {"layer": "roads", "lanes": 2, "speedLimitKmh": 40, "lengthMeters": 350},
                "geometry": {"type": "LineString", "coordinates": [[72.81, 19.08], [72.82, 19.08]]},
            },
            {
                "type": "Feature",
                "id": bld_id,
                "properties": {"layer": "buildings", "contractDemandKw": 1500.0},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[72.812, 19.081], [72.813, 19.081], [72.813, 19.082], [72.812, 19.082], [72.812, 19.081]]],
                },
            },
        ],
    }

    async with persistence_manager.session_factory() as session:
        await session.execute(
            text(
                "INSERT INTO study_areas (id, name, city, state, country, boundary_version, crs) "
                "VALUES (:id, :name, 'TestCity', 'TestState', 'IN', '1.0', 'EPSG:4326')"
            ),
            {"id": sa_id, "name": "Stream Custom Corridor"},
        )
        await session.execute(
            text(
                "INSERT INTO study_area_topologies "
                "(id, study_area_id, version, network_geojson, intersections_count, road_segments_count, "
                "is_verified, center_latitude, center_longitude, timezone, status) "
                "VALUES (:id, :sa_id, '1.0', :geo, 0, 1, 1, 19.08, 72.815, 'UTC', 'ACTIVE')"
            ),
            {"id": topo_id, "sa_id": sa_id, "geo": json.dumps(custom_geo)},
        )
        await session.commit()

    try:
        res = await telemetry_streamer.tick_once(study_area_id=sa_id)
        assert res["status"] == "TICK_SUCCESS"
        assert res["studyAreaId"] == sa_id
        assert res["segmentsUpdated"] == 1

        async with persistence_manager.session_factory() as session:
            obs_count = (
                await session.execute(
                    text("SELECT COUNT(*) FROM traffic_observations WHERE segment_id = :sid"),
                    {"sid": seg_id},
                )
            ).scalar()
            assert (obs_count or 0) >= 1
    finally:
        async with persistence_manager.session_factory() as session:
            await session.execute(text("DELETE FROM traffic_observations WHERE segment_id = :sid"), {"sid": seg_id})
            await session.execute(text("DELETE FROM segment_los_history WHERE segment_id = :sid"), {"sid": seg_id})
            await session.execute(text("DELETE FROM energy_observations WHERE building_id = :bid"), {"bid": bld_id})
            await session.execute(
                text("DELETE FROM environment_observations WHERE station_id LIKE :pat"),
                {"pat": f"%{sa_id}%"},
            )
            await session.execute(
                text("DELETE FROM entity_current_state WHERE entity_id IN (:sid, :bid)"),
                {"sid": seg_id, "bid": bld_id},
            )
            await session.execute(text("DELETE FROM study_area_topologies WHERE study_area_id = :sa_id"), {"sa_id": sa_id})
            await session.execute(text("DELETE FROM study_areas WHERE id = :sa_id"), {"sa_id": sa_id})
            await session.commit()


