"""
queue_forecast_service.py

Multi-horizon quantile queue length & spillback inference service (15, 30, 45, 60 min).
Loads trained P10/P50/P90 XGBoost quantile artifacts, enforces monotonic quantile ordering,
computes validation-calibrated conformal intervals and spillback probabilities, and
extracts top-5 TreeSHAP local feature attributions per prediction.
"""

from __future__ import annotations

import math
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import joblib
import numpy as np

from backend.core.config import settings
from ml.explainer import LocalModelExplainer
from ml.features.civil_time import ensure_utc_datetime
from ml.pipelines.queue_feature_pipeline import (
    QUEUE_FEATURE_COLUMNS,
    QUEUE_HORIZONS_MINUTES,
    extract_queue_features_row,
    normalize_segment_key,
    resolve_topology_neighbors,
)

ARTIFACTS_DIR = ROOT_DIR / "artifacts" / "models"
DEFAULT_QUEUE_ARTIFACT = "quantile_queue_xgb_v1.joblib"
ADVISORY_NOTICE = (
    "Advisory forecast only (non-actuating). Queue projections and spillback risk "
    "require human signal engineering review before any field timing changes."
)


def _compute_spillback_probability(
    q10_m: float,
    q50_m: float,
    q90_m: float,
    storage_meters: float,
) -> float:
    """
    Estimates spillback risk probability P(spillback) from predicted quantile envelope
    against approach storage capacity, rising smoothly past the 0.72 storage onset threshold.
    """
    cap_m = max(30.0, float(storage_meters))
    onset_m = 0.72 * cap_m
    scale_m = max(18.0, (float(q90_m) - float(q10_m)) * 0.75, cap_m * 0.14)
    z = (float(q50_m) - onset_m) / scale_m
    prob = 1.0 / (1.0 + math.exp(-max(-10.0, min(10.0, z))))
    return round(float(max(0.0, min(1.0, prob))), 4)


def _fetch_latest_segment_state(segment_id: str) -> Dict[str, Optional[float]]:
    """
    Best-effort read-only lookup of current observed/replayed segment metrics from SQLite
    without mutating state. Returns empty defaults when unavailable.
    """
    try:
        db_path = settings.resolved_sqlite_path
        if not db_path.exists():
            return {}
        seg_short = normalize_segment_key(segment_id)
        with sqlite3.connect(str(db_path)) as conn:
            conn.row_factory = sqlite3.Row
            cur = conn.cursor()
            cur.execute(
                """
                SELECT average_speed_kmh, vehicle_flow_per_hour, congestion_index,
                       queue_length_meters, quality_flag
                FROM entity_current_state
                WHERE entity_id = ? OR entity_id LIKE ?
                LIMIT 1
                """,
                (segment_id, f"%:{seg_short}"),
            )
            row = cur.fetchone()
            if not row:
                return {}
            return {
                "speed": float(row["average_speed_kmh"]) if row["average_speed_kmh"] is not None else None,
                "flow": float(row["vehicle_flow_per_hour"]) if row["vehicle_flow_per_hour"] is not None else None,
                "queue": float(row["queue_length_meters"]) if row["queue_length_meters"] is not None else None,
            }
    except Exception:
        return {}


def _build_conformal_band(
    p50_val: float,
    conformal_summary: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Formats held-out conformal 80% and 90% intervals around the point forecast."""
    if not isinstance(conformal_summary, dict) or not conformal_summary.get("available"):
        return {
            "available": False,
            "reason": "Interval unavailable: holdout conformal calibration missing.",
            "interval80": None,
            "interval90": None,
        }

    quantiles = conformal_summary.get("quantiles", {})
    cov = conformal_summary.get("empiricalCoverage", {})

    def _band(level: str) -> Optional[Dict[str, Any]]:
        q_entry = quantiles.get(level)
        if not isinstance(q_entry, dict) or q_entry.get("quantile") is None:
            return None
        margin = float(q_entry["quantile"])
        cov_entry = cov.get(level, {}) if isinstance(cov, dict) else {}
        return {
            "lower": round(max(0.0, p50_val - margin), 2),
            "upper": round(p50_val + margin, 2),
            "margin": round(margin, 2),
            "empiricalTestCoverage": cov_entry.get("empiricalTestCoverage"),
        }

    return {
        "available": True,
        "method": conformal_summary.get("method", "split_conformal_discrete_order_statistic"),
        "calibrationSamples": conformal_summary.get("calibrationSamples"),
        "testSamples": conformal_summary.get("testSamples"),
        "interval80": _band("80"),
        "interval90": _band("90"),
    }


class QueueLengthForecaster:
    """
    Multi-horizon quantile queue length forecaster using trained XGBoost pinball regressors,
    topological corridor graph context, split-conformal intervals, and TreeSHAP attributions.
    """

    def __init__(self, artifact_path: Optional[Path] = None) -> None:
        self._artifact_path = artifact_path if artifact_path is not None else (ARTIFACTS_DIR / DEFAULT_QUEUE_ARTIFACT)
        self.artifact: Optional[Dict[str, Any]] = self._load_artifact(self._artifact_path)

    def _load_artifact(self, path: Path) -> Optional[Dict[str, Any]]:
        if not path.exists():
            return None
        try:
            loaded = joblib.load(path)
            return loaded if isinstance(loaded, dict) else None
        except Exception:
            return None

    def get_model_metadata(self) -> Dict[str, Any]:
        """Returns model metadata compatible with ForecastService.list_models()."""
        if not isinstance(self.artifact, dict):
            return {
                "modelId": "xgb-quantile-queue-fallback",
                "domain": "TRAFFIC",
                "targetMetric": "queueLengthMeters",
                "horizonMinutes": 60,
                "unit": "meters",
                "status": "FALLBACK",
                "testMae": None,
                "testRmse": None,
                "improvementVsPersistencePct": None,
                "trainedAt": "",
                "localityCaveat": "Queue quantile model artifact unavailable.",
            }

        metrics = self.artifact.get("metrics", {})
        h30 = metrics.get(30) or metrics.get("30") or (next(iter(metrics.values())) if metrics else {})
        return {
            "modelId": str(self.artifact.get("model_id", "xgb-quantile-queue-v1.4")),
            "domain": str(self.artifact.get("domain", "TRAFFIC")),
            "targetMetric": str(self.artifact.get("target_metric", "queueLengthMeters")),
            "horizonMinutes": 60,
            "unit": str(self.artifact.get("unit", "meters")),
            "status": str(self.artifact.get("status", "APPROVED_FOR_DEMO")),
            "testMae": h30.get("testMAE"),
            "testRmse": h30.get("testRMSE"),
            "improvementVsPersistencePct": h30.get("improvementVsPersistencePct"),
            "trainedAt": str(self.artifact.get("trained_at", "")),
            "localityCaveat": str(self.artifact.get("locality_caveat", "")),
        }

    def predict_queue(
        self,
        segment_id: str,
        horizon_minutes: int = 30,
        current_queue_meters: Optional[float] = None,
        queue_history_meters: Optional[List[float]] = None,
        volume_capacity_ratio: Optional[float] = None,
        storage_meters: Optional[float] = None,
        rainfall_intensity_mmh: float = 0.0,
        visibility_km: float = 10.0,
        now_utc: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        """
        Generates quantile queue length forecasts (q10/q50/q90), spillback risk,
        conformal intervals, and top-5 TreeSHAP attributions for a corridor segment.
        """
        if int(horizon_minutes) not in QUEUE_HORIZONS_MINUTES:
            raise ValueError(
                f"Unsupported horizon_minutes={horizon_minutes}; allowed horizons are {QUEUE_HORIZONS_MINUTES}."
            )

        ref_now = ensure_utc_datetime(now_utc)
        topo = resolve_topology_neighbors(segment_id)
        db_state = _fetch_latest_segment_state(segment_id)

        eff_storage = float(storage_meters) if storage_meters is not None else float(topo["storage_meters"])
        if current_queue_meters is not None:
            q_cur = max(0.0, float(current_queue_meters))
        elif db_state.get("queue") is not None:
            q_cur = max(0.0, float(db_state["queue"] or 0.0))
        else:
            q_cur = 38.0

        if volume_capacity_ratio is not None:
            vc = float(volume_capacity_ratio)
        elif db_state.get("flow") is not None:
            vc = float(db_state["flow"] or 1800.0) / max(1.0, float(topo["capacity_vph"]))
        else:
            vc = 0.58

        upstream_state = _fetch_latest_segment_state(str(topo.get("upstream_l1") or ""))
        downstream_state = _fetch_latest_segment_state(str(topo.get("downstream_l1") or ""))

        input_df = extract_queue_features_row(
            current_queue_m=q_cur,
            queue_history_m=queue_history_meters,
            volume_capacity_ratio=vc,
            upstream_speed_l1=float(upstream_state.get("speed") or 36.0),
            upstream_density_l1=max(5.0, vc * 42.0),
            upstream_queue_l1=upstream_state.get("queue"),
            upstream_speed_l2=38.0,
            upstream_density_l2=max(4.0, vc * 36.0),
            downstream_speed_l1=float(downstream_state.get("speed") or 37.0),
            downstream_queue_l1=downstream_state.get("queue"),
            rainfall_intensity_mmh=rainfall_intensity_mmh,
            visibility_km=visibility_km,
            now_utc=ref_now,
        )

        horizon_entries: List[Dict[str, Any]] = []
        selected_entry: Optional[Dict[str, Any]] = None
        selected_explanation: Dict[str, Any] = {"available": False, "topContributors": []}
        selected_conformal: Dict[str, Any] = {"available": False, "interval80": None, "interval90": None}
        selected_eval: Dict[str, Any] = {}

        if isinstance(self.artifact, dict) and isinstance(self.artifact.get("models"), dict):
            models_map = self.artifact["models"]
            metrics_map = self.artifact.get("metrics", {})
            conformal_map = self.artifact.get("conformal_calibrations", {})
            feature_cols = list(self.artifact.get("features") or QUEUE_FEATURE_COLUMNS)

            for h in QUEUE_HORIZONS_MINUTES:
                h_models = models_map.get(h) or models_map.get(str(h))
                if not isinstance(h_models, dict):
                    continue
                raw_q10 = float(h_models["p10"].predict(input_df[feature_cols])[0])
                raw_q50 = float(h_models["p50"].predict(input_df[feature_cols])[0])
                raw_q90 = float(h_models["p90"].predict(input_df[feature_cols])[0])

                # Enforce strict non-negative quantile ordering: q10 <= q50 <= q90
                q10_val, q50_val, q90_val = sorted(
                    [max(0.0, raw_q10), max(0.0, raw_q50), max(0.0, raw_q90)]
                )
                spill_prob = _compute_spillback_probability(q10_val, q50_val, q90_val, eff_storage)
                target_iso = (ref_now + timedelta(minutes=h)).isoformat()
                h_conf = _build_conformal_band(q50_val, conformal_map.get(h) or conformal_map.get(str(h)))
                h_metrics = metrics_map.get(h) or metrics_map.get(str(h)) or {}

                entry = {
                    "horizonMinutes": h,
                    "forecastTimestamp": target_iso,
                    "queueForecastMeters": {
                        "q10": round(q10_val, 2),
                        "q50": round(q50_val, 2),
                        "q90": round(q90_val, 2),
                    },
                    "spillbackProbability": spill_prob,
                    "conformalInterval90": (
                        [h_conf["interval90"]["lower"], h_conf["interval90"]["upper"]]
                        if h_conf.get("available") and isinstance(h_conf.get("interval90"), dict)
                        else [round(q10_val, 2), round(q90_val, 2)]
                    ),
                }
                horizon_entries.append(entry)

                if h == int(horizon_minutes):
                    selected_entry = entry
                    selected_conformal = h_conf
                    selected_eval = {
                        "testMAE": h_metrics.get("testMAE"),
                        "testRMSE": h_metrics.get("testRMSE"),
                        "baselineMAE": h_metrics.get("baselineMAE"),
                        "improvementVsPersistencePct": h_metrics.get("improvementVsPersistencePct"),
                    }
                    selected_explanation = LocalModelExplainer.explain_prediction(
                        model=h_models["p50"],
                        input_df=input_df,
                        feature_names=feature_cols,
                        top_k=5,
                        displayed_prediction=q50_val,
                    )

        if selected_entry is None:
            # Explicit fallback envelope when artifact is absent
            q50_fb = round(max(0.0, q_cur * (0.95 + 0.1 * vc)), 2)
            q10_fb = round(max(0.0, q50_fb * 0.72), 2)
            q90_fb = round(q50_fb * 1.32, 2)
            selected_entry = {
                "horizonMinutes": int(horizon_minutes),
                "forecastTimestamp": (ref_now + timedelta(minutes=int(horizon_minutes))).isoformat(),
                "queueForecastMeters": {"q10": q10_fb, "q50": q50_fb, "q90": q90_fb},
                "spillbackProbability": _compute_spillback_probability(q10_fb, q50_fb, q90_fb, eff_storage),
                "conformalInterval90": [q10_fb, q90_fb],
            }
            if not horizon_entries:
                horizon_entries = [selected_entry]

        shap_list = [
            {
                "feature": c["feature"],
                "displayName": c.get("displayName", c["feature"]),
                "contribution": c["contribution"],
                "impact": c.get("impact"),
            }
            for c in selected_explanation.get("topContributors", [])[:5]
        ]

        model_id = (
            str(self.artifact.get("model_id", "xgb-quantile-queue-v1.4"))
            if isinstance(self.artifact, dict)
            else "xgb-quantile-queue-fallback"
        )

        return {
            "segmentId": normalize_segment_key(segment_id),
            "forecastHorizonMinutes": int(horizon_minutes),
            "generatedAt": ref_now.isoformat(),
            "forecastTimestamp": selected_entry["forecastTimestamp"],
            "queueForecastMeters": selected_entry["queueForecastMeters"],
            "spillbackProbability": selected_entry["spillbackProbability"],
            "storageMeters": round(eff_storage, 1),
            "baselinePersistenceMeters": round(q_cur, 2),
            "shapAttributions": shap_list,
            "explanation": selected_explanation,
            "conformalIntervals": selected_conformal,
            "horizons": horizon_entries,
            "provenance": {
                "sourceMode": "PREDICTED",
                "modelId": model_id,
                "qualityStatus": "VALID" if isinstance(self.artifact, dict) else "DEGRADED",
                "evaluationMetrics": selected_eval,
            },
            "advisoryNotice": ADVISORY_NOTICE,
        }


queue_forecast_service = QueueLengthForecaster()


def predict_queue(segment_id: str, horizon_minutes: int = 30, **kwargs: Any) -> Dict[str, Any]:
    """Convenience wrapper delegating to global QueueLengthForecaster singleton."""
    return queue_forecast_service.predict_queue(
        segment_id=segment_id,
        horizon_minutes=horizon_minutes,
        **kwargs,
    )
