"""
kpi_calculator.py

Standardized Key Performance Indicator (KPI) calculator for SUMO microscopic simulation
and scenario evaluation on the Nagar Road pilot corridor.
Follows ADR-004 specification for baseline vs. intervention comparison.
"""

from typing import Any, Dict, List, Optional
import numpy as np

DEFAULT_CLASS_OCCUPANCY: Dict[str, float] = {
    "car": 1.3,
    "passenger": 1.3,
    "two_wheeler": 1.1,
    "motorcycle": 1.1,
    "rickshaw": 1.5,
    "bus": 42.0,
}


class ScenarioKPICalculator:
    """
    Computes arterial performance indicators and comparative deltas between
    baseline (SCEN-BASE-01) and mobility intervention (SCEN-INT-01 / SCEN-TSP-01) runs.
    """

    @staticmethod
    def calculate_person_delay_hours(
        vehicle_delays_by_class: Dict[str, List[float]],
        occupancies: Optional[Dict[str, float]] = None,
    ) -> float:
        """
        Total Person Delay (hours) = sum(d_v * O_v) / 3600.0
        Default occupancies: car=1.3, two_wheeler=1.1, rickshaw=1.5, bus=42.0.
        """
        occ = occupancies or DEFAULT_CLASS_OCCUPANCY
        total_person_sec = 0.0
        for vclass, delays in vehicle_delays_by_class.items():
            weight = float(occ.get(vclass, 1.3))
            total_person_sec += sum(max(0.0, float(d)) for d in delays) * weight
        return round(total_person_sec / 3600.0, 2)

    @staticmethod
    def calculate_deltas(
        baseline_kpis: Dict[str, float],
        intervention_kpis: Dict[str, float]
    ) -> Dict[str, Any]:
        """
        Calculates percentage changes from baseline to intervention.
        Negative deltas in delay/travel time/queue indicate improvements.
        Positive deltas in throughput indicate capacity improvement.
        """
        deltas: Dict[str, Any] = {}
        
        # 1. Travel time delta (%)
        base_tt = baseline_kpis.get("average_travel_time_sec", 0.0)
        int_tt = intervention_kpis.get("average_travel_time_sec", 0.0)
        if base_tt > 0:
            deltas["travel_time_delta_pct"] = round(((int_tt - base_tt) / base_tt) * 100.0, 2)
            deltas["travel_time_saved_sec"] = round(base_tt - int_tt, 1)

        # 2. Delay delta (%)
        base_delay = baseline_kpis.get("average_delay_sec", 0.0)
        int_delay = intervention_kpis.get("average_delay_sec", 0.0)
        if base_delay > 0:
            deltas["delay_delta_pct"] = round(((int_delay - base_delay) / base_delay) * 100.0, 2)
            deltas["delay_saved_sec"] = round(base_delay - int_delay, 1)

        # 3. p95 Queue length delta (%)
        base_q = baseline_kpis.get("p95_queue_length_meters", 0.0)
        int_q = intervention_kpis.get("p95_queue_length_meters", 0.0)
        if base_q > 0:
            deltas["queue_length_delta_pct"] = round(((int_q - base_q) / base_q) * 100.0, 2)
            deltas["queue_reduced_meters"] = round(base_q - int_q, 1)

        # 4. Throughput delta (%)
        base_tp = baseline_kpis.get("throughput_veh_per_hour", 0.0)
        int_tp = intervention_kpis.get("throughput_veh_per_hour", 0.0)
        if base_tp > 0:
            deltas["throughput_delta_pct"] = round(((int_tp - base_tp) / base_tp) * 100.0, 2)
            deltas["additional_throughput_vph"] = round(int_tp - base_tp, 1)

        # 5. Multimodal Transit Bus Delay & Person-Delay Deltas (when available)
        base_bus_delay = baseline_kpis.get("bus_average_delay_sec")
        int_bus_delay = intervention_kpis.get("bus_average_delay_sec")
        if isinstance(base_bus_delay, (int, float)) and isinstance(int_bus_delay, (int, float)) and base_bus_delay > 0:
            deltas["bus_delay_delta_pct"] = round(((int_bus_delay - base_bus_delay) / base_bus_delay) * 100.0, 2)
            deltas["bus_delay_saved_sec"] = round(base_bus_delay - int_bus_delay, 1)

        base_person_delay = baseline_kpis.get("total_person_delay_hours")
        int_person_delay = intervention_kpis.get("total_person_delay_hours")
        if isinstance(base_person_delay, (int, float)) and isinstance(int_person_delay, (int, float)) and base_person_delay > 0:
            deltas["person_delay_delta_pct"] = round(((int_person_delay - base_person_delay) / base_person_delay) * 100.0, 2)
            deltas["person_delay_saved_hours"] = round(base_person_delay - int_person_delay, 2)

        int_punctuality = intervention_kpis.get("transit_punctuality_score")
        if isinstance(int_punctuality, (int, float)):
            deltas["transit_punctuality_score"] = round(float(int_punctuality), 3)

        # Summary verdict
        is_improved = (
            (
                deltas.get("delay_delta_pct", 0.0) < -5.0
                and deltas.get("queue_length_delta_pct", 0.0) < -5.0
            )
            or (
                deltas.get("bus_delay_delta_pct", 0.0) < -10.0
                and deltas.get("person_delay_delta_pct", 0.0) < -5.0
            )
        )
        deltas["overall_verdict"] = "POSITIVE_MOBILITY_IMPACT" if is_improved else "NEUTRAL_OR_MARGINAL"

        return deltas

    @staticmethod
    def aggregate_vehicle_records(
        completed_travel_times: list,
        waiting_times: list,
        sampled_queue_lengths: list,
        simulation_duration_sec: float = 3600.0,
        vehicle_delays_by_class: Optional[Dict[str, List[float]]] = None,
        bus_on_time_count: Optional[int] = None,
        bus_total_count: Optional[int] = None,
    ) -> Dict[str, float]:
        """
        Aggregates raw vehicle and edge simulation step measurements into standardized KPIs.
        """
        avg_travel_time = float(np.mean(completed_travel_times)) if completed_travel_times else 0.0
        avg_delay = float(np.mean(waiting_times)) if waiting_times else 0.0
        p95_queue = float(np.percentile(sampled_queue_lengths, 95)) if sampled_queue_lengths else 0.0
        
        # Throughput scaled to vehicles per hour
        n_completed = len(completed_travel_times)
        throughput_vph = round((n_completed / max(1.0, simulation_duration_sec)) * 3600.0, 1)

        result: Dict[str, float] = {
            "average_travel_time_sec": round(avg_travel_time, 2),
            "average_delay_sec": round(avg_delay, 2),
            "p95_queue_length_meters": round(p95_queue, 2),
            "throughput_veh_per_hour": throughput_vph,
        }

        if vehicle_delays_by_class:
            car_delays = vehicle_delays_by_class.get("car", []) or vehicle_delays_by_class.get("passenger", [])
            bus_delays = vehicle_delays_by_class.get("bus", [])
            if car_delays:
                result["car_average_delay_sec"] = round(float(np.mean(car_delays)), 2)
            if bus_delays:
                result["bus_average_delay_sec"] = round(float(np.mean(bus_delays)), 2)
            result["total_person_delay_hours"] = ScenarioKPICalculator.calculate_person_delay_hours(
                vehicle_delays_by_class
            )

        if bus_total_count and bus_total_count > 0 and bus_on_time_count is not None:
            result["transit_punctuality_score"] = round(
                min(1.0, max(0.0, bus_on_time_count / float(bus_total_count))), 3
            )

        return result
