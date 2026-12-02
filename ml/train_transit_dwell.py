"""
train_transit_dwell.py

Trains the XGBoost stochastic disturbance regressor (epsilon) and calibrates
finite-sample split-conformal prediction intervals (80% and 90%) for transit
stop dynamic dwell time forecasting (TASK-06).

Evaluates strictly on a chronological 80/10/10 split with purge embargo against
a stop-level persistence baseline and saves both joblib and JSON summary artifacts.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import joblib
import numpy as np
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from xgboost import XGBRegressor

from ml.conformal_calibrator import ConformalPredictionCalibrator
from ml.pipelines.transit_dwell_pipeline import (
    BETA_BOARDING_SEC_PER_PAX,
    DEFAULT_PLATFORM_AREA_M2,
    GAMMA_ALIGHTING_SEC_PER_PAX,
    SURGE_DENSITY_THRESHOLD_PAX_M2,
    T_DOOR_SEC,
    TRANSIT_DWELL_FEATURE_COLUMNS,
    TSP_HOLD_LEAD_SEC,
    chronological_transit_split,
    generate_transit_dwell_dataset,
)

ARTIFACTS_DIR = ROOT_DIR / "artifacts" / "models"
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
JSON_MODELS_DIR = ROOT_DIR / "ml" / "models"
JSON_MODELS_DIR.mkdir(parents=True, exist_ok=True)

JOBLIB_FILENAME = "transit_dwell_xgb_v1.joblib"
JSON_FILENAME = "xgb_transit_dwell.json"


def train_transit_dwell_forecaster(
    days: int = 35,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Trains chronological XGBoost residual disturbance forecaster paired with
    calibrated conformal intervals and persistence baseline validation.
    """
    dataset = generate_transit_dwell_dataset(days=days, seed=seed)
    train_df, val_df, test_df = chronological_transit_split(
        dataset,
        train_pct=0.80,
        val_pct=0.10,
        embargo_steps=4,
    )

    X_train = train_df[TRANSIT_DWELL_FEATURE_COLUMNS]
    y_train_eps = train_df["epsilon_residual_sec"].to_numpy(dtype=float)

    X_val = val_df[TRANSIT_DWELL_FEATURE_COLUMNS]
    y_val_total = val_df["target_dwell_sec"].to_numpy(dtype=float)
    base_val = val_df["physics_base_dwell_sec"].to_numpy(dtype=float)

    X_test = test_df[TRANSIT_DWELL_FEATURE_COLUMNS]
    y_test_total = test_df["target_dwell_sec"].to_numpy(dtype=float)
    base_test = test_df["physics_base_dwell_sec"].to_numpy(dtype=float)
    y_persist_test = test_df["persistence_dwell_sec"].to_numpy(dtype=float)

    # Monotone constraint: crowd count, boarding passengers, and density cannot reduce dwell
    monotone_constraints = (1, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0)
    reg = XGBRegressor(
        n_estimators=160,
        max_depth=4,
        learning_rate=0.05,
        subsample=0.85,
        colsample_bytree=0.90,
        objective="reg:squarederror",
        monotone_constraints=monotone_constraints,
        random_state=seed,
        n_jobs=4,
    )
    reg.fit(X_train, y_train_eps)

    val_eps_pred = np.clip(reg.predict(X_val), 0.0, 45.0)
    val_total_pred = base_val + val_eps_pred

    test_eps_pred = np.clip(reg.predict(X_test), 0.0, 45.0)
    test_total_pred = base_test + test_eps_pred

    test_mae = float(mean_absolute_error(y_test_total, test_total_pred))
    test_rmse = float(root_mean_squared_error(y_test_total, test_total_pred))
    persist_mae = float(mean_absolute_error(y_test_total, y_persist_test))
    persist_rmse = float(root_mean_squared_error(y_test_total, y_persist_test))
    imp_pct = (
        round(((persist_mae - test_mae) / persist_mae) * 100.0, 2)
        if persist_mae > 1e-6
        else 0.0
    )

    conformal_summary = ConformalPredictionCalibrator.fit_calibration_summary(
        calibration_residuals=(y_val_total - val_total_pred),
        test_residuals=(y_test_total - test_total_pred),
        calibration_split="validation",
        test_split="test",
    )

    metrics_payload: Dict[str, Any] = {
        "testMAE": round(test_mae, 4),
        "testRMSE": round(test_rmse, 4),
        "baselineMAE": round(persist_mae, 4),
        "baselineRMSE": round(persist_rmse, 4),
        "improvementVsPersistencePct": imp_pct,
        "trainSamples": int(len(train_df)),
        "valSamples": int(len(val_df)),
        "testSamples": int(len(test_df)),
    }

    trained_at = datetime.now(timezone.utc).isoformat()
    artifact_bundle: Dict[str, Any] = {
        "model_id": "transit-dwell-xgb-v1",
        "domain": "TRAFFIC",
        "target_metric": "expectedDwellSec",
        "horizon_minutes": 15,
        "unit": "seconds",
        "status": "APPROVED_FOR_DEMO",
        "trained_at": trained_at,
        "split_strategy": "chronological_80_10_10_embargo_4_steps",
        "features": list(TRANSIT_DWELL_FEATURE_COLUMNS),
        "physics_params": {
            "t_door_sec": T_DOOR_SEC,
            "beta_boarding_sec_per_pax": BETA_BOARDING_SEC_PER_PAX,
            "gamma_alighting_sec_per_pax": GAMMA_ALIGHTING_SEC_PER_PAX,
            "default_platform_area_m2": DEFAULT_PLATFORM_AREA_M2,
            "surge_density_threshold_pax_m2": SURGE_DENSITY_THRESHOLD_PAX_M2,
            "tsp_hold_lead_sec": TSP_HOLD_LEAD_SEC,
        },
        "residual_model": reg,
        "conformal_calibration": conformal_summary,
        "metrics": metrics_payload,
        "locality_caveat": (
            "Calibrated on multimodal corridor transit dwell profiles combining deterministic boarding/alighting physics "
            "with XGBoost disturbance estimation and finite-sample conformal bounds."
        ),
    }

    joblib_path = ARTIFACTS_DIR / JOBLIB_FILENAME
    joblib.dump(artifact_bundle, joblib_path, compress=3)

    json_summary = {
        "modelId": artifact_bundle["model_id"],
        "domain": artifact_bundle["domain"],
        "targetMetric": artifact_bundle["target_metric"],
        "horizonMinutes": artifact_bundle["horizon_minutes"],
        "unit": artifact_bundle["unit"],
        "status": artifact_bundle["status"],
        "trainedAt": trained_at,
        "splitStrategy": artifact_bundle["split_strategy"],
        "features": artifact_bundle["features"],
        "physicsParams": artifact_bundle["physics_params"],
        "metrics": metrics_payload,
        "conformalCalibration": artifact_bundle["conformal_calibration"],
    }
    json_path = JSON_MODELS_DIR / JSON_FILENAME
    json_path.write_text(json.dumps(json_summary, indent=2), encoding="utf-8")

    return {
        "joblibPath": str(joblib_path),
        "jsonPath": str(json_path),
        "metrics": metrics_payload,
        "conformalCalibration": artifact_bundle["conformal_calibration"],
    }


if __name__ == "__main__":
    result = train_transit_dwell_forecaster()
    print(json.dumps(result["metrics"], indent=2))
