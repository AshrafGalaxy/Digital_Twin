"""
tsp_controller.py

TraCI Transit Signal Priority (TSP) controller for multimodal arterial corridors.
Supports green-phase extension (capped at +15s) and safe early red truncation
of conflicting phases subject to statutory minimum green (g_min = 15s) and
intergreen yellow clearance protection.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Iterable, Optional, Tuple

DETECTOR_UPSTREAM_DISTANCE_M = 150.0
MAX_GREEN_EXTENSION_SEC = 15.0
MIN_CONFLICTING_GREEN_SEC = 15.0
DEFAULT_DWELL_HOLD_LEAD_SEC = 8.0

DEFAULT_TRANSIT_PHASE_MAP: Dict[Tuple[str, str], int] = {
    ("VN-01", "det_tsp_vn_eb"): 0,
    ("VN-01", "det_tsp_vn_wb"): 2,
    ("SN-01", "det_tsp_sn_eb"): 0,
}

DEFAULT_DETECTOR_SUBSCRIPTIONS: Tuple[Tuple[str, str], ...] = (
    ("VN-01", "det_tsp_vn_eb"),
    ("VN-01", "det_tsp_vn_wb"),
    ("SN-01", "det_tsp_sn_eb"),
)

DEFAULT_DETECTOR_STOP_MAP: Dict[str, str] = {
    "det_tsp_vn_eb": "STOP-VN-01",
    "det_tsp_sn_eb": "STOP-SN-01",
    "det_tsp_vn_wb": "STOP-PHX-02",
}


class TransitSignalPriorityController:
    """
    Stateful TraCI controller enforcing per-cycle TSP bounds and minimum green safety.
    Works with native Eclipse SUMO traci connections as well as mock TraCI interfaces.
    """

    def __init__(
        self,
        max_extension_sec: float = MAX_GREEN_EXTENSION_SEC,
        min_green_sec: float = MIN_CONFLICTING_GREEN_SEC,
        detector_distance_m: float = DETECTOR_UPSTREAM_DISTANCE_M,
        dwell_lead_sec: float = DEFAULT_DWELL_HOLD_LEAD_SEC,
        dwell_predictor: Optional[Callable[..., Any]] = None,
        detector_stop_map: Optional[Dict[str, str]] = None,
    ) -> None:
        self.max_extension_sec = max(0.0, min(MAX_GREEN_EXTENSION_SEC, float(max_extension_sec)))
        self.min_green_sec = max(MIN_CONFLICTING_GREEN_SEC, float(min_green_sec))
        self.detector_distance_m = max(10.0, float(detector_distance_m))
        self.dwell_lead_sec = max(0.0, float(dwell_lead_sec))
        self._dwell_predictor = dwell_predictor
        self.detector_stop_map = dict(detector_stop_map) if detector_stop_map is not None else dict(DEFAULT_DETECTOR_STOP_MAP)
        self._cycle_extensions: Dict[str, float] = {}
        self._last_phase_by_junction: Dict[str, int] = {}
        self._phase_entered_at: Dict[str, float] = {}

    def subscribe_detectors(
        self,
        traci_conn: Any,
        subscriptions: Iterable[Tuple[str, str]] = DEFAULT_DETECTOR_SUBSCRIPTIONS,
    ) -> None:
        """Subscribes to upstream inductive loop detectors ahead of corridor intersections."""
        if not hasattr(traci_conn, "inductionloop") or not hasattr(traci_conn.inductionloop, "subscribe"):
            return
        for _junction_id, detector_id in subscriptions:
            try:
                traci_conn.inductionloop.subscribe(detector_id)
            except Exception:
                continue

    def _detect_transit_bus(self, traci_conn: Any, detector_id: str) -> Optional[Tuple[str, float]]:
        try:
            veh_ids = list(traci_conn.inductionloop.getLastStepVehicleIDs(detector_id) or [])
        except Exception:
            return None

        for vid in veh_ids:
            vid_str = str(vid)
            is_bus = False
            try:
                vclass = str(traci_conn.vehicle.getVehicleClass(vid_str) or "").lower()
                if vclass == "bus":
                    is_bus = True
            except Exception:
                pass
            if not is_bus:
                try:
                    vtype = str(traci_conn.vehicle.getTypeID(vid_str) or "").lower()
                    if "bus" in vtype:
                        is_bus = True
                except Exception:
                    pass
            if is_bus:
                try:
                    speed_ms = float(traci_conn.vehicle.getSpeed(vid_str))
                except Exception:
                    speed_ms = 8.0
                return vid_str, max(2.0, speed_ms)
        return None

    def _estimate_elapsed_sec(
        self,
        traci_conn: Any,
        junction_id: str,
        current_phase: int,
        sim_time: float,
        remaining_sec: float,
    ) -> float:
        if junction_id in self._phase_entered_at and self._last_phase_by_junction.get(junction_id) == current_phase:
            return max(0.0, sim_time - self._phase_entered_at[junction_id])

        try:
            nominal_duration = float(traci_conn.trafficlight.getPhaseDuration(junction_id))
            if nominal_duration > remaining_sec:
                return max(0.0, nominal_duration - remaining_sec)
        except Exception:
            pass
        return 0.0

    def _resolve_dwell_predictor(self) -> Optional[Callable[..., Any]]:
        if self._dwell_predictor is not None:
            return self._dwell_predictor
        try:
            from backend.services.transit_dwell_service import predict_dwell_time

            return predict_dwell_time
        except Exception:
            return None

    def _is_vehicle_stopped_at_bay(self, traci_conn: Any, bus_id: str) -> bool:
        try:
            veh_api = getattr(traci_conn, "vehicle", None)
            if veh_api is not None and hasattr(veh_api, "isStopped"):
                return bool(veh_api.isStopped(bus_id) is True)
        except Exception:
            return False
        return False

    def _evaluate_dwell_hold(
        self,
        traci_conn: Any,
        bus_id: str,
        detector_id: str,
        sim_time: float,
        dwell_context: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """
        Queries dynamic transit dwell time (TASK-06 Section 2.3) when a bus is
        actively dwelling or dwell_context is provided. Computes:
          T_ready = T_arrival + t_dwell
        and withholds green extension until T_ready - dwell_lead_sec (8.0s).
        """
        is_stopped = self._is_vehicle_stopped_at_bay(traci_conn, bus_id)
        if dwell_context is None and not is_stopped:
            return {"active": False, "withhold": False}

        ctx = dwell_context or {}
        stop_id = str(ctx.get("stop_id") or self.detector_stop_map.get(detector_id) or "STOP-VN-01")
        route_id = str(ctx.get("route_id") or "BUS-CORRIDOR-01")
        raw_crowd = ctx.get("current_crowd")
        current_crowd = int(raw_crowd) if isinstance(raw_crowd, (int, float)) else None
        raw_hour = ctx.get("hour")
        hour = int(raw_hour) if isinstance(raw_hour, (int, float)) else int((sim_time // 3600) % 24)

        predicted_dwell_sec: Optional[float] = None
        predictor = self._resolve_dwell_predictor()
        if predictor is not None:
            try:
                pred_res = predictor(
                    stop_id=stop_id,
                    route_id=route_id,
                    current_crowd=current_crowd,
                    hour=hour,
                )
                if hasattr(pred_res, "expectedDwellSec"):
                    predicted_dwell_sec = float(pred_res.expectedDwellSec)
                elif isinstance(pred_res, dict):
                    raw_val = pred_res.get("expectedDwellSec", pred_res.get("expected"))
                    if isinstance(raw_val, (int, float)):
                        predicted_dwell_sec = float(raw_val)
                elif isinstance(pred_res, (int, float)):
                    predicted_dwell_sec = float(pred_res)
            except Exception:
                predicted_dwell_sec = None

        if predicted_dwell_sec is None:
            return {"active": False, "withhold": False}

        raw_arrival = ctx.get("arrival_time_sec")
        t_arrival = float(raw_arrival) if isinstance(raw_arrival, (int, float)) else float(sim_time)
        t_ready = t_arrival + predicted_dwell_sec
        withhold_until = max(0.0, t_ready - self.dwell_lead_sec)
        withhold = float(sim_time) < withhold_until

        return {
            "active": True,
            "stopId": stop_id,
            "predictedDwellSec": round(predicted_dwell_sec, 2),
            "tReadySec": round(t_ready, 2),
            "withholdUntilSec": round(withhold_until, 2),
            "withhold": withhold,
        }

    def check_and_apply_tsp(
        self,
        traci_conn: Any,
        junction_id: str,
        detector_id: str,
        priority_phase_idx: Optional[int] = None,
        dwell_context: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Evaluates an upstream 150m transit detector and applies safe green extension
        or early red truncation via TraCI without breaching minimum green bounds.
        """
        detected = self._detect_transit_bus(traci_conn, detector_id)
        if detected is None:
            return {
                "junctionId": junction_id,
                "detectorId": detector_id,
                "action": "NO_OP",
                "reason": "NO_BUS_DETECTED",
                "appliedDeltaSec": 0.0,
            }

        bus_id, bus_speed_ms = detected
        eta_sec = self.detector_distance_m / bus_speed_ms

        sim_time = float(traci_conn.simulation.getTime())
        current_phase = int(traci_conn.trafficlight.getPhase(junction_id))
        next_switch = float(traci_conn.trafficlight.getNextSwitch(junction_id))
        remaining_sec = max(0.0, next_switch - sim_time)
        state = str(traci_conn.trafficlight.getRedYellowGreenState(junction_id) or "")

        if self._last_phase_by_junction.get(junction_id) != current_phase:
            is_first_observation = junction_id not in self._last_phase_by_junction
            self._last_phase_by_junction[junction_id] = current_phase
            if is_first_observation:
                inferred_elapsed = 0.0
                try:
                    nominal_duration = float(traci_conn.trafficlight.getPhaseDuration(junction_id))
                    if nominal_duration > remaining_sec:
                        inferred_elapsed = max(0.0, nominal_duration - remaining_sec)
                except Exception:
                    inferred_elapsed = 0.0
                self._phase_entered_at[junction_id] = sim_time - inferred_elapsed
            else:
                self._phase_entered_at[junction_id] = sim_time
            if priority_phase_idx is not None and current_phase == priority_phase_idx:
                self._cycle_extensions[junction_id] = 0.0

        # Protect yellow / all-red intergreen clearance intervals
        if "y" in state.lower():
            return {
                "junctionId": junction_id,
                "detectorId": detector_id,
                "busId": bus_id,
                "action": "NO_OP",
                "reason": "INTERGREEN_CLEARANCE_PROTECTED",
                "appliedDeltaSec": 0.0,
            }

        dwell_gate = self._evaluate_dwell_hold(
            traci_conn=traci_conn,
            bus_id=bus_id,
            detector_id=detector_id,
            sim_time=sim_time,
            dwell_context=dwell_context,
        )
        if dwell_gate.get("withhold"):
            return {
                "junctionId": junction_id,
                "detectorId": detector_id,
                "busId": bus_id,
                "stopId": dwell_gate["stopId"],
                "etaSec": round(eta_sec, 2),
                "predictedDwellSec": dwell_gate["predictedDwellSec"],
                "tReadySec": dwell_gate["tReadySec"],
                "withholdUntilSec": dwell_gate["withholdUntilSec"],
                "action": "NO_OP",
                "reason": "DWELL_SYNC_HOLD_ACTIVE",
                "appliedDeltaSec": 0.0,
            }

        target_phase = (
            priority_phase_idx
            if priority_phase_idx is not None
            else DEFAULT_TRANSIT_PHASE_MAP.get((junction_id, detector_id), 0)
        )

        # Branch A: Bus approach is currently GREEN
        if current_phase == target_phase:
            if eta_sec <= remaining_sec:
                return {
                    "junctionId": junction_id,
                    "detectorId": detector_id,
                    "busId": bus_id,
                    "etaSec": round(eta_sec, 2),
                    "action": "NO_OP",
                    "reason": "SUFFICIENT_GREEN_REMAINING",
                    "appliedDeltaSec": 0.0,
                }

            used_ext = self._cycle_extensions.get(junction_id, 0.0)
            available_ext = max(0.0, self.max_extension_sec - used_ext)
            if available_ext <= 0.0:
                return {
                    "junctionId": junction_id,
                    "detectorId": detector_id,
                    "busId": bus_id,
                    "etaSec": round(eta_sec, 2),
                    "action": "NO_OP",
                    "reason": "MAX_EXTENSION_CAP_REACHED",
                    "appliedDeltaSec": 0.0,
                }

            needed_ext = (eta_sec - remaining_sec) + 2.0
            granted_ext = round(min(available_ext, max(1.0, needed_ext)), 2)
            traci_conn.trafficlight.setPhaseDuration(junction_id, remaining_sec + granted_ext)
            self._cycle_extensions[junction_id] = used_ext + granted_ext
            return {
                "junctionId": junction_id,
                "detectorId": detector_id,
                "busId": bus_id,
                "etaSec": round(eta_sec, 2),
                "action": "GREEN_EXTENSION",
                "reason": "TRANSIT_GREEN_EXTENSION",
                "appliedDeltaSec": granted_ext,
            }

        # Branch B: Conflicting phase is currently active -> truncate only if g_conflicting >= g_min
        elapsed_sec = self._estimate_elapsed_sec(
            traci_conn=traci_conn,
            junction_id=junction_id,
            current_phase=current_phase,
            sim_time=sim_time,
            remaining_sec=remaining_sec,
        )
        if elapsed_sec < self.min_green_sec:
            return {
                "junctionId": junction_id,
                "detectorId": detector_id,
                "busId": bus_id,
                "etaSec": round(eta_sec, 2),
                "action": "NO_OP",
                "reason": "MIN_GREEN_PROTECTED",
                "appliedDeltaSec": 0.0,
            }

        traci_conn.trafficlight.setPhaseDuration(junction_id, 0.0)
        self._cycle_extensions[junction_id] = 0.0
        return {
            "junctionId": junction_id,
            "detectorId": detector_id,
            "busId": bus_id,
            "etaSec": round(eta_sec, 2),
            "action": "EARLY_RED_TRUNCATION",
            "reason": "CONFLICTING_PHASE_TRUNCATED",
            "appliedDeltaSec": -round(remaining_sec, 2),
        }


def check_and_apply_tsp(
    traci_conn: Any,
    junction_id: str,
    detector_id: str,
    max_extension_sec: float = MAX_GREEN_EXTENSION_SEC,
    min_green_sec: float = MIN_CONFLICTING_GREEN_SEC,
    priority_phase_idx: Optional[int] = None,
    dwell_lead_sec: float = DEFAULT_DWELL_HOLD_LEAD_SEC,
    dwell_predictor: Optional[Callable[..., Any]] = None,
    dwell_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Stateless convenience entry point delegating to TransitSignalPriorityController."""
    controller = TransitSignalPriorityController(
        max_extension_sec=max_extension_sec,
        min_green_sec=min_green_sec,
        dwell_lead_sec=dwell_lead_sec,
        dwell_predictor=dwell_predictor,
    )
    return controller.check_and_apply_tsp(
        traci_conn=traci_conn,
        junction_id=junction_id,
        detector_id=detector_id,
        priority_phase_idx=priority_phase_idx,
        dwell_context=dwell_context,
    )
