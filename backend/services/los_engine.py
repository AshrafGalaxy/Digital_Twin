"""
los_engine.py

Canonical Level of Service (LOS) and Hydrodynamic State Engine for the Digital Twin Platform.
Calculates universal physical hydrodynamic properties (space-mean speed, flow rate, density,
volume-to-capacity ratio, and congestion index) and applies pluggable standard policy profiles
(Indo-HCM / IRC:106, US HCM 6th Edition, and Custom District).
"""

from datetime import datetime, timezone
import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend.core.config import settings

logger = logging.getLogger("digital_twin.los_engine")

_STUDY_AREA_PATH = Path(__file__).resolve().parents[2] / "data" / "study_area.geojson"
_custom_thresholds: Optional[List[Dict[str, Any]]] = None


class PolicyStandard:
    INDO_HCM = "INDO_HCM"
    US_HCM_6TH = "US_HCM_6TH"
    CUSTOM_DISTRICT = "CUSTOM_DISTRICT"


# Threshold definitions for Indo-HCM / IRC:106 arterial profile
INDO_HCM_THRESHOLDS = [
    {
        "grade": "A",
        "max_vc": 0.35,
        "min_speed_ratio": 0.90,
        "condition": "Free flow: low density, maneuvers completely unhindered."
    },
    {
        "grade": "B",
        "max_vc": 0.50,
        "min_speed_ratio": 0.80,
        "condition": "Reasonably free flow: minor restriction on maneuvering."
    },
    {
        "grade": "C",
        "max_vc": 0.70,
        "min_speed_ratio": 0.60,
        "condition": "Stable flow: maneuvers noticeably restricted by traffic platoons."
    },
    {
        "grade": "D",
        "max_vc": 0.85,
        "min_speed_ratio": 0.45,
        "condition": "Approaching unstable flow: high density, queues form at signals."
    },
    {
        "grade": "E",
        "max_vc": 1.00,
        "min_speed_ratio": 0.30,
        "condition": "Unstable flow: operation at or near corridor design capacity."
    },
    {
        "grade": "F",
        "max_vc": float("inf"),
        "min_speed_ratio": 0.0,
        "condition": "Forced or breakdown flow: severe queue spillback, stop-and-go conditions."
    }
]

# Threshold definitions for US HCM 6th Edition urban arterial profile
US_HCM_THRESHOLDS = [
    {
        "grade": "A",
        "max_vc": 0.30,
        "min_speed_ratio": 0.85,
        "condition": "Free flow: optimal arterial travel speeds."
    },
    {
        "grade": "B",
        "max_vc": 0.50,
        "min_speed_ratio": 0.67,
        "condition": "Stable flow: slight delay at signalized intersections."
    },
    {
        "grade": "C",
        "max_vc": 0.75,
        "min_speed_ratio": 0.50,
        "condition": "Stable flow: noticeable progression delays, acceptable travel times."
    },
    {
        "grade": "D",
        "max_vc": 0.90,
        "min_speed_ratio": 0.40,
        "condition": "Approaching capacity: long delays at major intersections."
    },
    {
        "grade": "E",
        "max_vc": 1.00,
        "min_speed_ratio": 0.30,
        "condition": "At capacity: unstable flow, extensive intersection queuing."
    },
    {
        "grade": "F",
        "max_vc": float("inf"),
        "min_speed_ratio": 0.0,
        "condition": "Breakdown flow: demand exceeds capacity, extensive queue spillback."
    }
]


def load_custom_district_thresholds() -> List[Dict[str, Any]]:
    """District grades come from the study-area configuration, not the US table."""
    global _custom_thresholds
    if _custom_thresholds is not None:
        return _custom_thresholds
    if not _STUDY_AREA_PATH.is_file():
        raise ValueError("Study area configuration is missing a custom LOS threshold table.")
    with _STUDY_AREA_PATH.open(encoding="utf-8") as handle:
        payload = json.load(handle)
    features = payload.get("features") or []
    props = features[0].get("properties", {}) if features else {}
    table = props.get("customLosThresholds")
    if not isinstance(table, list) or not table:
        raise ValueError("Study area configuration is missing a custom LOS threshold table.")
    _custom_thresholds = table
    return table


class LOSEngine:
    """
    Canonical Level of Service (LOS) and hydrodynamic state calculation engine.
    Supports location-agnostic execution with pluggable policy standards.
    """

    def __init__(self, default_policy: str = PolicyStandard.INDO_HCM):
        self.default_policy = default_policy

    @staticmethod
    def compute_hydrodynamics(
        speed_kmh: float,
        flow_vph: float,
        capacity_vph: float,
        free_flow_speed_kmh: float = 50.0,
        lanes: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Computes universal hydrodynamic continuity properties:
        - Volume-to-Capacity ratio: V/C = q / capacity
        - Density: k = q / v when moving, capped at jam density per lane
        - A stopped speed is labeled STOPPED and is not replaced by 1 km/h
        - Normalized Congestion Index: CI = min(1.0, max(0.0, 1.0 - v / v_free))
        """
        safe_capacity = max(capacity_vph, 1.0)
        safe_speed = max(0.0, speed_kmh)
        safe_free_flow = max(free_flow_speed_kmh, 1.0)
        lane_count = lanes if lanes is not None and lanes >= 1 else max(
            1, int(round(safe_capacity / max(settings.LOS_LANE_CAPACITY_VPH, 1.0)))
        )
        jam_density = settings.LOS_JAM_DENSITY_VEH_PER_KM_LANE * lane_count

        vc_ratio = round(flow_vph / safe_capacity, 3)
        if safe_speed < settings.LOS_STOPPED_SPEED_KMH:
            density = jam_density
            speed_state = "STOPPED"
        else:
            raw_density = flow_vph / safe_speed
            if raw_density > jam_density:
                density = jam_density
                speed_state = "STOPPED"
            else:
                density = raw_density
                speed_state = "MOVING"
        ci = round(min(1.0, max(0.0, 1.0 - (safe_speed / safe_free_flow))), 3)
        speed_ratio = round(safe_speed / safe_free_flow, 3)

        return {
            "volume_capacity_ratio": vc_ratio,
            "density_veh_km": round(density, 2),
            "congestion_index": ci,
            "speed_ratio": speed_ratio,
            "speed_state": speed_state,
            "jam_density_veh_km": round(jam_density, 2),
        }

    def _grade_by_vc(self, vc_ratio: float, thresholds: List[Dict[str, Any]]) -> str:
        for t in thresholds:
            if vc_ratio <= t["max_vc"]:
                return t["grade"]
        return "F"

    def _grade_by_speed(self, speed_ratio: float, thresholds: List[Dict[str, Any]]) -> str:
        # Check from A downward
        for t in thresholds:
            if speed_ratio >= t["min_speed_ratio"]:
                return t["grade"]
        return "F"

    def classify_los(
        self,
        vc_ratio: float,
        speed_ratio: float,
        policy_standard: Optional[str] = None
    ) -> Tuple[str, str]:
        """
        Evaluates LOS A through F against the chosen policy standard.
        Boundary Condition: When V/C and speed suggest differing LOS grades,
        the worse grade is selected to represent actual commuter delay truthfully.
        """
        policy = policy_standard or self.default_policy
        thresholds = self._thresholds_for(policy)

        grade_vc = self._grade_by_vc(vc_ratio, thresholds)
        grade_spd = self._grade_by_speed(speed_ratio, thresholds)

        # Worse grade determination: 'F' > 'E' > 'D' > 'C' > 'B' > 'A'
        order = {"A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6}
        worse_grade = grade_vc if order[grade_vc] >= order[grade_spd] else grade_spd

        # Lookup operational condition
        condition = "Operational state nominal."
        for t in thresholds:
            if t["grade"] == worse_grade:
                condition = t["condition"]
                break

        return worse_grade, condition

    def _thresholds_for(self, policy: str) -> List[Dict[str, Any]]:
        if policy == PolicyStandard.INDO_HCM:
            return INDO_HCM_THRESHOLDS
        if policy == PolicyStandard.US_HCM_6TH:
            return US_HCM_THRESHOLDS
        if policy == PolicyStandard.CUSTOM_DISTRICT:
            return load_custom_district_thresholds()
        raise ValueError(f"Unknown policy standard: {policy}")

    def compute_segment_los(
        self,
        segment_id: str,
        speed_kmh: float,
        flow_vph: float,
        capacity_vph: float,
        free_flow_speed_kmh: float = 50.0,
        policy_standard: Optional[str] = None,
        source_mode: str = "REPLAY",
        quality_score: Optional[float] = None,
        observed_at: Optional[str] = None,
        length_m: Optional[float] = None,
        lanes: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Comprehensive segment-level LOS computation returning canonical data contracts.
        Enforces honest tier-0 synthetic baseline quality scores (0.70) per AGENTS.md §3.
        """
        policy = policy_standard or self.default_policy
        if quality_score is None:
            sm_norm = (source_mode or "REPLAY").upper()
            if sm_norm == "SIMULATION":
                quality_score = 0.70
            elif sm_norm == "LIVE":
                quality_score = 0.98
            elif sm_norm == "REPLAY":
                quality_score = 0.95
            else:
                quality_score = 0.70
        hydro = self.compute_hydrodynamics(
            speed_kmh=speed_kmh,
            flow_vph=flow_vph,
            capacity_vph=capacity_vph,
            free_flow_speed_kmh=free_flow_speed_kmh,
            lanes=lanes,
        )

        los_grade, condition = self.classify_los(
            vc_ratio=hydro["volume_capacity_ratio"],
            speed_ratio=hydro["speed_ratio"],
            policy_standard=policy
        )

        obs_time = observed_at or datetime.now(timezone.utc).isoformat()

        out = {
            "segmentId": segment_id,
            "speedKmh": round(max(0.0, speed_kmh), 1),
            "flowVehHr": round(max(0.0, flow_vph), 1),
            "capacityVehHr": round(max(1.0, capacity_vph), 1),
            "freeFlowSpeedKmh": round(free_flow_speed_kmh, 1),
            "volumeCapacityRatio": hydro["volume_capacity_ratio"],
            "densityVehKm": hydro["density_veh_km"],
            "speedState": hydro["speed_state"],
            "congestionIndex": hydro["congestion_index"],
            "speedRatio": hydro["speed_ratio"],
            "levelOfService": los_grade,
            "operationalCondition": condition,
            "policyStandard": policy,
            "provenance": {
                "sourceMode": source_mode,
                "observedAt": obs_time,
                "qualityScore": quality_score
            }
        }
        if length_m is not None:
            out["lengthMeters"] = round(float(length_m), 1)
        return out

    @staticmethod
    def _extract_segment_length(seg: Dict[str, Any]) -> Optional[float]:
        for key in ("lengthMeters", "length_meters", "length_m", "lengthM", "length"):
            val = seg.get(key)
            if val is not None:
                try:
                    flt = float(val)
                    if flt > 0:
                        return flt
                except (ValueError, TypeError):
                    pass
        return None

    def evaluate_corridor_summary(
        self,
        segment_records: List[Dict[str, Any]],
        policy_standard: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Computes corridor-wide aggregate Level of Service and hydrodynamic rollup.
        Uses length-weighted space-mean speed (V_sms = sum(L_i) / sum(L_i / v_i))
        and length-weighted volume/capacity, density, and congestion index.
        """
        policy = policy_standard or self.default_policy
        self._thresholds_for(policy)
        now_iso = datetime.now(timezone.utc).isoformat()
        if not segment_records:
            return {
                "corridorLevelOfService": None,
                "averageSpeedKmh": None,
                "averageVolumeCapacityRatio": None,
                "averageDensityVehKm": None,
                "averageCongestionIndex": None,
                "criticalSegmentId": None,
                "criticalSegmentCondition": None,
                "policyStandard": policy,
                "totalSegmentsEvaluated": 0,
                "evaluatedAt": now_iso
            }

        valid_length_segments = []
        for s in segment_records:
            l_val = self._extract_segment_length(s)
            if l_val is not None:
                valid_length_segments.append((s, l_val))

        critical_seg = max(segment_records, key=lambda s: s.get("volumeCapacityRatio", 0.0))

        if not valid_length_segments:
            return {
                "corridorLevelOfService": None,
                "averageSpeedKmh": None,
                "averageVolumeCapacityRatio": None,
                "averageDensityVehKm": None,
                "averageCongestionIndex": None,
                "criticalSegmentId": critical_seg.get("segmentId"),
                "criticalSegmentCondition": critical_seg.get("operationalCondition"),
                "policyStandard": policy,
                "totalSegmentsEvaluated": len(segment_records),
                "evaluatedAt": now_iso
            }

        total_length_m = sum(l_val for _, l_val in valid_length_segments)

        # Space-mean speed: V_sms = sum(L_i) / sum(L_i / v_i).
        # If any segment with valid length is stopped (v_i <= 0), total traversal time
        # diverges (lim_{v -> 0+} V_sms = 0.0), so we report 0.0 km/h rather than adding
        # stopped distance without travel time (which would falsely inflate average speed).
        has_stopped_segment = any(float(s.get("speedKmh") or 0.0) <= 0.0 for s, _ in valid_length_segments)
        if has_stopped_segment:
            avg_speed = 0.0
        else:
            tt_denom = sum(l_val / float(s["speedKmh"]) for s, l_val in valid_length_segments)
            avg_speed = round(total_length_m / tt_denom, 1) if tt_denom > 0 else 0.0

        avg_vc = round(sum(s.get("volumeCapacityRatio", 0.0) * l_val for s, l_val in valid_length_segments) / total_length_m, 3)
        avg_density = round(sum(s.get("densityVehKm", 0.0) * l_val for s, l_val in valid_length_segments) / total_length_m, 2)
        avg_ci = round(sum(s.get("congestionIndex", 0.0) * l_val for s, l_val in valid_length_segments) / total_length_m, 3)

        # Length-weighted free flow speed
        avg_free_flow = sum(s.get("freeFlowSpeedKmh", 50.0) * l_val for s, l_val in valid_length_segments) / total_length_m
        speed_ratio = round(avg_speed / max(avg_free_flow, 1.0), 3) if avg_speed is not None else 0.0

        corridor_los, condition = self.classify_los(avg_vc, speed_ratio, policy)

        return {
            "corridorLevelOfService": corridor_los,
            "averageSpeedKmh": avg_speed,
            "averageVolumeCapacityRatio": avg_vc,
            "averageDensityVehKm": avg_density,
            "averageCongestionIndex": avg_ci,
            "criticalSegmentId": critical_seg.get("segmentId"),
            "criticalSegmentCondition": critical_seg.get("operationalCondition"),
            "policyStandard": policy,
            "totalSegmentsEvaluated": len(segment_records),
            "evaluatedAt": now_iso
        }


# Singleton instance
los_engine = LOSEngine()
