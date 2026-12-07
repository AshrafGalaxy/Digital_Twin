"""
forecaster.py

Inference engine for 15-minute traffic speed and 60-minute commercial building energy forecasting.
Loads trained model artifacts, validates real-time feature completeness,
and outputs standardized predictions with confidence bounds and PREDICTED provenance.
"""

import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd
import joblib

from ml.features.civil_time import ensure_utc_datetime, get_corridor_utc_offset_minutes
from ml.features.traffic_features import FEATURE_COLUMNS, extract_traffic_features_row
from ml.features.energy_features import ENERGY_FEATURE_COLUMNS, extract_energy_features_row
from ml.conformal_calibrator import ConformalPredictionCalibrator
from ml.explainer import LocalModelExplainer

MODELS_DIR = ROOT_DIR / "artifacts" / "models"

FACILITY_CONTRACT_KW: Dict[str, float] = {
    "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01": 6800.0,
    "urn:ngsi-ld:BuildingZone:PUNE:BLD-PHOENIX-01": 6800.0,
    "urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01": 6800.0,
    "BLD-PHOENIX-01": 6800.0,
    "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01": 6010.0,
    "urn:ngsi-ld:BuildingZone:PUNE:BLD-SOLITAIRE-01": 6010.0,
    "BLD-SOLITAIRE-01": 6010.0,
    "urn:ngsi-ld:Building:PUNE:BLD-HYATT-01": 4990.0,
    "urn:ngsi-ld:BuildingZone:PUNE:BLD-HYATT-01": 4990.0,
    "BLD-HYATT-01": 4990.0,
    "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-03": 2400.0,
    "urn:ngsi-ld:BuildingZone:PUNE:BLD-SOLITAIRE-03": 2400.0,
    "BLD-SOLITAIRE-03": 2400.0,
}


class CorridorForecaster:
    """Unified inference service for corridor traffic and building energy forecasts."""

    def __init__(self):
        self.traffic_artifact = self._load_model("traffic_xgb_v1.joblib")
        self.traffic_artifacts: Dict[int, Optional[Dict[str, Any]]] = {
            15: self.traffic_artifact,
            30: self._load_model("traffic_xgb_v1_30m.joblib"),
            60: self._load_model("traffic_xgb_v1_60m.joblib"),
        }
        self.energy_artifact = self._load_model("energy_xgb_v1.joblib")

    def _load_model(self, filename: str) -> Optional[Dict[str, Any]]:
        path = MODELS_DIR / filename
        if path.exists():
            try:
                return joblib.load(path)
            except Exception as e:
                print(f"[!] Warning: failed loading {filename}: {e}")
                return None
        return None

    def predict_traffic_speed(
        self,
        segment_id: str,
        current_speed: Optional[float] = None,
        speed_history: Optional[List[float]] = None,
        ambient_temp_c: Optional[float] = None,
        now_utc: Optional[datetime] = None,
        utc_offset_minutes: Optional[int] = None,
        max_speed_kmh: Optional[float] = None,
        min_speed_kmh: float = 5.0,
        horizon_minutes: int = 15,
    ) -> Dict[str, Any]:
        """
        Generates an N-minute ahead speed prediction (15m, 30m, or 60m) for a road segment.
        Returns point estimate, quantile bounds, conformal intervals, lag provenance, and PREDICTED provenance.
        """
        if horizon_minutes not in (15, 30, 60):
            raise ValueError(f"Unsupported traffic speed forecast horizon: {horizon_minutes}m. Choose 15, 30, or 60.")
        active_artifact = (
            self.traffic_artifact
            if horizon_minutes == 15
            else self.traffic_artifacts.get(horizon_minutes)
        )
        now_utc = ensure_utc_datetime(now_utc)
        target_utc = now_utc + timedelta(minutes=horizon_minutes)
        offset_minutes = get_corridor_utc_offset_minutes(utc_offset_minutes)

        lower_bound = float(max(0.0, min_speed_kmh))
        upper_bound = (
            float(np.clip(float(max_speed_kmh), lower_bound + 1.0, 120.0))
            if max_speed_kmh is not None
            else 55.0
        )
        quantile_upper_bound = float(max(120.0, upper_bound))
        effective_temp_c = 29.5 if ambient_temp_c is None else float(ambient_temp_c)

        valid_history: List[float] = []
        if speed_history is not None:
            for val in speed_history:
                if val is not None and math.isfinite(float(val)):
                    valid_history.append(float(val))

        input_omitted = current_speed is None
        if input_omitted:
            if valid_history:
                effective_speed = valid_history[-1]
            elif max_speed_kmh is not None:
                effective_speed = round(upper_bound * 0.55, 2)
            else:
                effective_speed = 24.5
        else:
            effective_speed = float(current_speed)

        has_observed_history = len(valid_history) >= 2
        if has_observed_history:
            hist = list(valid_history)
            if not input_omitted and abs(hist[-1] - effective_speed) > 1e-6:
                hist.append(effective_speed)
            if len(hist) < 13:
                hist = [hist[0]] * (13 - len(hist)) + hist
            elif len(hist) > 13:
                hist = hist[-13:]
        else:
            hist = [effective_speed] * 13

        row_dict = extract_traffic_features_row(
            hist,
            now_utc,
            effective_temp_c,
            utc_offset_minutes=offset_minutes,
        )
        lag_degraded = not has_observed_history
        lag_provenance = {
            "source": "OBSERVED_HISTORY" if has_observed_history else "SYNTHESIZED_SCALAR",
            "degraded": lag_degraded,
            "historyPoints": len(valid_history) if has_observed_history else 1,
            "lag5mKmh": round(float(row_dict["speed_lag_5m"]), 2),
            "lag15mKmh": round(float(row_dict["speed_lag_15m"]), 2),
            "lag30mKmh": round(float(row_dict["speed_lag_30m"]), 2),
            "lag60mKmh": round(float(row_dict["speed_lag_60m"]), 2),
            "rollingStd30mKmh": round(float(row_dict["speed_roll_std_30m"]), 3),
            "rollingMin60mKmh": round(float(row_dict["speed_roll_min_60m"]), 2),
            "rollingMax60mKmh": round(float(row_dict["speed_roll_max_60m"]), 2),
            "speedBoundMinKmh": round(lower_bound, 2),
            "speedBoundMaxKmh": round(upper_bound, 2),
            "ambientTempC": round(effective_temp_c, 1),
        }

        # Fallback if artifact is not loaded
        if not active_artifact:
            fallback_upper = upper_bound if max_speed_kmh is not None else 50.0
            fallback_lower = max(lower_bound, 10.0) if fallback_upper > 10.0 else lower_bound
            pred = float(np.clip(effective_speed * 0.95, fallback_lower, fallback_upper))
            c_lower = round(max(0.0, pred - 3.5), 2)
            c_upper = round(min(upper_bound, pred + 3.5), 2)
            notice_parts = []
            if input_omitted:
                notice_parts.append(
                    "Degraded heuristic fallback: model artifact unavailable and current speed observation was omitted."
                )
            else:
                notice_parts.append(
                    "Heuristic fallback: model artifact unavailable. No holdout evaluation metrics computed."
                )
            if lag_degraded:
                notice_parts.append(
                    "Lag provenance degraded: 5m-60m speed lags were synthesized without multi-point history."
                )
            return {
                "entityId": segment_id,
                "targetMetric": "averageSpeedKmh",
                "sourceMode": "PREDICTED",
                "generatedAt": now_utc.isoformat(),
                "targetTimestamp": target_utc.isoformat(),
                "horizonMinutes": horizon_minutes,
                "predictedValue": round(pred, 2),
                "confidenceLower": c_lower,
                "confidenceUpper": c_upper,
                "rawPredictedValue": round(pred, 2),
                "rawConfidenceLower": c_lower,
                "rawConfidenceUpper": c_upper,
                "boundClipped": False,
                "conformalIntervals": ConformalPredictionCalibrator.get_traffic_intervals(pred),
                "lagProvenance": lag_provenance,
                "unit": "km/h",
                "modelVersion": "traffic-heuristic-fallback",
                "inputQualityStatus": "DEGRADED",
                "baselineComparison": {
                    "persistenceValue": None if input_omitted else round(effective_speed, 2),
                    "modelTestMae": None,
                    "persistenceMae": None,
                    "accuracyGainPct": None
                },
                "localityNotice": " ".join(notice_parts),
            }

        # Construct single-row feature dataframe strictly matching training features in civil time
        X_input = pd.DataFrame([row_dict])[FEATURE_COLUMNS]
        
        # Primary prediction & Quantile bounds
        raw_pred = float(active_artifact["model"].predict(X_input)[0])
        raw_p10 = float(active_artifact["model_p10"].predict(X_input)[0])
        raw_p90 = float(active_artifact["model_p90"].predict(X_input)[0])

        # Physical feasibility clamp parameterized by segment free-flow / speed limit
        pred = float(np.clip(raw_pred, lower_bound, upper_bound))
        # Quantile bounds respect physical domain feasibility (0 to max(120, upper_bound) km/h)
        p10 = float(np.clip(raw_p10, 0.0, quantile_upper_bound))
        p90 = float(np.clip(raw_p90, 0.0, quantile_upper_bound))

        # Enforce quantile monotonicity: p10 <= pred <= p90
        p10_monotone = min(p10, pred)
        p90_monotone = max(p90, pred)

        bound_clipped = bool(
            raw_pred != pred
            or raw_p10 != p10_monotone
            or raw_p90 != p90_monotone
        )
        p10 = p10_monotone
        p90 = p90_monotone

        # Conformal prediction intervals & local feature attributions
        conformal = ConformalPredictionCalibrator.get_traffic_intervals(
            pred,
            calibration=active_artifact.get("conformal_calibration"),
        )
        explanation = LocalModelExplainer.explain_prediction(
            active_artifact["model"],
            X_input,
            FEATURE_COLUMNS,
            top_k=5,
            displayed_prediction=pred,
        )

        quality_status = "VALID"
        if input_omitted:
            quality_status = "DEGRADED"
        elif not explanation.get("available", True) or explanation.get("error"):
            quality_status = "DEGRADED"

        if input_omitted:
            locality_notice = (
                f"Degraded forecast: current speed observation was omitted; substituted {effective_speed:.1f} km/h baseline. "
                "Lag provenance degraded: speed lag history was synthesized."
            )
        else:
            base_caveat = str(active_artifact.get("locality_caveat", "")).strip()
            if lag_degraded:
                lag_note = (
                    "Lag provenance degraded: recent multi-point speed history unavailable; "
                    "5m-60m lags and rolling volatility were synthesized from a single scalar speed."
                )
                locality_notice = f"{base_caveat} {lag_note}".strip() if base_caveat else lag_note
            else:
                locality_notice = base_caveat

        return {
            "entityId": segment_id,
            "targetMetric": "averageSpeedKmh",
            "sourceMode": "PREDICTED",
            "generatedAt": now_utc.isoformat(),
            "targetTimestamp": target_utc.isoformat(),
            "horizonMinutes": horizon_minutes,
            "predictedValue": round(pred, 2),
            "confidenceLower": round(p10, 2),
            "confidenceUpper": round(p90, 2),
            "rawPredictedValue": round(raw_pred, 2),
            "rawConfidenceLower": round(raw_p10, 2),
            "rawConfidenceUpper": round(raw_p90, 2),
            "boundClipped": bound_clipped,
            "conformalIntervals": conformal,
            "lagProvenance": lag_provenance,
            "explanation": explanation,
            "unit": "km/h",
            "modelVersion": active_artifact.get("model_id", "traffic-xgb-v1"),
            "inputQualityStatus": quality_status,
            "baselineComparison": {
                "persistenceValue": None if input_omitted else round(effective_speed, 2),
                "modelTestMae": active_artifact["metrics"]["test_mae"],
                "persistenceMae": active_artifact["metrics"]["persistence_mae"],
                "accuracyGainPct": active_artifact["metrics"]["improvement_vs_persistence_pct"]
            },
            "localityNotice": locality_notice
        }

    def predict_building_energy(
        self,
        building_id: str,
        current_kw: Optional[float] = None,
        kw_history: Optional[List[float]] = None,
        ambient_temp_c: float = 30.5,
        contract_kw: Optional[float] = None,
        now_utc: Optional[datetime] = None,
        utc_offset_minutes: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Generates a 60-minute ahead active power demand forecast for a commercial building.
        """
        now_utc = ensure_utc_datetime(now_utc)
        target_utc = now_utc + timedelta(minutes=60)
        offset_minutes = get_corridor_utc_offset_minutes(utc_offset_minutes)

        is_registered = building_id in FACILITY_CONTRACT_KW
        contract_demand: Optional[float] = None
        peak_threshold: Optional[float] = None

        active_capacity: Optional[float] = None
        if contract_kw is not None:
            active_capacity = float(contract_kw)
        elif is_registered:
            active_capacity = float(FACILITY_CONTRACT_KW[building_id])

        if active_capacity is not None:
            contract_demand = active_capacity
            peak_threshold = round(active_capacity * 0.85, 1)

        input_omitted = current_kw is None
        if input_omitted:
            if active_capacity is not None:
                effective_kw = active_capacity * 0.65
            else:
                effective_kw = 4200.0
        else:
            effective_kw = float(current_kw)

        if not self.energy_artifact:
            pred = max(1200.0, effective_kw * 1.02)
            c_lower = round(pred * 0.92, 1)
            c_upper = round(pred * 1.08, 1)
            is_peak = bool(pred >= peak_threshold) if peak_threshold is not None else False
            notice = (
                "Degraded heuristic fallback: model artifact unavailable and current load observation was omitted."
                if input_omitted else
                "Heuristic fallback: model artifact unavailable. No holdout evaluation metrics computed."
            )
            return {
                "entityId": building_id,
                "targetMetric": "activePowerKw",
                "sourceMode": "PREDICTED",
                "generatedAt": now_utc.isoformat(),
                "targetTimestamp": target_utc.isoformat(),
                "horizonMinutes": 60,
                "predictedValue": round(pred, 1),
                "confidenceLower": c_lower,
                "confidenceUpper": c_upper,
                "rawPredictedValue": round(pred, 1),
                "rawConfidenceLower": c_lower,
                "rawConfidenceUpper": c_upper,
                "boundClipped": False,
                "conformalIntervals": ConformalPredictionCalibrator.get_energy_intervals(pred),
                "unit": "kW",
                "modelVersion": "energy-heuristic-fallback",
                "inputQualityStatus": "DEGRADED",
                "contractDemandKw": contract_demand,
                "isPeakDemandAlert": is_peak,
                "peakThresholdKw": peak_threshold,
                "baselineComparison": {
                    "persistenceValue": None if input_omitted else round(effective_kw, 1),
                    "modelTestMae": None,
                    "persistenceMae": None,
                    "accuracyGainPct": None
                },
                "sourceLimitation": notice
            }

        # Synthesize recent lags if partial history provided (ending at current observation)
        hist = list(kw_history) if kw_history is not None else [effective_kw] * 97
        if len(hist) < 97:
            hist = [hist[0]] * (97 - len(hist)) + hist

        # Construct single-row feature dataframe strictly matching training features in civil time
        row_dict = extract_energy_features_row(
            hist,
            now_utc,
            ambient_temp_c,
            utc_offset_minutes=offset_minutes,
        )
        X_input = pd.DataFrame([row_dict])[ENERGY_FEATURE_COLUMNS]

        raw_pred = float(self.energy_artifact["model"].predict(X_input)[0])
        raw_p10 = float(self.energy_artifact["model_p10"].predict(X_input)[0])
        raw_p90 = float(self.energy_artifact["model_p90"].predict(X_input)[0])

        # Physical feasibility clamp for commercial building load (500 kW to 10000 kW)
        pred = float(np.clip(raw_pred, 500.0, 10000.0))
        p10 = float(np.clip(raw_p10, 0.0, 15000.0))
        p90 = float(np.clip(raw_p90, 0.0, 15000.0))

        # Enforce quantile monotonicity: p10 <= pred <= p90
        p10_monotone = min(p10, pred)
        p90_monotone = max(p90, pred)

        bound_clipped = bool(
            raw_pred != pred
            or raw_p10 != p10_monotone
            or raw_p90 != p90_monotone
        )
        p10 = p10_monotone
        p90 = p90_monotone

        # Dynamic Peak load alert if forecast exceeds 85% of building contract capacity
        is_peak_alert = bool(pred >= peak_threshold) if peak_threshold is not None else False

        # Conformal prediction intervals & local feature attributions
        conformal = ConformalPredictionCalibrator.get_energy_intervals(
            pred,
            calibration=self.energy_artifact.get("conformal_calibration"),
        )
        explanation = LocalModelExplainer.explain_prediction(
            self.energy_artifact["model"],
            X_input,
            ENERGY_FEATURE_COLUMNS,
            top_k=5,
            displayed_prediction=pred,
        )

        quality_status = "VALID"
        if input_omitted or not is_registered:
            quality_status = "DEGRADED"
        elif not explanation.get("available", True) or explanation.get("error"):
            quality_status = "DEGRADED"

        if not is_registered and input_omitted:
            source_limitation = "Degraded forecast: facility is not in registered catalog and current load observation was omitted."
        elif not is_registered:
            source_limitation = "Degraded forecast: facility is not in registered catalog; contract demand is unassigned."
        elif input_omitted:
            source_limitation = f"Degraded forecast: current load observation was omitted; substituted {effective_kw:.1f} kW facility baseline. Load history was synthesized."
        else:
            source_limitation = self.energy_artifact.get("source_limitation", "Demonstration facility baseline model.")

        return {
            "entityId": building_id,
            "targetMetric": "activePowerKw",
            "sourceMode": "PREDICTED",
            "generatedAt": now_utc.isoformat(),
            "targetTimestamp": target_utc.isoformat(),
            "horizonMinutes": 60,
            "predictedValue": round(pred, 1),
            "confidenceLower": round(p10, 1),
            "confidenceUpper": round(p90, 1),
            "rawPredictedValue": round(raw_pred, 1),
            "rawConfidenceLower": round(raw_p10, 1),
            "rawConfidenceUpper": round(raw_p90, 1),
            "boundClipped": bound_clipped,
            "conformalIntervals": conformal,
            "explanation": explanation,
            "unit": "kW",
            "modelVersion": self.energy_artifact.get("model_id", "energy-xgb-v1"),
            "inputQualityStatus": quality_status,
            "contractDemandKw": contract_demand,
            "isPeakDemandAlert": is_peak_alert,
            "peakThresholdKw": peak_threshold,
            "baselineComparison": {
                "persistenceValue": None if input_omitted else round(effective_kw, 1),
                "modelTestMae": self.energy_artifact["metrics"]["test_mae"],
                "persistenceMae": self.energy_artifact["metrics"]["persistence_mae"],
                "accuracyGainPct": self.energy_artifact["metrics"]["improvement_vs_persistence_pct"]
            },
            "sourceLimitation": source_limitation
        }
