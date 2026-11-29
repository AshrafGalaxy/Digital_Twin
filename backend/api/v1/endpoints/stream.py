"""
stream.py

WebSocket connection manager and streaming endpoint for real-time state events.
"""

import asyncio
import json
import logging
from datetime import datetime, timezone, timedelta
from pydantic import BaseModel, Field
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy import text

from backend.api.v1.endpoints.auth import get_current_authenticated_officer
from backend.core.database import AsyncSessionLocal

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stream", tags=["Streaming"])

class ReplayControlRequest(BaseModel):
    action: str = Field(..., description="Action: 'play', 'pause', 'seek', 'speed', 'jump_to_live'")
    minutes_ago: Optional[int] = Field(None, ge=0, le=720, description="Minutes in past (0 to 720)")
    speed: Optional[float] = Field(None, ge=1.0, le=10.0, description="Playback speed multiplier (1, 2, 5, 10)")

class ReplayStatusResponse(BaseModel):
    isPlaying: bool
    minutesAgo: int
    speed: float
    targetTime: str
    sourceMode: str

class StreamerControlRequest(BaseModel):
    action: str = Field(..., description="Action: 'start', 'stop', 'pause', 'resume', 'tick_once', 'set_interval'")
    interval_sec: Optional[float] = Field(None, ge=1.0, le=60.0, description="Tick interval in seconds")

class StreamerStatusResponse(BaseModel):
    isRunning: bool
    isPaused: bool
    ticksCount: int
    intervalSec: float
    lastTickAt: Optional[str]
    sourceMode: str

class ReplaySessionManager:
    """Manages active historical corridor replay playback session backed by database persistence."""

    def __init__(self, session_id: str = "default"):
        self.session_id: str = session_id

    @staticmethod
    def _build_status_payload(is_playing: bool, minutes_ago: int, speed: float) -> Dict[str, Any]:
        now_utc = datetime.now(timezone.utc)
        target_dt = now_utc - timedelta(minutes=minutes_ago)
        source_mode = "REPLAY" if minutes_ago > 0 else "SIMULATION"
        return {
            "isPlaying": is_playing,
            "minutesAgo": minutes_ago,
            "speed": speed,
            "targetTime": target_dt.isoformat(),
            "sourceMode": source_mode,
        }

    async def get_status(self) -> Dict[str, Any]:
        is_playing = False
        minutes_ago = 0
        speed = 1.0
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                text(
                    "SELECT is_playing, minutes_ago, speed "
                    "FROM replay_sessions WHERE session_id = :sid"
                ),
                {"sid": self.session_id},
            )
            row = res.fetchone()
            if row is not None:
                is_playing = bool(row[0])
                minutes_ago = int(row[1])
                speed = float(row[2])
        return self._build_status_payload(is_playing, minutes_ago, speed)

    async def execute_action(self, req: ReplayControlRequest) -> Dict[str, Any]:
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                text(
                    "SELECT is_playing, minutes_ago, speed "
                    "FROM replay_sessions WHERE session_id = :sid"
                ),
                {"sid": self.session_id},
            )
            row = res.fetchone()
            is_playing = bool(row[0]) if row is not None else False
            minutes_ago = int(row[1]) if row is not None else 0
            speed = float(row[2]) if row is not None else 1.0

            action = req.action.lower()
            if action == "play":
                is_playing = True
            elif action == "pause":
                is_playing = False
            elif action == "seek" and req.minutes_ago is not None:
                minutes_ago = int(req.minutes_ago)
            elif action == "speed" and req.speed is not None:
                speed = float(req.speed)
            elif action in ("jump_to_live", "live"):
                minutes_ago = 0
                is_playing = False

            source_mode = "REPLAY" if minutes_ago > 0 else "SIMULATION"
            now_utc = datetime.now(timezone.utc)

            await session.execute(
                text(
                    """
                    INSERT INTO replay_sessions (
                        session_id, is_playing, minutes_ago, speed, source_mode, updated_at
                    ) VALUES (
                        :sid, :is_playing, :minutes_ago, :speed, :source_mode, :updated_at
                    )
                    ON CONFLICT (session_id) DO UPDATE SET
                        is_playing = EXCLUDED.is_playing,
                        minutes_ago = EXCLUDED.minutes_ago,
                        speed = EXCLUDED.speed,
                        source_mode = EXCLUDED.source_mode,
                        updated_at = EXCLUDED.updated_at
                    """
                ),
                {
                    "sid": self.session_id,
                    "is_playing": is_playing,
                    "minutes_ago": minutes_ago,
                    "speed": speed,
                    "source_mode": source_mode,
                    "updated_at": now_utc,
                },
            )
            await session.commit()

        return self._build_status_payload(is_playing, minutes_ago, speed)

replay_session = ReplaySessionManager()

class ConnectionManager:
    """
    Manages active WebSocket connections with per-socket serialization locks
    and non-blocking parallel broadcast to prevent ASGI write-race dropouts.
    """
    def __init__(self):
        self.active_connections: List[WebSocket] = []
        self._locks: Dict[WebSocket, asyncio.Lock] = {}

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)
        self._locks[websocket] = asyncio.Lock()
        logger.info("New WebSocket client connected. Total active: %d", len(self.active_connections))

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)
            self._locks.pop(websocket, None)
            logger.info("WebSocket client disconnected. Total active: %d", len(self.active_connections))

    async def _safe_send(self, websocket: WebSocket, message_json: str) -> bool:
        lock = self._locks.get(websocket)
        if lock is None:
            return False
        try:
            async with lock:
                await websocket.send_text(message_json)
            return True
        except (WebSocketDisconnect, RuntimeError):
            return False
        except Exception as exc:
            logger.debug("Failed sending to client: %s", exc)
            return False

    async def broadcast(self, message: Dict[str, Any]):
        if not self.active_connections:
            return
        message_json = json.dumps(message)
        current_conns = list(self.active_connections)
        tasks = [self._safe_send(conn, message_json) for conn in current_conns]
        results = await asyncio.gather(*tasks, return_exceptions=True)

        for conn, success in zip(current_conns, results):
            if success is not True:
                self.disconnect(conn)

manager = ConnectionManager()

@router.get("/replay/status", response_model=ReplayStatusResponse)
async def get_replay_status():
    """Returns the current historical corridor replay session status."""
    return await replay_session.get_status()

@router.post("/replay/control", response_model=ReplayStatusResponse)
async def control_replay_stream(
    req: ReplayControlRequest,
    _officer: Dict[str, Any] = Depends(get_current_authenticated_officer),
):
    """
    Controls the digital twin historical corridor replay state.
    Broadcasts the state change to all active WebSocket clients.
    """
    status = await replay_session.execute_action(req)
    # Broadcast event to connected dashboards
    await manager.broadcast({
        "eventType": "REPLAY_STATE_CHANGED",
        "payload": status
    })
    return status

@router.get("/simulator/status", response_model=StreamerStatusResponse)
async def get_simulator_status():
    """Returns the operational status of the embedded in-process corridor telemetry streamer."""
    from backend.ingestion.telemetry_streamer import telemetry_streamer
    return telemetry_streamer.get_status()

@router.post("/simulator/control", response_model=StreamerStatusResponse)
async def control_simulator_stream(
    req: StreamerControlRequest,
    _officer: Dict[str, Any] = Depends(get_current_authenticated_officer),
):
    """
    Controls the embedded in-process corridor telemetry streamer.
    Supports starting, stopping, pausing, resuming, triggering single tick, or setting tick interval.
    """
    from backend.ingestion.telemetry_streamer import telemetry_streamer
    action = req.action.lower()
    if action == "start":
        telemetry_streamer.start(broadcast_callback=manager.broadcast)
    elif action == "stop":
        telemetry_streamer.stop()
    elif action == "pause":
        telemetry_streamer.pause()
    elif action == "resume":
        telemetry_streamer.resume()
    elif action == "tick_once":
        await telemetry_streamer.tick_once()
    elif action == "set_interval" and req.interval_sec is not None:
        telemetry_streamer.set_interval(req.interval_sec)

    status = telemetry_streamer.get_status()
    await manager.broadcast({
        "eventType": "STREAMER_STATE_CHANGED",
        "payload": status
    })
    return status

@router.websocket("/state")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        # Send initial welcome confirmation
        await websocket.send_text(json.dumps({
            "eventType": "CONNECTION_ESTABLISHED",
            "message": "Connected to Digital Twin real-time state stream"
        }))
        while True:
            # Keep connection alive; clients can send heartbeat pings
            data = await websocket.receive_text()
            clean_data = data.strip().lower()
            if clean_data in ("ping", '{"type":"ping"}', '{"action":"ping"}'):
                await websocket.send_text(json.dumps({
                    "eventType": "PONG",
                    "timestamp": datetime.now(timezone.utc).isoformat()
                }))
    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception as exc:
        logger.info("WebSocket client closed session: %s", exc)
        manager.disconnect(websocket)

