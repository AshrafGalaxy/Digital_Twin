"""
train_quantile_queue.py

Multi-horizon quantile queue length & spillback training script (15, 30, 45, 60 minutes).
Fits XGBoost Quantile Regressors (alpha in {0.10, 0.50, 0.90}) using strictly
chronological 80/10/10 splits with purge embargo, evaluates Pinball loss, MAE, and
RMSE against a persistence baseline on the holdout test split, fits split-conformal
calibration intervals, and persists both portable joblib and JSON metadata artifacts.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import joblib
import numpy as np
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from xgboost import XGBRegressor

from ml.conformal_calibrator import ConformalPredictionCalibrator
from ml.pipelines.queue_feature_pipeline import (
    QUEUE_FEATURE_COLUMNS,
    QUEUE_HORIZONS_MINUTES,
    QUEUE_QUANTILE_ALPHAS,
    QUEUE_TARGET_COLUMNS,
    build_queue_features,
    chronological_queue_split,
    generate_multi_link_queue_dataset,
)

ARTIFACTS_DIR = ROOT_DIR / "artifacts" / "models"
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
JSON_MODELS_DIR = ROOT_DIR / "ml" / "models"
JSON_MODELS_DIR.mkdir(parents=True, exist_ok=True)

JOBLIB_FILENAME = "quantile_queue_xgb_v1.joblib"
JSON_FILENAME = "xgb_queue_quantile.json"


def compute_pinball_loss(y_true: np.ndarray, y_pred: np.ndarray, alpha: float) -> float:
    """Computes mean pinball (quantile) loss L_alpha(y, y_hat)."""
    diff = np.asarray(y_true, dtype=float) - np.asarray(y_pred, dtype=float)
    loss = np.maximum(alpha * diff, (alpha - 1.0) * diff)
    return float(np.mean(loss))


def train_quantile_queue_forecaster(
    days: int = 28,
    seed: int = 42,
    min_improvement_pct: float = 25.0,
) -> Dict[str, Any]:
    """
    Trains multi-horizon P10/P50/P90 XGBoost quantile queue regressors, validates >= 25%
    MAE reduction over persistence baseline on holdout test split, calibrates split-conformal
    intervals, and saves both joblib model bundle and JSON governance summary.
    """
    raw_df = generate_multi_link_queue_dataset(days=days, seed=seed)
    featured_df = build_queue_features(raw_df)
    train_df, val_df, test_df = chronological_queue_split(
        featured_df,
        train_pct=0.80,
        val_pct=0.10,
        embargo_steps=12,
    )

    X_train = train_df[QUEUE_FEATURE_COLUMNS]
    X_val = val_df[QUEUE_FEATURE_COLUMNS]
    X_test = test_df[QUEUE_FEATURE_COLUMNS]
    y_persist_test = test_df["queue_current_m"].to_numpy(dtype=float)

    models_by_horizon: Dict[int, Dict[str, XGBRegressor]] = {}
    metrics_by_horizon: Dict[int, Dict[str, Any]] = {}
    conformal_by_horizon: Dict[int, Dict[str, Any]] = {}

    for horizon_min in QUEUE_HORIZONS_MINUTES:
        target_col = QUEUE_TARGET_COLUMNS[horizon_min]
        y_train = train_df[target_col].to_numpy(dtype=float)
        y_val = val_df[target_col].to_numpy(dtype=float)
        y_test = test_df[target_col].to_numpy(dtype=float)

        horizon_models: Dict[str, XGBRegressor] = {}
        pinball_losses: Dict[str, float] = {}
        for alpha in QUEUE_QUANTILE_ALPHAS:
            q_label = f"p{int(round(alpha * 100))}"
            reg = XGBRegressor(
                n_estimators=160,
                max_depth=5,
                learning_rate=0.05,
                subsample=0.85,
                colsample_bytree=0.85,
                objective="reg:quantileerror",
                quantile_alpha=float(alpha),
                random_state=seed,
                n_jobs=-1,
            )
            reg.fit(X_train, y_train, eval_set=[(X_val, y_val)], verbose=False)
            horizon_models[q_label] = reg
            y_pred_q = np.clip(np.asarray(reg.predict(X_test), dtype=float), 0.0, None)
            pinball_losses[q_label] = round(compute_pinball_loss(y_test, y_pred_q, alpha), 4)

        models_by_horizon[horizon_min] = horizon_models

        y_pred_val_p50 = np.clip(np.asarray(horizon_models["p50"].predict(X_val), dtype=float), 0.0, None)
        y_pred_test_p50 = np.clip(np.asarray(horizon_models["p50"].predict(X_test), dtype=float), 0.0, None)
        y_pred_test_p10 = np.clip(np.asarray(horizon_models["p10"].predict(X_test), dtype=float), 0.0, None)
        y_pred_test_p90 = np.clip(np.asarray(horizon_models["p90"].predict(X_test), dtype=float), 0.0, None)

        test_mae = float(mean_absolute_error(y_test, y_pred_test_p50))
        test_rmse = float(root_mean_squared_error(y_test, y_pred_test_p50))
        persist_mae = float(mean_absolute_error(y_test, y_persist_test))
        persist_rmse = float(root_mean_squared_error(y_test, y_persist_test))

        improvement_pct = (
            ((persist_mae - test_mae) / persist_mae) * 100.0
            if persist_mae > 0.0
            else 0.0
        )
        if improvement_pct < min_improvement_pct:
            raise RuntimeError(
                f"Horizon {horizon_min}m queue P50 MAE reduction {improvement_pct:.2f}% "
                f"< required {min_improvement_pct:.2f}% (testMAE={test_mae:.2f}m, baselineMAE={persist_mae:.2f}m)."
            )

        conformal_summary = ConformalPredictionCalibrator.fit_calibration_summary(
            calibration_residuals=(y_val - y_pred_val_p50),
            test_residuals=(y_test - y_pred_test_p50),
            calibration_split="validation",
            test_split="test",
        )
        conformal_by_horizon[horizon_min] = conformal_summary

        q_ordered_pct = float(
            np.mean((y_pred_test_p10 <= y_pred_test_p50) & (y_pred_test_p50 <= y_pred_test_p90)) * 100.0
        )
        metrics_by_horizon[horizon_min] = {
            "horizonMinutes": int(horizon_min),
            "testMAE": round(test_mae, 2),
            "testRMSE": round(test_rmse, 2),
            "baselineMAE": round(persist_mae, 2),
            "baselineRMSE": round(persist_rmse, 2),
            "improvementVsPersistencePct": round(improvement_pct, 2),
            "pinballLoss": pinball_losses,
            "quantileMonotonicityPct": round(q_ordered_pct, 2),
        }

    # Store training feature distribution samples for PSI drift monitoring
    psi_reference: Dict[str, List[float]] = {
        col: [round(float(v), 4) for v in train_df[col].iloc[::4].tolist()[:400]]
        for col in ("queue_current_m", "volume_capacity_ratio", "upstream_queue_l1", "rainfall_intensity_mmh")
    }

    trained_at = datetime.now(timezone.utc).isoformat()
    artifact: Dict[str, Any] = {
        "model_id": "xgb-quantile-queue-v1.4",
        "domain": "TRAFFIC",
        "target_metric": "queueLengthMeters",
        "unit": "meters",
        "horizons_minutes": list(QUEUE_HORIZONS_MINUTES),
        "quantiles": list(QUEUE_QUANTILE_ALPHAS),
        "features": list(QUEUE_FEATURE_COLUMNS),
        "models": models_by_horizon,
        "metrics": metrics_by_horizon,
        "conformal_calibrations": conformal_by_horizon,
        "psi_reference": psi_reference,
        "split_sizes": {
            "train": int(len(train_df)),
            "validation": int(len(val_df)),
            "test": int(len(test_df)),
        },
        "trained_at": trained_at,
        "status": "APPROVED_FOR_DEMO",
        "locality_caveat": (
            "Multi-horizon quantile queue forecaster trained on synthesized 5-minute corridor "
            "shockwave and precipitation series; non-actuating advisory predictions only."
        ),
    }

    joblib_path = ARTIFACTS_DIR / JOBLIB_FILENAME
    joblib.dump(artifact, joblib_path)

    json_summary = {
        "modelId": artifact["model_id"],
        "domain": artifact["domain"],
        "targetMetric": artifact["target_metric"],
        "unit": artifact["unit"],
        "horizonsMinutes": artifact["horizons_minutes"],
        "quantiles": artifact["quantiles"],
        "features": artifact["features"],
        "metricsByHorizon": {str(k): v for k, v in metrics_by_horizon.items()},
        "conformalCalibrations": {str(k): v for k, v in conformal_by_horizon.items()},
        "splitSizes": artifact["split_sizes"],
        "trainedAt": trained_at,
        "status": artifact["status"],
        "joblibArtifact": f"artifacts/models/{JOBLIB_FILENAME}",
        "localityCaveat": artifact["locality_caveat"],
    }
    json_path = JSON_MODELS_DIR / JSON_FILENAME
    json_path.write_text(json.dumps(json_summary, indent=2), encoding="utf-8")
    print(f"[OK] Saved queue quantile bundle to {joblib_path} and metadata to {json_path}")
    return artifact


if __name__ == "__main__":
    trained = train_quantile_queue_forecaster()
    for h, m in trained["metrics"].items():
        print(
            f"  +{h}m: testMAE={m['testMAE']}m vs persistence={m['baselineMAE']}m "
            f"(+{m['improvementVsPersistencePct']}%)"
        )
