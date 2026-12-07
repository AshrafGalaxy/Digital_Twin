"""
forecast_service.py

Service layer managing traffic and building energy forecasts.
Ensures PREDICTED provenance, state isolation, and baseline comparisons.
"""

from datetime import datetime, timedelta, timezone
import logging
import math
import sqlite3
from typing import Any, Dict, List, Optional, Tuple
from sqlalchemy import create_engine, text
from backend.core.config import settings
from backend.core.database import persistence_manager
from ml.inference.forecaster import CorridorForecaster

logger = logging.getLogger("digital_twin.forecast_service")


def _parse_obs_timestamp(raw: Any) -> Optional[datetime]:
    """Parses ISO-8601 string or datetime observation timestamp into UTC-aware datetime."""
    if isinstance(raw, datetime):
        return raw.replace(tzinfo=timezone.utc) if raw.tzinfo is None else raw.astimezone(timezone.utc)
    if not isinstance(raw, str):
        return None
    text_val = raw.strip()
    if not text_val:
        return None
    if text_val.endswith("Z"):
        text_val = f"{text_val[:-1]}+00:00"
    try:
        dt = datetime.fromisoformat(text_val)
    except ValueError:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _resample_speed_history(
    observations: List[Tuple[datetime, float]],
    current_speed: Optional[float] = None,
) -> Optional[List[float]]:
    """
    Converts chronological segment speed observations into a 13-step 5-minute aligned
    lag vector (-60m to 0m) for extract_traffic_features_row(). Returns None when
    fewer than 2 valid historical readings exist.
    """
    cleaned = [
        (ts, float(spd))
        for ts, spd in observations
        if math.isfinite(float(spd)) and 0.0 <= float(spd) <= 120.0
    ]
    if len(cleaned) < 2:
        return None
    cleaned.sort(key=lambda item: item[0])
    anchor_ts = cleaned[-1][0]
    span_sec = (anchor_ts - cleaned[0][0]).total_seconds()

    if span_sec >= 300.0:
        slots: List[Optional[float]] = [None] * 13
        for idx, offset_idx in enumerate(range(12, -1, -1)):
            slot_ts = anchor_ts - timedelta(minutes=5 * offset_idx)
            window_vals = [
                spd
                for ts, spd in cleaned
                if abs((ts - slot_ts).total_seconds()) <= 150.0
            ]
            if window_vals:
                slots[idx] = sum(window_vals) / len(window_vals)
            else:
                nearest_ts, nearest_spd = min(
                    cleaned,
                    key=lambda item: abs((item[0] - slot_ts).total_seconds()),
                )
                if abs((nearest_ts - slot_ts).total_seconds()) <= 600.0:
                    slots[idx] = nearest_spd

        # Forward-fill then backward-fill empty interior or leading slots
        last_known: Optional[float] = None
        for idx in range(13):
            if slots[idx] is not None:
                last_known = slots[idx]
            elif last_known is not None:
                slots[idx] = last_known
        next_known: Optional[float] = None
        for idx in range(12, -1, -1):
            if slots[idx] is not None:
                next_known = slots[idx]
            elif next_known is not None:
                slots[idx] = next_known

        hist = [float(v) for v in slots if v is not None]
        if len(hist) == 13:
            if current_speed is not None and math.isfinite(float(current_speed)):
                hist[-1] = float(current_speed)
            return hist

    # High-frequency burst within <5 minutes: preserve recent variation in tail
    series = [spd for _, spd in cleaned[-12:]]
    if current_speed is not None and math.isfinite(float(current_speed)):
        series.append(float(current_speed))
    if len(series) < 13:
        series = [series[0]] * (13 - len(series)) + series
    return series[-13:]


class ForecastService:
    """Manages model inference, cache, and baseline comparisons."""

    def __init__(self):
        self.forecaster = CorridorForecaster()

    def _fetch_segment_forecast_context(self, segment_id: str) -> Dict[str, Any]:
        """
        Queries recent traffic_observations, road_segments speed limits, and latest
        environment temperature using a non-blocking synchronous connection compatible
        with both SQLite and PostgreSQL runtimes.
        """
        context: Dict[str, Any] = {}
        try:
            if persistence_manager._active_backend == "sqlite" or settings.DATABASE_BACKEND.strip().lower() == "sqlite":
                db_path = settings.resolved_sqlite_path
                if not db_path.exists():
                    return context
                with sqlite3.connect(str(db_path), timeout=5.0) as conn:
                    seg_row = conn.execute(
                        "SELECT free_flow_speed_kmh, speed_limit_kmh FROM road_segments WHERE id = ?",
                        (segment_id,),
                    ).fetchone()
                    obs_rows = conn.execute(
                        """
                        SELECT observed_at, average_speed_kmh, source_mode
                        FROM traffic_observations
                        WHERE segment_id = ?
                          AND average_speed_kmh IS NOT NULL
                        ORDER BY observed_at DESC, id DESC
                        LIMIT 120
                        """,
                        (segment_id,),
                    ).fetchall()
                    env_row = conn.execute(
                        """
                        SELECT temperature_c
                        FROM environment_observations
                        WHERE temperature_c IS NOT NULL
                        ORDER BY observed_at DESC, id DESC
                        LIMIT 1
                        """
                    ).fetchone()
            else:
                engine = create_engine(settings.sync_database_url, pool_pre_ping=True)
                try:
                    with engine.connect() as conn:
                        seg_row = conn.execute(
                            text("SELECT free_flow_speed_kmh, speed_limit_kmh FROM road_segments WHERE id = :sid"),
                            {"sid": segment_id},
                        ).fetchone()
                        obs_rows = conn.execute(
                            text("""
                                SELECT observed_at, average_speed_kmh, source_mode
                                FROM traffic_observations
                                WHERE segment_id = :sid
                                  AND average_speed_kmh IS NOT NULL
                                ORDER BY observed_at DESC, id DESC
                                LIMIT 120
                            """),
                            {"sid": segment_id},
                        ).fetchall()
                        env_row = conn.execute(
                            text("""
                                SELECT temperature_c
                                FROM environment_observations
                                WHERE temperature_c IS NOT NULL
                                ORDER BY observed_at DESC, id DESC
                                LIMIT 1
                            """)
                        ).fetchone()
                finally:
                    engine.dispose()

            if seg_row:
                candidates = [float(v) for v in seg_row if v is not None and float(v) > 0.0]
                if candidates:
                    context["max_speed_kmh"] = max(candidates)

            if obs_rows:
                preferred_mode = str(obs_rows[0][2] or "").upper()
                parsed_obs: List[Tuple[datetime, float]] = []
                latest_ts: Optional[datetime] = None
                for raw_ts, raw_spd, raw_mode in obs_rows:
                    if str(raw_mode or "").upper() != preferred_mode:
                        continue
                    ts = _parse_obs_timestamp(raw_ts)
                    if ts is None or raw_spd is None:
                        continue
                    if latest_ts is None:
                        latest_ts = ts
                    if (latest_ts - ts).total_seconds() <= 4500.0:
                        parsed_obs.append((ts, float(raw_spd)))
                context["observations"] = parsed_obs

            if env_row and env_row[0] is not None:
                context["ambient_temp_c"] = float(env_row[0])
        except Exception as ctx_err:
            logger.debug("Segment forecast DB context unavailable for '%s': %s", segment_id, ctx_err)
        return context

    def get_traffic_forecast(
        self,
        segment_id: str,
        current_speed: Optional[float] = None,
        speed_history: Optional[List[float]] = None,
        max_speed_kmh: Optional[float] = None,
        ambient_temp_c: Optional[float] = None,
        horizon_minutes: int = 15,
    ) -> Dict[str, Any]:
        """Generates an N-minute ahead speed forecast (15m, 30m, or 60m) for a road segment using observed lag history."""
        ctx: Dict[str, Any] = {}
        if speed_history is None or max_speed_kmh is None or ambient_temp_c is None:
            ctx = self._fetch_segment_forecast_context(segment_id)

        resolved_history = speed_history
        if resolved_history is None and ctx.get("observations"):
            resolved_history = _resample_speed_history(ctx["observations"], current_speed=current_speed)

        resolved_max_speed = max_speed_kmh if max_speed_kmh is not None else ctx.get("max_speed_kmh")
        resolved_temp = ambient_temp_c if ambient_temp_c is not None else ctx.get("ambient_temp_c")

        extra_kwargs: Dict[str, Any] = (
            {"horizon_minutes": horizon_minutes} if horizon_minutes != 15 else {}
        )
        return self.forecaster.predict_traffic_speed(
            segment_id=segment_id,
            current_speed=current_speed,
            speed_history=resolved_history,
            ambient_temp_c=resolved_temp,
            max_speed_kmh=resolved_max_speed,
            **extra_kwargs,
        )

    DEFAULT_FACILITY_BASELINES: Dict[str, float] = {
        "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01": 4200.0,
        "urn:ngsi-ld:BuildingZone:PUNE:BLD-PHOENIX-01": 4200.0,
        "urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01": 4200.0,
        "BLD-PHOENIX-01": 4200.0,
        "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01": 4800.0,
        "urn:ngsi-ld:BuildingZone:PUNE:BLD-SOLITAIRE-01": 4800.0,
        "BLD-SOLITAIRE-01": 4800.0,
        "urn:ngsi-ld:Building:PUNE:BLD-HYATT-01": 3100.0,
        "urn:ngsi-ld:BuildingZone:PUNE:BLD-HYATT-01": 3100.0,
        "BLD-HYATT-01": 3100.0,
        "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-03": 1950.0,
        "urn:ngsi-ld:BuildingZone:PUNE:BLD-SOLITAIRE-03": 1950.0,
        "BLD-SOLITAIRE-03": 1950.0,
    }

    def get_energy_forecast(
        self,
        building_id: str,
        current_kw: Optional[float] = None
    ) -> Dict[str, Any]:
        """Generates 60-minute ahead active power forecast for commercial building."""
        return self.forecaster.predict_building_energy(
            building_id=building_id,
            current_kw=current_kw
        )

    def get_multi_horizon_load_forecast(
        self,
        building_id: str,
        capacity_kw: float,
        current_kw: Optional[float] = None,
        kw_history: Optional[List[float]] = None,
        ambient_temp_c: float = 30.5,
        relative_humidity_pct: float = 55.0,
        solar_irradiance_wm2: Optional[float] = None,
        is_holiday_flag: int = 0,
        quality_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Generates 15m, 60m, 240m, and 1440m quantile load forecasts (p10/p50/p90) with conformal bounds."""
        from ml.inference.quantile_load_service import quantile_load_forecaster

        predict_fn = getattr(
            quantile_load_forecaster,
            "predict_multi_horizon_load",
            getattr(quantile_load_forecaster, "predict", None),
        )
        if predict_fn is None:
            raise RuntimeError("quantile_load_forecaster does not expose a prediction method")

        return predict_fn(
            building_id=building_id,
            capacity_kw=float(capacity_kw),
            current_kw=float(current_kw) if current_kw is not None else None,
            kw_history=[float(val) for val in kw_history] if kw_history is not None else None,
            ambient_temp_c=float(ambient_temp_c),
            relative_humidity_pct=float(relative_humidity_pct),
            solar_irradiance_wm2=(
                float(solar_irradiance_wm2) if solar_irradiance_wm2 is not None else None
            ),
            is_holiday_flag=int(is_holiday_flag),
            quality_override=quality_override,
        )

    def get_queue_forecast(
        self,
        segment_id: str,
        horizon_minutes: int = 30,
        current_queue_meters: Optional[float] = None,
        queue_history_meters: Optional[List[float]] = None,
        volume_capacity_ratio: Optional[float] = None,
        storage_meters: Optional[float] = None,
        rainfall_intensity_mmh: float = 0.0,
    ) -> Dict[str, Any]:
        """Generates multi-horizon quantile queue length & spillback forecasts with TreeSHAP."""
        from ml.services.queue_forecast_service import queue_forecast_service

        return queue_forecast_service.predict_queue(
            segment_id=segment_id,
            horizon_minutes=int(horizon_minutes),
            current_queue_meters=current_queue_meters,
            queue_history_meters=queue_history_meters,
            volume_capacity_ratio=volume_capacity_ratio,
            storage_meters=storage_meters,
            rainfall_intensity_mmh=float(rainfall_intensity_mmh),
        )

    def _get_queue_model_metadata(self) -> Dict[str, Any]:
        """Returns metadata for the multi-horizon quantile queue length forecaster."""
        try:
            from ml.services.queue_forecast_service import queue_forecast_service

            return queue_forecast_service.get_model_metadata()
        except Exception:
            return {
                "modelId": "xgb-quantile-queue-v1.4",
                "domain": "TRAFFIC",
                "targetMetric": "queueLengthMeters",
                "horizonMinutes": 60,
                "unit": "meters",
                "status": "FALLBACK",
                "testMae": None,
                "testRmse": None,
                "improvementVsPersistencePct": None,
                "trainedAt": "",
                "localityCaveat": "Queue quantile forecaster metadata unavailable.",
            }

    def _get_transit_dwell_model_metadata(self) -> Dict[str, Any]:
        """Returns metadata for the transit stop dynamic dwell time forecaster."""
        try:
            from backend.services.transit_dwell_service import transit_dwell_service

            return transit_dwell_service.get_model_metadata()
        except Exception:
            return {
                "modelId": "transit-dwell-xgb-v1",
                "domain": "TRAFFIC",
                "targetMetric": "expectedDwellSec",
                "horizonMinutes": 15,
                "unit": "seconds",
                "status": "FALLBACK",
                "testMae": None,
                "testRmse": None,
                "improvementVsPersistencePct": None,
                "trainedAt": "",
                "localityCaveat": "Transit dwell forecaster metadata unavailable.",
            }

    def _get_quantile_model_metadata(self) -> Dict[str, Any]:
        """Returns metadata for the multi-horizon quantile load forecaster."""
        try:
            from ml.inference.quantile_load_service import quantile_load_forecaster

            meta_fn = getattr(quantile_load_forecaster, "get_model_metadata", None)
            if callable(meta_fn):
                meta = meta_fn()
                if isinstance(meta, dict) and meta.get("modelId"):
                    return meta

            art = getattr(quantile_load_forecaster, "artifact", None)
            if isinstance(art, dict):
                raw_metrics = art.get("metrics")
                metrics: Dict[str, Any] = raw_metrics if isinstance(raw_metrics, dict) else {}
                raw_horizons = metrics.get("horizons")
                source_metrics: Dict[str, Any] = metrics
                if isinstance(raw_horizons, dict):
                    h60 = raw_horizons.get(60)
                    if not isinstance(h60, dict):
                        h60 = raw_horizons.get("60")
                    if isinstance(h60, dict):
                        source_metrics = h60

                test_mae = source_metrics.get("test_mae")
                test_rmse = source_metrics.get("test_rmse")
                imp_pct = source_metrics.get("improvement_vs_persistence_pct")

                return {
                    "modelId": str(art.get("model_id", "energy-quantile-xgb-v2")),
                    "domain": str(art.get("domain", "ENERGY")),
                    "targetMetric": str(art.get("target_metric", "activePowerKw")),
                    "horizonMinutes": int(art.get("horizon_minutes", 1440)),
                    "unit": str(art.get("unit", "kW")),
                    "status": str(art.get("status", "APPROVED_FOR_DEMO")),
                    "testMae": float(test_mae) if isinstance(test_mae, (int, float)) else None,
                    "testRmse": float(test_rmse) if isinstance(test_rmse, (int, float)) else None,
                    "improvementVsPersistencePct": (
                        float(imp_pct) if isinstance(imp_pct, (int, float)) else None
                    ),
                    "trainedAt": str(art.get("trained_at", "")),
                    "localityCaveat": str(
                        art.get(
                            "source_limitation",
                            "Normalized multi-horizon quantile load forecaster (15m, 60m, 240m, 1440m).",
                        )
                    ),
                }
        except Exception:
            pass

        return {
            "modelId": "energy-quantile-xgb-v2",
            "domain": "ENERGY",
            "targetMetric": "activePowerKw",
            "horizonMinutes": 1440,
            "unit": "kW",
            "status": "FALLBACK",
            "testMae": None,
            "testRmse": None,
            "improvementVsPersistencePct": None,
            "trainedAt": "",
            "localityCaveat": "Heuristic fallback: quantile model artifact unavailable. No holdout metrics computed.",
        }

    def list_models(self) -> List[Dict[str, Any]]:
        """Lists active models and evaluation metrics."""
        models = []
        if self.forecaster.traffic_artifact:
            art = self.forecaster.traffic_artifact
            models.append({
                "modelId": art.get("model_id", "traffic-xgb-v1"),
                "domain": art.get("domain", "TRAFFIC"),
                "targetMetric": art.get("target_metric", "averageSpeedKmh"),
                "horizonMinutes": art.get("horizon_minutes", 15),
                "unit": art.get("unit", "km/h"),
                "status": art.get("status", "APPROVED_FOR_DEMO"),
                "testMae": art["metrics"]["test_mae"],
                "testRmse": art["metrics"]["test_rmse"],
                "improvementVsPersistencePct": art["metrics"]["improvement_vs_persistence_pct"],
                "trainedAt": art.get("trained_at", ""),
                "localityCaveat": art.get("locality_caveat", "")
            })
        else:
            models.append({
                "modelId": "traffic-heuristic-v1",
                "domain": "TRAFFIC",
                "targetMetric": "averageSpeedKmh",
                "horizonMinutes": 15,
                "unit": "km/h",
                "status": "FALLBACK",
                "testMae": None,
                "testRmse": None,
                "improvementVsPersistencePct": None,
                "trainedAt": "",
                "localityCaveat": "Heuristic fallback: model artifact unavailable. No holdout metrics computed."
            })

        if self.forecaster.traffic_artifact is not None:
            extra_traffic_artifacts = getattr(self.forecaster, "traffic_artifacts", {}) or {}
            for horizon in (30, 60):
                art = extra_traffic_artifacts.get(horizon)
                if art:
                    models.append({
                        "modelId": art.get("model_id", f"traffic-xgb-v1-{horizon}m"),
                        "domain": art.get("domain", "TRAFFIC"),
                        "targetMetric": art.get("target_metric", "averageSpeedKmh"),
                        "horizonMinutes": art.get("horizon_minutes", horizon),
                        "unit": art.get("unit", "km/h"),
                        "status": art.get("status", "APPROVED_FOR_DEMO"),
                        "testMae": art["metrics"]["test_mae"],
                        "testRmse": art["metrics"]["test_rmse"],
                        "improvementVsPersistencePct": art["metrics"]["improvement_vs_persistence_pct"],
                        "trainedAt": art.get("trained_at", ""),
                        "localityCaveat": art.get("locality_caveat", "")
                    })

        if self.forecaster.energy_artifact:
            art = self.forecaster.energy_artifact
            models.append({
                "modelId": art.get("model_id", "energy-xgb-v1"),
                "domain": art.get("domain", "ENERGY"),
                "targetMetric": art.get("target_metric", "activePowerKw"),
                "horizonMinutes": art.get("horizon_minutes", 60),
                "unit": art.get("unit", "kW"),
                "status": art.get("status", "APPROVED_FOR_DEMO"),
                "testMae": art["metrics"]["test_mae"],
                "testRmse": art["metrics"]["test_rmse"],
                "improvementVsPersistencePct": art["metrics"]["improvement_vs_persistence_pct"],
                "trainedAt": art.get("trained_at", ""),
                "localityCaveat": art.get("source_limitation", "")
            })
        else:
            models.append({
                "modelId": "energy-heuristic-v1",
                "domain": "ENERGY",
                "targetMetric": "activePowerKw",
                "horizonMinutes": 60,
                "unit": "kW",
                "status": "FALLBACK",
                "testMae": None,
                "testRmse": None,
                "improvementVsPersistencePct": None,
                "trainedAt": "",
                "localityCaveat": "Heuristic fallback: model artifact unavailable. No holdout metrics computed."
            })

        if self.forecaster.traffic_artifact is not None or self.forecaster.energy_artifact is not None:
            models.append(self._get_quantile_model_metadata())
            models.append(self._get_queue_model_metadata())
            models.append(self._get_transit_dwell_model_metadata())

        return models


# Global singleton forecast service instance
forecast_service = ForecastService()

