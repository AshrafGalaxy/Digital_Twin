"""
evaluation_service.py

Benchmark service for evaluating saved forecasting models against:
1. Chronological holdout splits of deterministic calibration reference series.
2. Live/replayed database telemetry windows (`traffic_observations` & `energy_observations`)
   scoped by `study_area_id` whenever sufficient historical rows are persisted.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Coroutine, Dict, List, Optional, Tuple, TypeVar
import numpy as np
import pandas as pd
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.constants import SourceMode
from backend.core.database import AsyncSessionLocal
from ml.features.traffic_features import (
    FEATURE_COLUMNS,
    TARGET_COLUMN,
    generate_corridor_traffic_history,
    build_traffic_features,
    chronological_split,
)
from ml.features.energy_features import (
    ENERGY_FEATURE_COLUMNS,
    ENERGY_TARGET_COLUMN,
    generate_building_energy_history,
    build_energy_features,
    chronological_energy_split,
)
from ml.inference.forecaster import CorridorForecaster
from ml.conformal_calibrator import ConformalPredictionCalibrator

REFERENCE_STUDY_AREA_ID = "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR"

# Synchronized with the saved 80/10/10 artifact fits.
_SPEED_SERIES_DAYS = 21
_LOAD_SERIES_DAYS = 35
_FIT_TRAIN_PCT = 0.80
_FIT_VAL_PCT = 0.10
_SERIES_SEED = 42
_MIN_DB_EVAL_WINDOWS = 5

_T = TypeVar("_T")


def _run_coro_sync(coro: Coroutine[Any, Any, _T]) -> _T:
    """Safely executes an async coroutine from synchronous callers or inside an active loop."""
    try:
        asyncio.get_running_loop()
        with ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(asyncio.run, coro).result()
    except RuntimeError:
        return asyncio.run(coro)


def score_forecast_holdout(y_true: Any, y_pred: Any, y_persistence: Any) -> Dict[str, Any]:
    """MAE, RMSE, and R-squared on one holdout. R-squared is not floored at zero."""
    y_true_arr = np.asarray(y_true, dtype=float)
    y_pred_arr = np.asarray(y_pred, dtype=float)
    y_pers_arr = np.asarray(y_persistence, dtype=float)
    mae = float(np.mean(np.abs(y_true_arr - y_pred_arr)))
    rmse = float(np.sqrt(np.mean((y_true_arr - y_pred_arr) ** 2)))
    mape = float(np.mean(np.abs((y_true_arr - y_pred_arr) / np.maximum(y_true_arr, 1e-5))) * 100.0)
    pers_mae = float(np.mean(np.abs(y_true_arr - y_pers_arr)))
    pers_rmse = float(np.sqrt(np.mean((y_true_arr - y_pers_arr) ** 2)))
    ss_res = float(np.sum((y_true_arr - y_pred_arr) ** 2))
    ss_tot = float(np.sum((y_true_arr - np.mean(y_true_arr)) ** 2))
    r2 = float(1.0 - (ss_res / max(ss_tot, 1e-5)))
    skill_score = float(max(-1.0, 1.0 - (mae / max(pers_mae, 1e-5))))
    improvement_pct = float(((pers_mae - mae) / max(pers_mae, 1e-5)) * 100.0)
    return {
        "status": "SCORED",
        "modelMae": round(mae, 2),
        "modelRmse": round(rmse, 2),
        "modelMape": round(mape, 2),
        "r2Score": round(r2, 3),
        "persistenceMae": round(pers_mae, 2),
        "persistenceRmse": round(pers_rmse, 2),
        "skillScore": round(skill_score, 3),
        "improvementPct": round(improvement_pct, 1),
    }


def unavailable_model_score(y_true: Any, y_persistence: Any) -> Dict[str, Any]:
    """Persistence only. No invented model error."""
    y_true_arr = np.asarray(y_true, dtype=float)
    y_pers_arr = np.asarray(y_persistence, dtype=float)
    pers_mae = float(np.mean(np.abs(y_true_arr - y_pers_arr)))
    pers_rmse = float(np.sqrt(np.mean((y_true_arr - y_pers_arr) ** 2)))
    return {
        "status": "MODEL_UNAVAILABLE",
        "modelMae": None,
        "modelRmse": None,
        "modelMape": None,
        "r2Score": None,
        "persistenceMae": round(pers_mae, 2),
        "persistenceRmse": round(pers_rmse, 2),
        "skillScore": None,
        "improvementPct": None,
    }


def _empty_telemetry_score(status: str, raw_count: int = 0, usable_count: int = 0, window_start: Optional[str] = None, window_end: Optional[str] = None) -> Dict[str, Any]:
    return {
        "status": status,
        "rawObservationCount": raw_count,
        "usableWindowCount": usable_count,
        "minimumRequiredWindows": _MIN_DB_EVAL_WINDOWS,
        "windowStart": window_start,
        "windowEnd": window_end,
        "modelMae": None,
        "modelRmse": None,
        "modelMape": None,
        "r2Score": None,
        "persistenceMae": None,
        "persistenceRmse": None,
        "skillScore": None,
        "improvementPct": None,
    }


class EvaluationService:
    """Computes and caches empirical holdout and persisted DB telemetry evaluation metrics."""

    def __init__(self):
        self._cache_by_area: Dict[str, Dict[str, Any]] = {}
        self._cache_timestamps: Dict[str, datetime] = {}
        self._cached_benchmarks: Optional[Dict[str, Any]] = None
        self._cache_timestamp: Optional[datetime] = None

    async def _resolve_study_area_facility_async(
        self,
        study_area_id: str,
        session: AsyncSession,
    ) -> Tuple[Optional[str], str, bool]:
        """Resolves primary commercial facility metadata for a study area from building_zones."""
        try:
            res = await session.execute(
                text(
                    "SELECT id, name FROM building_zones WHERE study_area_id = :sa_id "
                    "ORDER BY contract_demand_kw DESC, id ASC LIMIT 1"
                ),
                {"sa_id": study_area_id},
            )
            row = res.fetchone()
            if row is not None:
                return str(row[0]), str(row[1]), True
        except Exception:
            pass

        if study_area_id == REFERENCE_STUDY_AREA_ID:
            return (
                "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
                "Phoenix Marketcity Commercial Complex",
                True,
            )
        return None, "No instrumented facilities in active corridor", False

    async def _evaluate_db_traffic_window_async(
        self,
        study_area_id: str,
        speed_model: Any,
        session: AsyncSession,
    ) -> Dict[str, Any]:
        """Evaluates the 15-minute traffic speed model against observed DB rows if sufficient history exists."""
        try:
            res = await session.execute(
                text(
                    """
                    SELECT t.observed_at, t.segment_id, t.average_speed_kmh
                    FROM traffic_observations t
                    JOIN road_segments r ON r.id = t.segment_id
                    WHERE r.study_area_id = :sa_id
                      AND t.average_speed_kmh IS NOT NULL
                      AND t.source_mode IN (:live_mode, :replay_mode)
                      AND t.quality_flag = 'VALID'
                    ORDER BY t.observed_at ASC
                    LIMIT 5000
                    """
                ),
                {
                    "sa_id": study_area_id,
                    "live_mode": SourceMode.LIVE.value,
                    "replay_mode": SourceMode.REPLAY.value,
                },
            )
            rows = res.fetchall()
        except Exception:
            return _empty_telemetry_score("DB_QUERY_UNAVAILABLE")

        raw_count = len(rows)
        if raw_count == 0:
            return _empty_telemetry_score("NO_TELEMETRY", raw_count=0)

        env_temp_c = 29.5
        try:
            env_res = await session.execute(
                text(
                    "SELECT temperature_c FROM environment_observations "
                    "WHERE temperature_c IS NOT NULL ORDER BY observed_at DESC LIMIT 1"
                )
            )
            env_row = env_res.fetchone()
            if env_row and env_row[0] is not None:
                env_temp_c = float(env_row[0])
        except Exception:
            pass

        df = pd.DataFrame(
            [
                {
                    "timestamp": pd.to_datetime(r[0], utc=True),
                    "segment_id": str(r[1]),
                    "speed_kmh": float(r[2]),
                    "ambient_temp_c": env_temp_c,
                }
                for r in rows
                if r[0] is not None and r[2] is not None
            ]
        )
        if len(df) == 0:
            return _empty_telemetry_score("NO_TELEMETRY", raw_count=0)

        df["timestamp"] = df["timestamp"].dt.floor("5min")
        window_start = pd.Timestamp(df["timestamp"].min()).isoformat()
        window_end = pd.Timestamp(df["timestamp"].max()).isoformat()

        feat_df = build_traffic_features(df)
        usable_count = len(feat_df)
        if usable_count < _MIN_DB_EVAL_WINDOWS:
            return _empty_telemetry_score(
                "INSUFFICIENT_HISTORY",
                raw_count=raw_count,
                usable_count=usable_count,
                window_start=window_start,
                window_end=window_end,
            )

        y_true = feat_df[TARGET_COLUMN].values
        y_pers = feat_df["speed_kmh"].values
        if speed_model is None:
            scored = unavailable_model_score(y_true, y_pers)
        else:
            scored = score_forecast_holdout(
                y_true,
                speed_model.predict(feat_df[FEATURE_COLUMNS]),
                y_pers,
            )

        return {
            **scored,
            "rawObservationCount": raw_count,
            "usableWindowCount": usable_count,
            "minimumRequiredWindows": _MIN_DB_EVAL_WINDOWS,
            "windowStart": window_start,
            "windowEnd": window_end,
        }

    async def _evaluate_db_energy_window_async(
        self,
        study_area_id: str,
        load_model: Any,
        session: AsyncSession,
    ) -> Dict[str, Any]:
        """Evaluates the 60-minute building load model against observed DB rows if sufficient history exists."""
        try:
            res = await session.execute(
                text(
                    """
                    SELECT e.observed_at, e.building_id, e.active_power_kw
                    FROM energy_observations e
                    JOIN building_zones b ON b.id = e.building_id
                    WHERE b.study_area_id = :sa_id
                      AND e.active_power_kw IS NOT NULL
                      AND e.source_mode IN (:live_mode, :replay_mode)
                      AND e.quality_flag = 'VALID'
                    ORDER BY e.observed_at ASC
                    LIMIT 5000
                    """
                ),
                {
                    "sa_id": study_area_id,
                    "live_mode": SourceMode.LIVE.value,
                    "replay_mode": SourceMode.REPLAY.value,
                },
            )
            rows = res.fetchall()
        except Exception:
            return _empty_telemetry_score("DB_QUERY_UNAVAILABLE")

        raw_count = len(rows)
        if raw_count == 0:
            return _empty_telemetry_score("NO_TELEMETRY", raw_count=0)

        df = pd.DataFrame(
            [
                {
                    "timestamp": pd.to_datetime(r[0], utc=True),
                    "building_id": str(r[1]),
                    "active_power_kw": float(r[2]),
                }
                for r in rows
                if r[0] is not None and r[2] is not None
            ]
        )
        if len(df) == 0:
            return _empty_telemetry_score("NO_TELEMETRY", raw_count=0)

        df["timestamp"] = df["timestamp"].dt.floor("15min")
        window_start = pd.Timestamp(df["timestamp"].min()).isoformat()
        window_end = pd.Timestamp(df["timestamp"].max()).isoformat()

        feat_df = build_energy_features(df)
        usable_count = len(feat_df)
        if usable_count < _MIN_DB_EVAL_WINDOWS:
            return _empty_telemetry_score(
                "INSUFFICIENT_HISTORY",
                raw_count=raw_count,
                usable_count=usable_count,
                window_start=window_start,
                window_end=window_end,
            )

        y_true = feat_df[ENERGY_TARGET_COLUMN].values
        y_pers = feat_df["active_power_kw"].values
        if load_model is None:
            scored = unavailable_model_score(y_true, y_pers)
        else:
            scored = score_forecast_holdout(
                y_true,
                load_model.predict(feat_df[ENERGY_FEATURE_COLUMNS]),
                y_pers,
            )

        return {
            **scored,
            "rawObservationCount": raw_count,
            "usableWindowCount": usable_count,
            "minimumRequiredWindows": _MIN_DB_EVAL_WINDOWS,
            "windowStart": window_start,
            "windowEnd": window_end,
        }

    async def get_multi_horizon_benchmarks_async(
        self,
        force_recompute: bool = False,
        study_area_id: Optional[str] = None,
        session: Optional[AsyncSession] = None,
    ) -> Dict[str, Any]:
        """Returns trained-horizon reference benchmarks paired with live DB telemetry window checks."""
        target_area = (study_area_id or REFERENCE_STUDY_AREA_ID).strip() or REFERENCE_STUDY_AREA_ID
        now_dt = datetime.now(timezone.utc)
        cached = self._cache_by_area.get(target_area)
        cached_ts = self._cache_timestamps.get(target_area)
        if (
            cached is not None
            and not force_recompute
            and cached_ts is not None
            and (now_dt - cached_ts).total_seconds() < 3600
        ):
            return cached

        now_iso = now_dt.isoformat()
        forecaster = CorridorForecaster()

        raw_df = generate_corridor_traffic_history(days=_SPEED_SERIES_DAYS, seed=_SERIES_SEED)
        feat_df = build_traffic_features(raw_df)
        train_df, val_df, test_df = chronological_split(
            feat_df, train_pct=_FIT_TRAIN_PCT, val_pct=_FIT_VAL_PCT
        )
        y_test_15m = test_df[TARGET_COLUMN].values
        y_pers = test_df["speed_kmh"].values
        speed_model = (
            forecaster.traffic_artifact.get("model")
            if forecaster.traffic_artifact and "model" in forecaster.traffic_artifact
            else None
        )
        if speed_model is not None:
            traffic_15m = score_forecast_holdout(
                y_test_15m,
                speed_model.predict(test_df[FEATURE_COLUMNS]),
                y_pers,
            )
            calibration_residuals = np.abs(
                val_df[TARGET_COLUMN].values - speed_model.predict(val_df[FEATURE_COLUMNS])
            )
            test_residuals = np.abs(
                y_test_15m - speed_model.predict(test_df[FEATURE_COLUMNS])
            )
            q90 = ConformalPredictionCalibrator.calibrate_from_residuals(calibration_residuals, alpha=0.10)
            q95 = ConformalPredictionCalibrator.calibrate_from_residuals(calibration_residuals, alpha=0.05)
            cov_90 = round(ConformalPredictionCalibrator.empirical_coverage(test_residuals, q90) * 100.0, 1)
            cov_95 = round(ConformalPredictionCalibrator.empirical_coverage(test_residuals, q95) * 100.0, 1)
            conformal_coverage: Dict[str, Any] = {
                "status": "SCORED",
                "calibrationSplit": "validation",
                "testSplit": "holdout",
                "calibrationSamples": int(calibration_residuals.size),
                "testSamples": int(test_residuals.size),
                "target90": {
                    "nominalConfidence": 0.90,
                    "empiricalCoveragePct": cov_90,
                    "halfWidthKmh": round(q90, 2),
                    "valid": cov_90 >= 90.0,
                },
                "target95": {
                    "nominalConfidence": 0.95,
                    "empiricalCoveragePct": cov_95,
                    "halfWidthKmh": round(q95, 2),
                    "valid": cov_95 >= 95.0,
                },
            }
        else:
            traffic_15m = unavailable_model_score(y_test_15m, y_pers)
            conformal_coverage = {
                "status": "MODEL_UNAVAILABLE",
                "calibrationSplit": None,
                "testSplit": None,
                "calibrationSamples": 0,
                "testSamples": 0,
                "target90": None,
                "target95": None,
            }

        load_model = (
            forecaster.energy_artifact.get("model")
            if forecaster.energy_artifact and "model" in forecaster.energy_artifact
            else None
        )

        async def _query_db(db_sess: AsyncSession) -> Tuple[Tuple[Optional[str], str, bool], Dict[str, Any], Dict[str, Any]]:
            fac = await self._resolve_study_area_facility_async(target_area, db_sess)
            db_trf = await self._evaluate_db_traffic_window_async(target_area, speed_model, db_sess)
            db_eng = await self._evaluate_db_energy_window_async(target_area, load_model, db_sess)
            return fac, db_trf, db_eng

        if session is not None:
            (facility_id, facility_name, has_facility), db_traffic, db_energy = await _query_db(session)
        else:
            async with AsyncSessionLocal() as own_sess:
                (facility_id, facility_name, has_facility), db_traffic, db_energy = await _query_db(own_sess)

        if has_facility:
            raw_energy_df = generate_building_energy_history(days=_LOAD_SERIES_DAYS, seed=_SERIES_SEED)
            feat_energy_df = build_energy_features(raw_energy_df)
            _train_e, _val_e, test_e_df = chronological_energy_split(
                feat_energy_df, train_pct=_FIT_TRAIN_PCT, val_pct=_FIT_VAL_PCT
            )
            y_energy_test = test_e_df[ENERGY_TARGET_COLUMN].values
            y_energy_pers = test_e_df["active_power_kw"].values
            if load_model is not None:
                energy_score = score_forecast_holdout(
                    y_energy_test,
                    load_model.predict(test_e_df[ENERGY_FEATURE_COLUMNS]),
                    y_energy_pers,
                )
            else:
                energy_score = unavailable_model_score(y_energy_test, y_energy_pers)
        else:
            energy_score = {
                "status": "NO_FACILITY_DATA",
                "modelMae": None,
                "modelRmse": None,
                "modelMape": None,
                "r2Score": None,
                "persistenceMae": None,
                "persistenceRmse": None,
                "skillScore": None,
                "improvementPct": None,
            }

        energy_metrics: Dict[str, Any] = {
            "horizonMinutes": 60,
            "targetMetric": "commercialActivePowerKw",
            "unit": "kW",
            "trainedHorizon": True,
            **energy_score,
            "facilityId": facility_id,
            "facilityName": facility_name,
        }

        horizons: Dict[str, Any] = {
            "15m": {
                "horizonMinutes": 15,
                "label": "15-Minute Horizon",
                "targetMetric": "averageSpeedKmh",
                "targetLabel": "Arterial Speed",
                "unit": "km/h",
                "trainedHorizon": True,
                **traffic_15m,
            }
        }

        benchmarks: Dict[str, Any] = {
            "evaluatedAt": now_iso,
            "studyAreaId": target_area,
            "seriesProvenance": "GENERATED",
            "generatorSeed": _SERIES_SEED,
            "testSetSamples": len(test_df),
            "holdoutStartsAfter": pd.Timestamp(train_df["timestamp"].max()).isoformat(),
            "testSplitStartsAt": pd.Timestamp(test_df["timestamp"].min()).isoformat(),
            "splitRatio": "80% Train / 10% Val / 10% Holdout (Chronological, matching the saved fit)",
            "splitRatioPct": "80/10/10",
            "supportedHorizons": list(horizons.keys()),
            "supportedEnergyHorizons": ["60m"] if has_facility else [],
            "governanceNotice": (
                "BENCHMARK INTEGRITY: Reference accuracy scores use a deterministic holdout series matching "
                "the saved fit split. Live/replayed DB telemetry evaluation is reported separately under "
                "databaseTelemetryEvaluation whenever sufficient historical windows exist."
            ),
            "horizons": horizons,
            "buildingEnergy": energy_metrics,
            "conformalCoverage": conformal_coverage,
            "databaseTelemetryEvaluation": {
                "traffic15m": db_traffic,
                "energy60m": db_energy,
            },
        }

        self._cache_by_area[target_area] = benchmarks
        self._cache_timestamps[target_area] = now_dt
        if target_area == REFERENCE_STUDY_AREA_ID:
            self._cached_benchmarks = benchmarks
            self._cache_timestamp = now_dt
        return benchmarks

    def get_multi_horizon_benchmarks(
        self,
        force_recompute: bool = False,
        study_area_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Synchronous wrapper for evaluation benchmarks."""
        return _run_coro_sync(
            self.get_multi_horizon_benchmarks_async(
                force_recompute=force_recompute,
                study_area_id=study_area_id,
            )
        )


# Global singleton evaluation service
evaluation_service = EvaluationService()
