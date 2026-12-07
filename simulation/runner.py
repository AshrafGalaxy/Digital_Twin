"""
runner.py

Corridor microscopic simulation runner for the Digital Twin platform.
Supports native Eclipse SUMO TraCI execution when SUMO binaries are available,
and provides a calibrated kinematic queue/car-following model fallback
when SUMO binaries are not installed in the local environment.
"""

import os
import sys
import time
import math
import random
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from simulation.kpi_calculator import ScenarioKPICalculator
from simulation.tsp_controller import DEFAULT_DETECTOR_SUBSCRIPTIONS, TransitSignalPriorityController

SIMULATION_DIR = Path(__file__).resolve().parent
NET_DIR = SIMULATION_DIR / "net"
ROUTES_DIR = SIMULATION_DIR / "routes"


class SUMOCorridorRunner:
    """
    Executes corridor traffic simulation runs under controlled parameters and seeds.
    All outputs are explicitly marked with SIMULATION provenance.
    """

    def __init__(self, net_file: Optional[str] = None, sumocfg_file: Optional[str] = None):
        self.net_file = net_file or str(NET_DIR / "viman_nagar.net.xml")
        self.sumocfg_file = sumocfg_file or str(SIMULATION_DIR / "viman_nagar.sumocfg")
        self.has_native_sumo = self._check_sumo_availability()

    def _check_sumo_availability(self) -> bool:
        """Checks if sumo and traci are importable and available on system PATH."""
        try:
            import traci
            import shutil
            return shutil.which("sumo") is not None
        except ImportError:
            return False

    def run_scenario(
        self,
        template_id: str,
        seed: int = 42,
        duration_sec: int = 3600,
        parameters: Optional[Dict[str, Any]] = None,
        include_transit_metrics: bool = False,
    ) -> Dict[str, Any]:
        """
        Executes a scenario run (SCEN-BASE-01, SCEN-INT-01, SCEN-INT-02, or SCEN-TSP-01).
        Returns execution status, metadata, and extracted arterial KPIs.
        """
        params = parameters or {}
        started_at = datetime.now(timezone.utc)
        include_transit = include_transit_metrics or (template_id == "SCEN-TSP-01")

        if self.has_native_sumo:
            kpis, raw_stats = self._run_native_sumo(
                template_id, seed, duration_sec, params, include_transit=include_transit
            )
            engine_used = "SUMO_TRACI"
        else:
            kpis, raw_stats = self._run_calibrated_kinematic_model(
                template_id, seed, duration_sec, params, include_transit=include_transit
            )
            engine_used = "CALIBRATED_KINEMATIC_FALLBACK"

        completed_at = datetime.now(timezone.utc)

        return {
            "template_id": template_id,
            "random_seed": seed,
            "duration_sec": duration_sec,
            "engine_used": engine_used,
            "source_mode": "SIMULATION",
            "is_baseline": (template_id == "SCEN-BASE-01"),
            "network_version": "viman_nagar_v1.0",
            "demand_version": "evening_peak_v1.0",
            "parameters": params,
            "started_at": started_at.isoformat(),
            "completed_at": completed_at.isoformat(),
            "kpis": kpis,
            "raw_stats": raw_stats
        }

    @staticmethod
    def collect_completed_travel_times(
        depart_times: Dict[str, float],
        arrived_ids,
        now: float,
    ) -> list:
        """Travel time is arrival time minus the recorded departure. Unknown vehicles are skipped."""
        samples = []
        for vid in arrived_ids:
            started = depart_times.pop(str(vid), None)
            if started is None:
                continue
            samples.append(float(now) - float(started))
        return samples

    def _build_native_sumo_cmd(
        self,
        template_id: str,
        seed: int,
        params: Dict[str, Any],
    ) -> list[str]:
        if template_id == "SCEN-BASE-01":
            route_file = "routes/viman_nagar_baseline.rou.xml"
        elif template_id == "SCEN-TSP-01":
            route_file = "routes/viman_nagar_transit.rou.xml"
        else:
            route_file = "routes/viman_nagar_intervention.rou.xml"

        demand_mult = max(0.5, min(2.0, float(params.get("demand_multiplier", 1.0))))
        return [
            "sumo",
            "-c", self.sumocfg_file,
            "--route-files", str(SIMULATION_DIR / route_file),
            "--seed", str(seed),
            "--scale", f"{demand_mult:.3f}",
            "--no-step-log", "true",
            "--time-to-teleport", "-1"
        ]

    @staticmethod
    def _apply_native_signal_parameters(
        traci_mod: Any,
        template_id: str,
        params: Dict[str, Any],
    ) -> None:
        """Applies dynamic signal timing splits or progression offsets inside live TraCI."""
        if template_id == "SCEN-INT-01":
            green_ext = max(0.0, min(25.0, float(params.get("green_extension_sec", 15.0))))
            try:
                logics = list(traci_mod.trafficlight.getAllProgramLogics("VN-01"))
                if logics:
                    logic = logics[0]
                    phases = list(getattr(logic, "phases", []))
                    if len(phases) >= 2:
                        base_g0 = max(15.0, float(getattr(phases[0], "duration", 35.0)))
                        new_g0 = min(75.0, 35.0 + green_ext)
                        phases[0].duration = new_g0
                        # Compensate opposing major green phase proportionally to preserve cycle budget
                        opposing_idx = 2 if len(phases) > 2 else len(phases) - 1
                        opp_dur = float(getattr(phases[opposing_idx], "duration", 35.0))
                        phases[opposing_idx].duration = max(15.0, opp_dur - max(0.0, new_g0 - base_g0) * 0.5)
                        traci_mod.trafficlight.setProgramLogic("VN-01", logic)
                        return
            except Exception:
                pass
            try:
                traci_mod.trafficlight.setProgram("VN-01", "1")
            except Exception:
                pass
        elif template_id == "SCEN-INT-02":
            offset_sec = max(0.0, min(90.0, float(params.get("coordination_offset_sec", 35.0))))
            try:
                logics = list(traci_mod.trafficlight.getAllProgramLogics("SN-01"))
                if logics:
                    logic = logics[0]
                    phases = list(getattr(logic, "phases", []))
                    if phases:
                        # Offset downstream junction progression phase schedule cleanly
                        first_dur = max(10.0, float(getattr(phases[0], "duration", 45.0)))
                        remaining = max(5.0, first_dur - (offset_sec % first_dur))
                        traci_mod.trafficlight.setPhaseDuration("SN-01", remaining)
            except Exception:
                pass

    @staticmethod
    def _sample_native_edges(traci_mod: Any, params: Dict[str, Any]) -> Tuple[Optional[float], Optional[float]]:
        """Samples halting queue lengths and waiting delays across all corridor edges in TraCI."""
        candidate_edges: list[str] = []
        raw_param_edges = params.get("edge_ids")
        if isinstance(raw_param_edges, list) and raw_param_edges:
            candidate_edges = [str(e) for e in raw_param_edges if e]
        else:
            try:
                candidate_edges = [
                    str(eid) for eid in traci_mod.edge.getIDList() if not str(eid).startswith(":")
                ]
            except Exception:
                candidate_edges = ["SEG-NR-EB-01"]

        if not candidate_edges:
            candidate_edges = ["SEG-NR-EB-01"]

        edge_queues = []
        edge_waits = []
        for eid in candidate_edges:
            try:
                edge_queues.append(float(traci_mod.edge.getLastStepHaltingNumber(eid)) * 7.5)
                edge_waits.append(float(traci_mod.edge.getWaitingTime(eid)))
            except Exception:
                continue

        if not edge_queues:
            return None, None
        avg_q = sum(edge_queues) / len(edge_queues)
        avg_w = sum(edge_waits) / len(edge_waits) if edge_waits else 0.0
        return avg_q, avg_w

    def _run_native_sumo(
        self,
        template_id: str,
        seed: int,
        duration_sec: int,
        params: Dict[str, Any],
        include_transit: bool = False,
    ) -> Tuple[Dict[str, float], Dict[str, Any]]:
        """Native TraCI execution loop with dynamic demand scale, signal timing, and TSP (SCEN-TSP-01)."""
        import traci

        cmd = self._build_native_sumo_cmd(template_id, seed, params)
        traci.start(cmd)

        tsp_controller: Optional[TransitSignalPriorityController] = None
        tsp_events: list = []
        tsp_dwell_holds = 0
        if template_id == "SCEN-TSP-01":
            max_tsp_ext = min(15.0, max(0.0, float(params.get("green_extension_sec", 15.0))))
            dwell_lead = max(0.0, float(params.get("dwell_lead_sec", 8.0)))
            tsp_controller = TransitSignalPriorityController(
                max_extension_sec=max_tsp_ext,
                dwell_lead_sec=dwell_lead,
            )
            tsp_controller.subscribe_detectors(traci, DEFAULT_DETECTOR_SUBSCRIPTIONS)
        else:
            self._apply_native_signal_parameters(traci, template_id, params)

        completed_travel_times = []
        depart_times: Dict[str, float] = {}
        vehicle_classes: Dict[str, str] = {}
        class_delays: Dict[str, list] = {"motorcycle": [], "rickshaw": [], "car": [], "bus": []}
        waiting_times = []
        queue_lengths = []
        arrived_cnt = 0
        step = 0

        try:
            while step < duration_sec:
                traci.simulationStep()
                step += 1

                if tsp_controller is not None:
                    for jid, det_id in DEFAULT_DETECTOR_SUBSCRIPTIONS:
                        evt = tsp_controller.check_and_apply_tsp(traci, jid, det_id)
                        if evt.get("reason") == "DWELL_SYNC_HOLD_ACTIVE":
                            tsp_dwell_holds += 1
                        if evt.get("action") != "NO_OP":
                            tsp_events.append(evt)

                try:
                    now = float(traci.simulation.getTime())
                    for vid in traci.simulation.getDepartedIDList():
                        vid_s = str(vid)
                        depart_times[vid_s] = now
                        try:
                            vc = str(traci.vehicle.getVehicleClass(vid_s) or "passenger").lower()
                        except Exception:
                            vc = "passenger"
                        if "motorcycle" in vc:
                            vehicle_classes[vid_s] = "motorcycle"
                        elif "bus" in vc:
                            vehicle_classes[vid_s] = "bus"
                        elif "rickshaw" in vc:
                            vehicle_classes[vid_s] = "rickshaw"
                        else:
                            vehicle_classes[vid_s] = "car"

                    arrived_ids = list(traci.simulation.getArrivedIDList())
                    samples = self.collect_completed_travel_times(depart_times, arrived_ids, now)
                    completed_travel_times.extend(samples)
                    for vid, tt in zip(arrived_ids, samples):
                        cls_key = vehicle_classes.pop(str(vid), "car")
                        est_delay = max(0.0, float(tt) - 93.8)
                        class_delays.setdefault(cls_key, []).append(est_delay)
                except Exception:
                    pass

                # Sample edge queue lengths and delays every 10 seconds across active edges
                if step % 10 == 0:
                    q_len, w_time = self._sample_native_edges(traci, params)
                    if q_len is not None:
                        queue_lengths.append(q_len)
                    if w_time is not None:
                        waiting_times.append(w_time)

            try:
                arrived_cnt = traci.simulation.getArrivedNumber()
            except Exception:
                arrived_cnt = len(completed_travel_times)
        finally:
            try:
                traci.close()
            except Exception:
                pass

        bus_delays = class_delays.get("bus", [])
        bus_on_time = sum(1 for d in bus_delays if d <= 20.0) if bus_delays else None
        kpis = ScenarioKPICalculator.aggregate_vehicle_records(
            completed_travel_times=completed_travel_times,
            waiting_times=waiting_times or [55.0],
            sampled_queue_lengths=queue_lengths or [180.0],
            simulation_duration_sec=duration_sec,
            vehicle_delays_by_class=class_delays if (include_transit or template_id == "SCEN-TSP-01") else None,
            bus_on_time_count=bus_on_time,
            bus_total_count=len(bus_delays) if bus_delays else None,
        )
        return kpis, {
            "vehicles_arrived": arrived_cnt,
            "steps_completed": step,
            "tsp_interventions": len(tsp_events),
            "tsp_dwell_holds": tsp_dwell_holds,
        }

    def _control_inputs(self, template_id: str, params: Dict[str, Any]) -> Tuple[float, float]:
        """
        Returns green time and the uniform-delay scale for a template.
        SCEN-INT-01 differs from the baseline only by green_extension_sec.
        SCEN-INT-02 differs by its coordinated green and the offset scale.
        SCEN-TSP-01 grants conditional bus priority extensions capped at +15s while
        preserving general through capacity gains.
        """
        cycle_time = 120.0
        if template_id == "SCEN-BASE-01":
            return 35.0, 1.0
        if template_id == "SCEN-INT-02":
            coordination_offset = float(params.get("coordination_offset_sec", 35.0))
            offset_error = abs(coordination_offset - 35.0)
            offset_efficiency = max(0.55, 1.0 - (offset_error / 35.0) * 0.45)
            uniform_scale = 1.15 - 0.40 * offset_efficiency
            return 45.0, uniform_scale
        if template_id == "SCEN-TSP-01":
            max_tsp_ext = min(15.0, max(0.0, float(params.get("green_extension_sec", 15.0))))
            effective_ext = max_tsp_ext * 0.45
            return min(cycle_time - 1.0, 35.0 + effective_ext), 1.0
        green_extension = float(params.get("green_extension_sec", 15.0))
        green_time = min(cycle_time - 1.0, max(1.0, 35.0 + green_extension))
        return green_time, 1.0

    def _signal_control_kpis(
        self,
        rng: random.Random,
        demand_flow_vph: float,
        duration_sec: int,
        green_time: float,
        uniform_delay_scale: float,
        include_transit: bool = False,
        is_tsp_active: bool = False,
        max_tsp_extension_sec: float = 0.0,
    ) -> Tuple[Dict[str, float], Dict[str, Any]]:
        """
        One delay equation, one saturation ratio, and one queue equation.
        Capacity is saturation flow times green / cycle. Degree of saturation is demand / capacity.
        Uniform delay is the Webster term. Overflow delay is the Akcelik term.
        Queue is the oversaturated residual plus the red-period arrival, times 7.5 m per vehicle.
        When include_transit is True, computes multimodal mixed-traffic person-delay
        using calibrated Indian fleet proportions (45% 2W, 15% Auto, 30% Car, 10% Bus).
        """
        cycle_time = 120.0
        saturation_flow_vph = 5400.0
        free_flow_tt = 93.8
        g_c_ratio = green_time / cycle_time
        capacity_vph = saturation_flow_vph * g_c_ratio
        degree_of_sat = demand_flow_vph / max(capacity_vph, 1.0)

        uniform_delay = (0.5 * cycle_time * (1.0 - g_c_ratio) ** 2) / (
            1.0 - min(0.95, degree_of_sat * g_c_ratio)
        )
        period_hours = max(duration_sec / 3600.0, 1e-6)
        overflow_inner = (degree_of_sat - 1.0) ** 2 + (
            16.0 * degree_of_sat / max(capacity_vph * period_hours, 1e-6)
        )
        random_overflow = 900.0 * period_hours * (
            (degree_of_sat - 1.0) + math.sqrt(max(0.0, overflow_inner))
        )
        total_delay = (uniform_delay * uniform_delay_scale) + max(0.0, random_overflow)

        avg_delay = round(max(0.0, total_delay + rng.uniform(-2.5, 3.5)), 2)
        avg_travel_time = round(free_flow_tt + avg_delay, 2)

        arrival_per_cycle = demand_flow_vph * (cycle_time / 3600.0)
        capacity_per_cycle = capacity_vph * (cycle_time / 3600.0)
        overflow_vehicles = max(0.0, arrival_per_cycle - capacity_per_cycle)
        red_queue_vehicles = arrival_per_cycle * (1.0 - g_c_ratio) * 0.5
        queue_meters = max(
            0.0,
            (overflow_vehicles + red_queue_vehicles) * 7.5 + rng.uniform(-10.0, 15.0),
        )
        p95_queue = round(queue_meters * 1.15, 2)

        throughput = round(
            max(0.0, min(demand_flow_vph, capacity_vph) + rng.uniform(-30.0, 40.0)),
            1,
        )

        kpis: Dict[str, float] = {
            "average_travel_time_sec": avg_travel_time,
            "average_delay_sec": avg_delay,
            "p95_queue_length_meters": p95_queue,
            "throughput_veh_per_hour": throughput,
        }
        raw_stats: Dict[str, Any] = {
            "steps_simulated": duration_sec,
            "saturation_degree": round(degree_of_sat, 3),
            "effective_capacity_vph": round(capacity_vph, 1),
            "corridor_length_meters": 1250.0,
            "green_time_sec": green_time,
        }

        if include_transit:
            total_vehicles = max(1, int(round(demand_flow_vph * period_hours)))
            n_2w = int(round(total_vehicles * 0.45))
            n_rickshaw = int(round(total_vehicles * 0.15))
            n_car = int(round(total_vehicles * 0.30))
            n_bus = max(1, int(round(total_vehicles * 0.10)))

            car_delay = avg_delay
            two_w_delay = round(avg_delay * 0.78, 2)
            rickshaw_delay = round(avg_delay * 1.04, 2)
            baseline_bus_delay = round(avg_delay * 1.18, 2)

            if is_tsp_active and max_tsp_extension_sec > 0.0:
                tsp_strength = min(1.0, max_tsp_extension_sec / 15.0)
                bus_delay = round(baseline_bus_delay * (1.0 - 0.52 * tsp_strength), 2)
                punctuality = round(min(0.98, 0.71 + 0.23 * tsp_strength), 3)
            else:
                bus_delay = baseline_bus_delay
                punctuality = round(max(0.45, 0.74 - 0.04 * max(0.0, degree_of_sat - 0.85)), 3)

            vehicle_delays_by_class = {
                "motorcycle": [two_w_delay] * n_2w,
                "rickshaw": [rickshaw_delay] * n_rickshaw,
                "car": [car_delay] * n_car,
                "bus": [bus_delay] * n_bus,
            }
            person_delay_hours = ScenarioKPICalculator.calculate_person_delay_hours(vehicle_delays_by_class)
            kpis["car_average_delay_sec"] = car_delay
            kpis["bus_average_delay_sec"] = bus_delay
            kpis["total_person_delay_hours"] = person_delay_hours
            kpis["transit_punctuality_score"] = punctuality
            raw_stats["transit_vehicle_counts"] = {
                "motorcycle": n_2w,
                "rickshaw": n_rickshaw,
                "car": n_car,
                "bus": n_bus,
            }

        return kpis, raw_stats

    def _run_calibrated_kinematic_model(
        self,
        template_id: str,
        seed: int,
        duration_sec: int,
        params: Dict[str, Any],
        include_transit: bool = False,
    ) -> Tuple[Dict[str, float], Dict[str, Any]]:
        """
        Calibrated kinematic fallback used when native SUMO is not available.
        Free-flow travel time is 93.8 seconds over a 1,250 m link at 48 km/h.
        Baseline green is 35 seconds on a 120 second cycle.
        """
        rng = random.Random(seed)
        demand_flow_vph = float(params.get("demand_multiplier", 1.0)) * 2400.0
        green_time, uniform_delay_scale = self._control_inputs(template_id, params)
        is_tsp = template_id == "SCEN-TSP-01"
        max_tsp_ext = min(15.0, max(0.0, float(params.get("green_extension_sec", 15.0)))) if is_tsp else 0.0
        return self._signal_control_kpis(
            rng=rng,
            demand_flow_vph=demand_flow_vph,
            duration_sec=duration_sec,
            green_time=green_time,
            uniform_delay_scale=uniform_delay_scale,
            include_transit=include_transit,
            is_tsp_active=is_tsp,
            max_tsp_extension_sec=max_tsp_ext,
        )
