"""
spat_adapter.py

Real-Time Signal Phase and Timing (SPaT) Controller Ingestion Adapter (TASK-08).
Parses high-frequency NTCIP 1202 and SAE J2735 signal state frames (1 to 10 Hz),
tracks active phase aspects and countdown timers, enforces freshness SLAs,
and archives phase transition history with strict state separation.
"""

from datetime import datetime, timezone
from enum import Enum
import json
import logging
import sqlite3
import threading
from typing import Any, Dict, List, Optional, Tuple
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import create_engine, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.config import settings
from backend.core.constants import SourceMode
from backend.core.database import persistence_manager

logger = logging.getLogger("digital_twin.services.spat_adapter")


class SignalColor(str, Enum):
    RED = "RED"
    YELLOW = "YELLOW"
    GREEN = "GREEN"
    FLASHING_YELLOW = "FLASHING_YELLOW"


class ControllerMode(str, Enum):
    PRETIMED = "PRETIMED"
    ACTUATED = "ACTUATED"
    COORDINATED = "COORDINATED"
    MANUAL = "MANUAL"
    EMERGENCY_PREEMPT = "EMERGENCY_PREEMPT"


class PhaseMovement(BaseModel):
    phase_id: int
    approach_id: str
    phase_name: str
    min_green_sec: float = 15.0
    allocated_green_sec: float = 25.0
    yellow_sec: float = 3.0
    all_red_sec: float = 2.0
    protected_turn: bool = True

    @property
    def total_stage_duration_sec(self) -> float:
        return self.allocated_green_sec + self.yellow_sec + self.all_red_sec


class SPaTPacket(BaseModel):
    """
    Validated inbound NTCIP 1202 / SAE J2735 normalized frame.
    """
    intersection_id: str = Field(..., description="Target intersection identifier or URN")
    timestamp: str = Field(..., description="Observation timestamp in ISO-8601 format")
    cycle_length_sec: int = Field(90, ge=40, le=240, description="Cycle time in seconds")
    elapsed_cycle_sec: float = Field(0.0, ge=0.0, description="Elapsed seconds within cycle")
    active_phase: int = Field(..., ge=1, le=8, description="Active signal phase ring (1-8)")
    active_phase_name: str = Field(..., description="Semantic approach name")
    phase_color: SignalColor = Field(..., description="Active aspect color")
    time_to_next_phase_sec: float = Field(..., ge=0.0, description="Remaining seconds in stage")
    preempt_status: str = Field("NONE", description="Emergency preemption status")
    controller_mode: ControllerMode = Field(ControllerMode.ACTUATED, description="Operating mode")
    provenance: Dict[str, Any] = Field(default_factory=dict, description="Metadata provenance")

    @field_validator("timestamp")
    @classmethod
    def validate_timestamp_format(cls, v: str) -> str:
        try:
            # Validate ISO format compatibility
            dt = datetime.fromisoformat(v.replace("Z", "+00:00"))
            return dt.isoformat()
        except Exception:
            raise ValueError("Timestamp must be valid ISO-8601 string.")


class IntersectionSPaTState:
    """
    In-memory representation of an intersection real-time SPaT state.
    """
    def __init__(
        self,
        intersection_id: str,
        intersection_name: str,
        cycle_length_sec: int = 90,
        active_phase: int = 1,
        active_phase_name: str = "Major Arterial EB Through",
        phase_color: SignalColor = SignalColor.GREEN,
        time_to_next_phase_sec: float = 20.0,
        elapsed_cycle_sec: float = 0.0,
        controller_mode: ControllerMode = ControllerMode.ACTUATED,
        source_mode: str = "REPLAY",
        observed_at: Optional[str] = None
    ):
        self.intersection_id = intersection_id
        self.intersection_name = intersection_name
        self.cycle_length_sec = cycle_length_sec
        self.active_phase = active_phase
        self.active_phase_name = active_phase_name
        self.phase_color = phase_color
        self.time_to_next_phase_sec = time_to_next_phase_sec
        self.elapsed_cycle_sec = elapsed_cycle_sec
        self.controller_mode = controller_mode
        self.source_mode = source_mode
        self.observed_at = observed_at or datetime.now(timezone.utc).isoformat()
        self.last_heartbeat = datetime.now(timezone.utc)
        self.current_phase_start_time = datetime.now(timezone.utc)
        self._packet_received: bool = False

    def evaluate_freshness(self, now: Optional[datetime] = None) -> Tuple[str, float]:
        """
        Evaluates SLA freshness threshold:
        latency <= 3.0s -> VALID
        3.0s < latency <= 10.0s -> STALE
        latency > 10.0s -> DISCONNECTED
        """
        curr = now or datetime.now(timezone.utc)
        latency_sec = max(0.0, (curr - self.last_heartbeat).total_seconds())
        if latency_sec <= 3.0:
            status = "VALID"
        elif latency_sec <= 10.0:
            status = "STALE"
        else:
            status = "DISCONNECTED"
        return status, latency_sec

    def to_dict(self, now: Optional[datetime] = None) -> Dict[str, Any]:
        freshness_status, latency_sec = self.evaluate_freshness(now)
        effective_source_mode = self.source_mode
        if freshness_status == "STALE":
            effective_source_mode = "STALE"

        return {
            "intersectionId": self.intersection_id,
            "intersectionName": self.intersection_name,
            "activePhase": self.active_phase,
            "activePhaseName": self.active_phase_name,
            "phaseColor": self.phase_color.value if isinstance(self.phase_color, SignalColor) else str(self.phase_color),
            "timeToNextPhaseSec": round(self.time_to_next_phase_sec, 1),
            "cycleLengthSec": self.cycle_length_sec,
            "elapsedCycleSec": round(self.elapsed_cycle_sec, 1),
            "controllerMode": self.controller_mode.value if isinstance(self.controller_mode, ControllerMode) else str(self.controller_mode),
            "freshnessStatus": freshness_status,
            "freshnessSeconds": round(latency_sec, 2),
            "observedAt": self.observed_at,
            "sourceMode": effective_source_mode,
            "provenance": {
                "sourceMode": effective_source_mode,
                "protocol": "SAE_J2735_SPAT",
                "qualityStatus": freshness_status,
                "freshnessThresholdSec": 3.0,
                "disconnectThresholdSec": 10.0
            }
        }


# Canonical phase movement definitions for reference intersections (sum = 90s consistent with controller defaults)
CANONICAL_INTERSECTION_PHASES: Dict[str, List[PhaseMovement]] = {
    "urn:ngsi-ld:Intersection:PUNE:INT-VN-01": [
        PhaseMovement(phase_id=1, approach_id="APP-NR-EB", phase_name="Nagar Road EB Through + Right", min_green_sec=20.0, allocated_green_sec=25.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
        PhaseMovement(phase_id=2, approach_id="APP-NR-WB", phase_name="Nagar Road WB Through", min_green_sec=20.0, allocated_green_sec=25.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=False),
        PhaseMovement(phase_id=3, approach_id="APP-VN-SB", phase_name="Viman Nagar Southbound Approach", min_green_sec=10.0, allocated_green_sec=10.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
        PhaseMovement(phase_id=4, approach_id="APP-VN-NB", phase_name="Clover Park Northbound Approach", min_green_sec=10.0, allocated_green_sec=10.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
    ],
    "urn:ngsi-ld:Intersection:PUNE:INT-SN-01": [
        PhaseMovement(phase_id=1, approach_id="APP-SN-EB", phase_name="Nagar Road EB Approach to Somnath", min_green_sec=20.0, allocated_green_sec=25.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
        PhaseMovement(phase_id=2, approach_id="APP-SN-WB", phase_name="Nagar Road WB Approach from Somnath", min_green_sec=20.0, allocated_green_sec=25.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=False),
        PhaseMovement(phase_id=3, approach_id="APP-SN-NB", phase_name="Somnath Nagar Northbound Approach", min_green_sec=10.0, allocated_green_sec=10.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
        PhaseMovement(phase_id=4, approach_id="APP-SN-SB", phase_name="Somnath Nagar Southbound Approach", min_green_sec=10.0, allocated_green_sec=10.0, yellow_sec=3.0, all_red_sec=2.0, protected_turn=True),
    ]
}

REGISTERED_SIGNAL_IDS = frozenset(CANONICAL_INTERSECTION_PHASES)

REGISTERED_INTERSECTION_ALIASES: Dict[str, str] = {
    "urn:ngsi-ld:Intersection:PUNE:INT-VN-01": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
    "urn:ngsi-ld:Intersection:PUNE:VN-01": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
    "INT-VN-01": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
    "VN-01": "urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
    "urn:ngsi-ld:Intersection:PUNE:INT-SN-01": "urn:ngsi-ld:Intersection:PUNE:INT-SN-01",
    "urn:ngsi-ld:Intersection:PUNE:SN-01": "urn:ngsi-ld:Intersection:PUNE:INT-SN-01",
    "INT-SN-01": "urn:ngsi-ld:Intersection:PUNE:INT-SN-01",
    "SN-01": "urn:ngsi-ld:Intersection:PUNE:INT-SN-01",
}


def _lookup_db_intersection(identifier: Optional[str]) -> Optional[Dict[str, Any]]:
    """
    Looks up a registered intersection in the intersections table using exact ID
    or exact trailing URN segment match (never partial substring matching).
    """
    if not identifier or not isinstance(identifier, str):
        return None
    cleaned = identifier.strip()
    if not cleaned:
        return None

    try:
        rows: List[Tuple[Any, ...]] = []
        use_sqlite = (
            persistence_manager._active_backend == "sqlite"
            or settings.DATABASE_BACKEND.strip().lower() == "sqlite"
        )
        if use_sqlite:
            db_path = settings.resolved_sqlite_path
            if not db_path.exists():
                return None
            with sqlite3.connect(str(db_path), timeout=5.0) as conn:
                rows = conn.execute(
                    "SELECT id, study_area_id, name, control_type, cycle_time_sec, phases_count FROM intersections"
                ).fetchall()
        else:
            engine = create_engine(settings.sync_database_url, pool_pre_ping=True)
            try:
                with engine.connect() as conn:
                    rows = [
                        tuple(r)
                        for r in conn.execute(
                            text("SELECT id, study_area_id, name, control_type, cycle_time_sec, phases_count FROM intersections")
                        ).fetchall()
                    ]
            finally:
                engine.dispose()

        exact_match: Optional[Dict[str, Any]] = None
        tail_match: Optional[Dict[str, Any]] = None
        for row in rows:
            row_id = str(row[0])
            meta = {
                "id": row_id,
                "study_area_id": str(row[1]) if row[1] is not None else None,
                "name": str(row[2]) if row[2] is not None else row_id,
                "control_type": str(row[3] or "SIGNALIZED"),
                "cycle_time_sec": int(row[4]) if row[4] is not None else 90,
                "phases_count": int(row[5]) if row[5] is not None else 4,
            }
            if row_id == cleaned:
                exact_match = meta
                break
            if ":" in row_id and row_id.split(":")[-1] == cleaned and tail_match is None:
                tail_match = meta
        return exact_match or tail_match
    except Exception as db_err:
        logger.debug("DB intersection lookup notice for '%s': %s", cleaned, db_err)
        return None


def _build_phases_for_intersection(
    canonical_id: str,
    cycle_length_sec: int = 90,
    phases_count: int = 4,
) -> List[PhaseMovement]:
    """
    Returns canonical phases for reference junctions or builds balanced signal
    stages whose durations sum identically to cycle_length_sec for DB intersections.
    """
    canonical_phases = CANONICAL_INTERSECTION_PHASES.get(canonical_id)
    if canonical_phases:
        return canonical_phases

    bounded_cycle = max(40, min(240, int(cycle_length_sec)))
    bounded_phases = max(2, min(8, int(phases_count)))
    clearance_per_phase = 5.0  # 3.0s yellow + 2.0s all-red
    total_clearance = clearance_per_phase * bounded_phases
    if total_clearance + (bounded_phases * 5.0) > bounded_cycle:
        bounded_phases = max(2, min(bounded_phases, bounded_cycle // 12))
        total_clearance = clearance_per_phase * bounded_phases

    total_green = max(bounded_phases * 5, int(round(bounded_cycle - total_clearance)))
    base_green, remainder = divmod(total_green, bounded_phases)
    movements: List[PhaseMovement] = []
    for idx in range(bounded_phases):
        g_sec = float(base_green + (1 if idx < remainder else 0))
        movements.append(
            PhaseMovement(
                phase_id=idx + 1,
                approach_id=f"APP-PHASE-{idx + 1}",
                phase_name=f"Signal Phase {idx + 1}",
                min_green_sec=min(15.0, g_sec),
                allocated_green_sec=g_sec,
                yellow_sec=3.0,
                all_red_sec=2.0,
                protected_turn=(idx % 2 == 0),
            )
        )
    return movements


def _persist_synthetic_transition(
    intersection_id: str,
    phase_id: int,
    phase_name: str,
    color: str,
    duration_sec: float,
    start_time_iso: str,
    end_time_iso: str,
    source_mode: str,
) -> None:
    """Persists completed synthetic phase interval into signal_phase_history without blocking."""
    try:
        use_sqlite = (
            persistence_manager._active_backend == "sqlite"
            or settings.DATABASE_BACKEND.strip().lower() == "sqlite"
        )
        if use_sqlite:
            db_path = settings.resolved_sqlite_path
            if not db_path.exists():
                return
            with sqlite3.connect(str(db_path), timeout=5.0) as conn:
                conn.execute(
                    """
                    INSERT INTO signal_phase_history (
                        intersection_id, phase_id, phase_name, color,
                        duration_sec, start_time, end_time, source_mode, quality_status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'VALID')
                    """,
                    (
                        intersection_id,
                        phase_id,
                        phase_name,
                        color,
                        round(max(0.5, float(duration_sec)), 2),
                        start_time_iso,
                        end_time_iso,
                        source_mode,
                    ),
                )
                conn.commit()
        else:
            engine = create_engine(settings.sync_database_url, pool_pre_ping=True)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            """
                            INSERT INTO signal_phase_history (
                                intersection_id, phase_id, phase_name, color,
                                duration_sec, start_time, end_time, source_mode, quality_status
                            ) VALUES (
                                :intersection_id, :phase_id, :phase_name, :color,
                                :duration_sec, :start_time, :end_time, :source_mode, 'VALID'
                            )
                            """
                        ),
                        {
                            "intersection_id": intersection_id,
                            "phase_id": phase_id,
                            "phase_name": phase_name,
                            "color": color,
                            "duration_sec": round(max(0.5, float(duration_sec)), 2),
                            "start_time": start_time_iso,
                            "end_time": end_time_iso,
                            "source_mode": source_mode,
                        },
                    )
            finally:
                engine.dispose()
    except Exception as db_err:
        logger.debug("Could not persist synthetic SPaT transition for '%s': %s", intersection_id, db_err)


def resolve_intersection_id(identifier: Optional[str]) -> Optional[str]:
    """
    Resolves an intersection identifier against registered canonical URNs, aliases,
    or exact database intersections records. Rejects partial substring or unknown IDs.
    """
    if not identifier or not isinstance(identifier, str):
        return None
    cleaned = identifier.strip()
    if cleaned in REGISTERED_INTERSECTION_ALIASES:
        return REGISTERED_INTERSECTION_ALIASES[cleaned]
    db_meta = _lookup_db_intersection(cleaned)
    if db_meta is not None:
        return str(db_meta["id"])
    return None


def resolve_spat_source_mode(claimed_mode: Optional[str], intersection_id: str) -> str:
    """
    A missing claim is never LIVE. LIVE is stored only for a registered controller.
    Any other claim follows the stream mode, which is SIMULATION or REPLAY.
    """
    canonical_id = resolve_intersection_id(intersection_id) or intersection_id
    is_registered = (canonical_id in REGISTERED_SIGNAL_IDS) or (_lookup_db_intersection(canonical_id) is not None)
    claimed = (claimed_mode or "").strip().upper()
    if claimed == SourceMode.LIVE.value and is_registered:
        return SourceMode.LIVE.value
    if claimed in (SourceMode.SIMULATION.value, SourceMode.REPLAY.value):
        return claimed
    stream_mode = str(getattr(settings, "TELEMETRY_STREAMER_MODE", SourceMode.SIMULATION.value)).strip().upper()
    if stream_mode in (SourceMode.SIMULATION.value, SourceMode.REPLAY.value):
        return stream_mode
    return SourceMode.SIMULATION.value


class SPaTAdapter:
    """
    Core SPaT Controller Ingestion and Normalization Engine.
    Manages in-memory state, transition detection, freshness SLA,
    database history persistence, and simulation tick generators.
    """
    def __init__(self):
        self._lock = threading.Lock()
        self._states: Dict[str, IntersectionSPaTState] = {}
        self._init_default_states()

    def _init_default_states(self):
        with self._lock:
            # Seed default intersections
            self._states["urn:ngsi-ld:Intersection:PUNE:INT-VN-01"] = IntersectionSPaTState(
                intersection_id="urn:ngsi-ld:Intersection:PUNE:INT-VN-01",
                intersection_name="Viman Nagar Chowk",
                cycle_length_sec=90,
                active_phase=1,
                active_phase_name="Nagar Road EB Through + Right",
                phase_color=SignalColor.GREEN,
                time_to_next_phase_sec=25.0,
                elapsed_cycle_sec=5.0,
                controller_mode=ControllerMode.ACTUATED,
                source_mode="SIMULATION"
            )
            self._states["urn:ngsi-ld:Intersection:PUNE:INT-SN-01"] = IntersectionSPaTState(
                intersection_id="urn:ngsi-ld:Intersection:PUNE:INT-SN-01",
                intersection_name="Somnath Nagar Chowk",
                cycle_length_sec=90,
                active_phase=2,
                active_phase_name="Nagar Road WB Approach from Somnath",
                phase_color=SignalColor.GREEN,
                time_to_next_phase_sec=18.0,
                elapsed_cycle_sec=35.0,
                controller_mode=ControllerMode.ACTUATED,
                source_mode="SIMULATION"
            )

    def get_current_spat(self, intersection_id: str, now: Optional[datetime] = None) -> Optional[IntersectionSPaTState]:
        """
        Retrieves the current SPaT state for an intersection, resolving strictly by exact ID,
        registered alias, or DB intersections record. Returns None if unregistered.
        """
        canonical_id = resolve_intersection_id(intersection_id)
        if not canonical_id:
            return None

        db_meta = _lookup_db_intersection(canonical_id)
        with self._lock:
            state = self._states.get(canonical_id)
            if not state:
                if canonical_id == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01":
                    default_name = "Viman Nagar Chowk"
                elif canonical_id == "urn:ngsi-ld:Intersection:PUNE:INT-SN-01":
                    default_name = "Somnath Nagar Chowk"
                else:
                    default_name = str(db_meta["name"]) if db_meta else f"Signal Controller {canonical_id.split(':')[-1]}"
                cycle_len = int(db_meta["cycle_time_sec"]) if db_meta else 90
                phases_cnt = int(db_meta["phases_count"]) if db_meta else 4
                phases = _build_phases_for_intersection(canonical_id, cycle_length_sec=cycle_len, phases_count=phases_cnt)
                state = IntersectionSPaTState(
                    intersection_id=canonical_id,
                    intersection_name=default_name,
                    cycle_length_sec=int(sum(p.total_stage_duration_sec for p in phases)),
                    active_phase=phases[0].phase_id,
                    active_phase_name=phases[0].phase_name,
                    phase_color=SignalColor.GREEN,
                    time_to_next_phase_sec=phases[0].allocated_green_sec,
                    source_mode="SIMULATION",
                )
                self._states[canonical_id] = state
            return state

    async def ingest_packet(
        self,
        raw_payload: Dict[str, Any],
        session: Optional[AsyncSession] = None
    ) -> IntersectionSPaTState:
        """
        Normalizes and ingests a raw SPaT packet.
        Validates schema, checks phase transitions, archives to signal_phase_history,
        and updates in-memory live state and entity_current_state.
        """
        packet = SPaTPacket(**raw_payload)
        now_dt = datetime.now(timezone.utc)
        parsed_obs_dt = datetime.fromisoformat(packet.timestamp.replace("Z", "+00:00"))

        with self._lock:
            current_state = self._states.get(packet.intersection_id)
            if not current_state:
                if len(self._states) >= 100:
                    evictable = [k for k in self._states if k not in CANONICAL_INTERSECTION_PHASES]
                    if evictable:
                        del self._states[evictable[0]]
                    else:
                        raise ValueError("SPaT state capacity limit reached (max 100)")
                current_state = IntersectionSPaTState(
                    intersection_id=packet.intersection_id,
                    intersection_name=f"Intersection {packet.intersection_id}",
                    cycle_length_sec=packet.cycle_length_sec
                )
                self._states[packet.intersection_id] = current_state

            is_first_packet = not getattr(current_state, "_packet_received", False)
            current_state._packet_received = True

            # Detect phase transition only after initial packet calibration
            phase_transitioned = not is_first_packet and (
                current_state.active_phase != packet.active_phase or
                current_state.phase_color != packet.phase_color
            )

            prev_phase = current_state.active_phase
            prev_phase_name = current_state.active_phase_name
            prev_color = current_state.phase_color
            prev_start = current_state.current_phase_start_time

            # Update state attributes
            current_state.cycle_length_sec = packet.cycle_length_sec
            current_state.elapsed_cycle_sec = packet.elapsed_cycle_sec
            current_state.active_phase = packet.active_phase
            current_state.active_phase_name = packet.active_phase_name
            current_state.phase_color = packet.phase_color
            current_state.time_to_next_phase_sec = packet.time_to_next_phase_sec
            current_state.controller_mode = packet.controller_mode
            claimed_mode = packet.provenance.get("sourceMode") if packet.provenance else None
            current_state.source_mode = resolve_spat_source_mode(claimed_mode, packet.intersection_id)
            current_state.observed_at = packet.timestamp
            current_state.last_heartbeat = now_dt

            if phase_transitioned or is_first_packet:
                current_state.current_phase_start_time = parsed_obs_dt

        # The opening frame is stored. A later change stores the phase that just ended.
        if session is not None and (is_first_packet or phase_transitioned):
            if is_first_packet:
                hist_phase_id = packet.active_phase
                hist_phase_name = packet.active_phase_name
                hist_color = packet.phase_color.value if isinstance(packet.phase_color, SignalColor) else str(packet.phase_color)
                hist_duration = 0.0
                hist_start = parsed_obs_dt.isoformat()
                hist_end = parsed_obs_dt.isoformat()
            else:
                hist_phase_id = prev_phase
                hist_phase_name = prev_phase_name
                hist_color = prev_color.value if isinstance(prev_color, SignalColor) else str(prev_color)
                hist_duration = round(max(0.5, (parsed_obs_dt - prev_start).total_seconds()), 2)
                hist_start = prev_start.isoformat()
                hist_end = parsed_obs_dt.isoformat()
            try:
                hist_stmt = text("""
                    INSERT INTO signal_phase_history (
                        intersection_id, phase_id, phase_name, color,
                        duration_sec, start_time, end_time, source_mode, quality_status
                    ) VALUES (
                        :intersection_id, :phase_id, :phase_name, :color,
                        :duration_sec, :start_time, :end_time, :source_mode, 'VALID'
                    )
                """)
                await session.execute(hist_stmt, {
                    "intersection_id": packet.intersection_id,
                    "phase_id": hist_phase_id,
                    "phase_name": hist_phase_name,
                    "color": hist_color,
                    "duration_sec": hist_duration,
                    "start_time": hist_start,
                    "end_time": hist_end,
                    "source_mode": current_state.source_mode
                })

                # Update entity_current_state for the intersection (Invariant 2: SIMULATION cannot overwrite LIVE/REPLAY)
                upsert_entity = text("""
                    INSERT INTO entity_current_state (
                        entity_id, entity_type, source_mode, observed_at,
                        updated_at, metrics, quality_status, freshness_seconds
                    ) VALUES (
                        :entity_id, 'TrafficSignal', :source_mode, :observed_at,
                        :updated_at, :metrics, 'VALID', 0.0
                    )
                    ON CONFLICT (entity_id) DO UPDATE SET
                        entity_type = 'TrafficSignal',
                        source_mode = EXCLUDED.source_mode,
                        observed_at = EXCLUDED.observed_at,
                        updated_at = EXCLUDED.updated_at,
                        metrics = EXCLUDED.metrics,
                        quality_status = 'VALID',
                        freshness_seconds = 0.0
                    WHERE (
                        EXCLUDED.source_mode IN ('LIVE', 'REPLAY')
                        OR entity_current_state.source_mode NOT IN ('LIVE', 'REPLAY')
                    );
                """)
                metrics_payload = {
                    "activePhase": packet.active_phase,
                    "activePhaseName": packet.active_phase_name,
                    "phaseColor": packet.phase_color.value,
                    "timeToNextPhaseSec": packet.time_to_next_phase_sec,
                    "cycleLengthSec": packet.cycle_length_sec,
                    "controllerMode": packet.controller_mode.value
                }
                await session.execute(upsert_entity, {
                    "entity_id": packet.intersection_id,
                    "source_mode": current_state.source_mode,
                    "observed_at": packet.timestamp,
                    "updated_at": now_dt.isoformat(),
                    "metrics": json.dumps(metrics_payload)
                })

                await session.commit()
            except Exception as db_err:
                logger.warning("Could not persist SPaT phase transition to DB: %s", db_err)

        return current_state

    def generate_synthetic_tick(
        self,
        intersection_id: str,
        elapsed_delta_sec: float = 1.0,
        source_mode: str = "SIMULATION",
        **kwargs: Any
    ) -> Optional[IntersectionSPaTState]:
        """
        Advances the virtual signal phase cycle for a registered intersection in simulation/replay modes.
        Computes stage intervals: Green -> Yellow -> All-Red -> Next Stage Green.
        """
        step_delta = float(kwargs.get("elapsed_seconds_delta", elapsed_delta_sec))
        canonical_id = resolve_intersection_id(intersection_id)
        if not canonical_id:
            return None

        db_meta = _lookup_db_intersection(canonical_id)
        default_cycle = int(db_meta["cycle_time_sec"]) if db_meta else 90
        default_phases_cnt = int(db_meta["phases_count"]) if db_meta else 4
        phases = _build_phases_for_intersection(
            canonical_id,
            cycle_length_sec=default_cycle,
            phases_count=default_phases_cnt,
        )
        if not phases:
            return None

        total_cycle = sum(p.total_stage_duration_sec for p in phases)
        transition_to_log: Optional[Dict[str, Any]] = None

        with self._lock:
            state = self._states.get(canonical_id)
            if not state:
                if canonical_id == "urn:ngsi-ld:Intersection:PUNE:INT-VN-01":
                    default_name = "Viman Nagar Chowk"
                elif canonical_id == "urn:ngsi-ld:Intersection:PUNE:INT-SN-01":
                    default_name = "Somnath Nagar Chowk"
                else:
                    default_name = str(db_meta["name"]) if db_meta else f"Signal Controller {canonical_id.split(':')[-1]}"
                state = IntersectionSPaTState(
                    intersection_id=canonical_id,
                    intersection_name=default_name,
                    cycle_length_sec=int(total_cycle),
                    active_phase=phases[0].phase_id,
                    active_phase_name=phases[0].phase_name,
                    source_mode=source_mode,
                )
                self._states[canonical_id] = state

            prev_phase = state.active_phase
            prev_phase_name = state.active_phase_name
            prev_color = state.phase_color.value if isinstance(state.phase_color, SignalColor) else str(state.phase_color)
            prev_start_dt = state.current_phase_start_time
            prev_elapsed = state.elapsed_cycle_sec

            # Advance elapsed cycle
            new_elapsed = (state.elapsed_cycle_sec + step_delta) % total_cycle
            state.elapsed_cycle_sec = new_elapsed
            state.cycle_length_sec = int(total_cycle)
            state.source_mode = source_mode
            now_dt = datetime.now(timezone.utc)
            state.observed_at = now_dt.isoformat()
            state.last_heartbeat = now_dt

            # Determine which phase and aspect corresponds to new_elapsed
            cumulative_t = 0.0
            found_phase = phases[0]
            aspect = SignalColor.GREEN
            countdown = 5.0

            for p in phases:
                green_end = cumulative_t + p.allocated_green_sec
                yellow_end = green_end + p.yellow_sec
                stage_end = yellow_end + p.all_red_sec

                if cumulative_t <= new_elapsed < stage_end:
                    found_phase = p
                    if new_elapsed < green_end:
                        aspect = SignalColor.GREEN
                        countdown = green_end - new_elapsed
                    elif new_elapsed < yellow_end:
                        aspect = SignalColor.YELLOW
                        countdown = yellow_end - new_elapsed
                    else:
                        aspect = SignalColor.RED
                        countdown = stage_end - new_elapsed
                    break

                cumulative_t = stage_end

            state.active_phase = found_phase.phase_id
            state.active_phase_name = found_phase.phase_name
            state.phase_color = aspect
            state.time_to_next_phase_sec = max(0.5, countdown)

            new_color_str = aspect.value if isinstance(aspect, SignalColor) else str(aspect)
            if prev_phase != found_phase.phase_id or prev_color != new_color_str:
                elapsed_duration = (new_elapsed - prev_elapsed) if new_elapsed >= prev_elapsed else (total_cycle - prev_elapsed + new_elapsed)
                state.current_phase_start_time = now_dt
                transition_to_log = {
                    "intersection_id": canonical_id,
                    "phase_id": prev_phase,
                    "phase_name": prev_phase_name,
                    "color": prev_color,
                    "duration_sec": max(0.5, float(elapsed_duration)),
                    "start_time_iso": prev_start_dt.isoformat(),
                    "end_time_iso": now_dt.isoformat(),
                    "source_mode": source_mode,
                }

        if transition_to_log is not None:
            _persist_synthetic_transition(**transition_to_log)

        return state


# Global singleton instance
spat_adapter = SPaTAdapter()
