"""
Verification suite for Issue #63 (ENH-07):
Database-backed replay playback persistence across restarts and multiple workers.
"""

import asyncio
from sqlalchemy import text

from backend.api.v1.endpoints.stream import ReplayControlRequest, ReplaySessionManager
from backend.core.database import AsyncSessionLocal
from backend.core.schema_migrator import init_db_schema


def _run(coro):
    return asyncio.run(coro)


async def _cleanup_session(session_id: str) -> None:
    await init_db_schema()
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("DELETE FROM replay_sessions WHERE session_id = :sid"),
            {"sid": session_id},
        )
        await session.commit()


def test_replay_session_persists_across_process_restart() -> None:
    """After a simulated process restart, a new ReplaySessionManager reads the stored position."""
    sid = "test_enh07_restart"
    _run(_cleanup_session(sid))
    try:
        before_worker = ReplaySessionManager(session_id=sid)
        _run(before_worker.execute_action(ReplayControlRequest(action="seek", minutes_ago=145)))
        _run(before_worker.execute_action(ReplayControlRequest(action="speed", speed=5.0)))
        _run(before_worker.execute_action(ReplayControlRequest(action="play")))

        # Simulate process restart with a fresh ReplaySessionManager instance
        restarted_worker = ReplaySessionManager(session_id=sid)
        status = _run(restarted_worker.get_status())
        assert status["isPlaying"] is True
        assert status["minutesAgo"] == 145
        assert status["speed"] == 5.0
        assert status["sourceMode"] == "REPLAY"
    finally:
        _run(_cleanup_session(sid))


def test_two_workers_read_identical_replay_state_without_mutating_observed_state() -> None:
    """Two worker readers see identical minutesAgo and speed, tagged REPLAY, without touching entity_current_state."""
    sid = "test_enh07_two_workers"
    _run(_cleanup_session(sid))
    try:
        async def _entity_count() -> int:
            async with AsyncSessionLocal() as session:
                res = await session.execute(text("SELECT COUNT(*) FROM entity_current_state"))
                return int(res.scalar() or 0)

        async def _stored_source_mode() -> str:
            async with AsyncSessionLocal() as session:
                res = await session.execute(
                    text("SELECT source_mode FROM replay_sessions WHERE session_id = :sid"),
                    {"sid": sid},
                )
                row = res.fetchone()
                return str(row[0]) if row is not None else ""

        count_before = _run(_entity_count())

        worker_1 = ReplaySessionManager(session_id=sid)
        worker_2 = ReplaySessionManager(session_id=sid)

        _run(worker_1.execute_action(ReplayControlRequest(action="seek", minutes_ago=90)))
        _run(worker_1.execute_action(ReplayControlRequest(action="speed", speed=2.0)))

        status_1 = _run(worker_1.get_status())
        status_2 = _run(worker_2.get_status())

        assert status_1["minutesAgo"] == 90
        assert status_2["minutesAgo"] == 90
        assert status_1["speed"] == 2.0
        assert status_2["speed"] == 2.0
        assert status_2["sourceMode"] == "REPLAY"
        assert _run(_stored_source_mode()) == "REPLAY"
        assert _run(_entity_count()) == count_before
    finally:
        _run(_cleanup_session(sid))
