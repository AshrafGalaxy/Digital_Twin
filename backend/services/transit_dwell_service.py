"""
transit_dwell_service.py

Service layer for Multimodal Transit Stop Crowd Flow Monitoring and
Dynamic Dwell Time Forecasting (TASK-06).

Implements:
- Physical + ML disturbance dwell model:
    t_dwell = t_door + beta * N_boarding + gamma * N_alighting + epsilon
- Platform crowd surge evaluator:
    D_stop = N_waiting / A_platform (CROWD_SURGE_ALERT when D_stop > 2.5 pax/m^2)
- TSP synchronization timing hook (T_ready = T_arrival + t_dwell, hold until T_ready - 8s)
- Segregated persistence between transit_stop_observations and transit_dwell_forecasts
"""

from __future__ import annotations

import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import joblib
import pandas as pd
from pydantic import BaseModel

from backend.core.config import settings
from ml.conformal_calibrator import ConformalPredictionCalibrator
from ml.explainer import LocalModelExplainer
from ml.pipelines.transit_dwell_pipeline import (
    BETA_BOARDING_SEC_PER_PAX,
    DEFAULT_PLATFORM_AREA_M2,
    DEFAULT_STOP_PROFILES,
    GAMMA_ALIGHTING_SEC_PER_PAX,
    SURGE_DENSITY_THRESHOLD_PAX_M2,
    T_DOOR_SEC,
    TRANSIT_DWELL_FEATURE_COLUMNS,
    TSP_HOLD_LEAD_SEC,
    compute_crowd_density,
    compute_physical_base_dwell,
    extract_dwell_feature_row,
)

ARTIFACTS_DIR = ROOT_DIR / "artifacts" / "models"
DEFAULT_TRANSIT_DWELL_ARTIFACT = "transit_dwell_xgb_v1.joblib"

TRANSIT_ADVISORY_NOTICE = (
    "Advisory forecast only (non-actuating). Dwell duration and platform surge alerts "
    "support transit dispatch and synchronized corridor timing review."
)

FALLBACK_CORRIDOR_STOPS: List[Dict[str, Any]] = [
    {
        "id": "STOP-VN-01",
        "studyAreaId": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "segmentId": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
        "sumoBusStopId": "bus_stop_vn_eb",
        "tspDetectorId": "det_tsp_vn_eb",
        "junctionId": "VN-01",
        "stopName": "Viman Nagar Chowk EB Bus Stop",
        "platformAreaM2": 45.0,
        "latitude": 18.56018,
        "longitude": 73.91626,
        "waitingPassengers": 28,
        "alightingEstimate": 9,
        "routes": ["BUS-158", "BUS-165", "BUS-CORRIDOR-01"],
    },
    {
        "id": "STOP-SN-01",
        "studyAreaId": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "segmentId": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-02",
        "sumoBusStopId": "bus_stop_sn_eb",
        "tspDetectorId": "det_tsp_sn_eb",
        "junctionId": "SN-01",
        "stopName": "Somnath Nagar Chowk EB Bus Stop",
        "platformAreaM2": 45.0,
        "latitude": 18.56267,
        "longitude": 73.92690,
        "waitingPassengers": 34,
        "alightingEstimate": 11,
        "routes": ["BUS-158", "BUS-235", "BUS-CORRIDOR-01"],
    },
    {
        "id": "STOP-PHX-02",
        "studyAreaId": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "segmentId": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02",
        "sumoBusStopId": "bus_stop_phx_wb",
        "tspDetectorId": "det_tsp_vn_wb",
        "junctionId": "VN-01",
        "stopName": "Commercial Concourse WB Bus Stop",
        "platformAreaM2": 45.0,
        "latitude": 18.56133,
        "longitude": 73.91934,
        "waitingPassengers": 52,
        "alightingEstimate": 18,
        "routes": ["BUS-158", "BUS-165", "BUS-235"],
    },
]


class DwellPrediction(BaseModel):
    """Typed prediction contract for transit stop dynamic dwell time and surge evaluation."""

    stopId: str
    stopName: Optional[str] = None
    routeId: str
    generatedAt: str
    observedWaitingPassengers: int
    platformAreaM2: float
    crowdDensityPaxM2: float
    surgeRisk: str
    surgeAlertActive: bool
    alertCode: Optional[str] = None
    surgeAdvisoryMessage: Optional[str] = None
    tDoorSec: float
    betaBoardingSecPerPax: float
    gammaAlightingSecPerPax: float
    predictedBoarding: float
    predictedAlighting: float
    disturbanceEpsilonSec: float
    expectedDwellSec: float
    confidenceInterval90: List[float]
    predictedDwellTimeSec: Dict[str, Any]
    conformalIntervals: Dict[str, Any]
    tspHoldLeadSec: float = TSP_HOLD_LEAD_SEC
    arrivalEtaSec: float = 0.0
    tReadyOffsetSec: float
    tspReleaseOffsetSec: float
    tspWithholdExtension: bool
    shapAttributions: List[Dict[str, Any]]
    explanation: Dict[str, Any]
    provenance: Dict[str, Any]
    advisoryNotice: str = TRANSIT_ADVISORY_NOTICE


def evaluate_crowd_surge(
    waiting_passengers: int,
    platform_area_m2: float = DEFAULT_PLATFORM_AREA_M2,
) -> Dict[str, Any]:
    """
    Evaluates platform crowd density D_stop = N_waiting / A_platform (pax/m^2).
    Triggers CROWD_SURGE_ALERT strictly when D_stop > 2.5 pax/m^2.
    """
    safe_area = max(1.0, float(platform_area_m2))
    safe_waiting = max(0, int(waiting_passengers))
    raw_density = compute_crowd_density(safe_waiting, safe_area)
    density = round(raw_density, 2)
    surge_active = raw_density > SURGE_DENSITY_THRESHOLD_PAX_M2

    if surge_active:
        risk = "CRITICAL"
        alert_code: Optional[str] = "CROWD_SURGE_ALERT"
        advisory_msg: Optional[str] = (
            f"Platform crowd density ({density:.2f} pax/m^2) exceeds safety threshold "
            f"({SURGE_DENSITY_THRESHOLD_PAX_M2:.1f} pax/m^2). Recommend dispatching short-loop feeder bus."
        )
    elif raw_density >= 1.8:
        risk = "HIGH"
        alert_code = None
        advisory_msg = "Elevated waiting crowd; monitor boarding clearance closely."
    elif raw_density >= 1.0:
        risk = "MODERATE"
        alert_code = None
        advisory_msg = None
    else:
        risk = "LOW"
        alert_code = None
        advisory_msg = None

    return {
        "waitingPassengers": safe_waiting,
        "platformAreaM2": round(safe_area, 2),
        "crowdDensityPaxM2": density,
        "rawDensityPaxM2": round(raw_density, 4),
        "surgeRisk": risk,
        "surgeAlertActive": surge_active,
        "alertCode": alert_code,
        "surgeAdvisoryMessage": advisory_msg,
    }


def _build_conformal_bands(
    expected_sec: float,
    conformal_summary: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Builds 80% and 90% finite-sample split-conformal bands centered on expected dwell."""
    if not isinstance(conformal_summary, dict) or not conformal_summary.get("available"):
        margin_80 = max(2.2, round(expected_sec * 0.10, 2))
        margin_90 = max(3.5, round(expected_sec * 0.16, 2))
        return {
            "available": False,
            "reason": "Calibrated fallback uncertainty envelope around physical model.",
            "interval80": {
                "lower": round(max(T_DOOR_SEC, expected_sec - margin_80), 2),
                "upper": round(expected_sec + margin_80, 2),
                "margin": margin_80,
                "empiricalTestCoverage": None,
            },
            "interval90": {
                "lower": round(max(T_DOOR_SEC, expected_sec - margin_90), 2),
                "upper": round(expected_sec + margin_90, 2),
                "margin": margin_90,
                "empiricalTestCoverage": None,
            },
        }

    return ConformalPredictionCalibrator.intervals_from_calibration(
        predicted=expected_sec,
        calibration=conformal_summary,
        lower_bound=T_DOOR_SEC,
        upper_bound=240.0,
        decimals=2,
    )


class TransitDwellService:
    """Forecasting & monitoring service for transit stop crowd flow and dynamic dwell time."""

    def __init__(self, artifact_path: Optional[Path] = None) -> None:
        self.artifact_path = artifact_path or (ARTIFACTS_DIR / DEFAULT_TRANSIT_DWELL_ARTIFACT)
        self.artifact: Optional[Dict[str, Any]] = None
        self._load_artifact()

    def _load_artifact(self) -> None:
        if self.artifact_path.exists():
            try:
                loaded = joblib.load(self.artifact_path)
                if isinstance(loaded, dict):
                    self.artifact = loaded
            except Exception:
                self.artifact = None

    def _resolve_stop_metadata_and_latest_obs(self, stop_id: str) -> Dict[str, Any]:
        """
        Read-only lookup of stop configuration and latest observation from SQLite,
        matching exact ID or SUMO busStop ID cleanly without throwing on missing DB.
        """
        normalized_lookup = str(stop_id).strip()
        try:
            db_path = settings.resolved_sqlite_path
            if db_path.exists():
                with sqlite3.connect(str(db_path)) as conn:
                    conn.row_factory = sqlite3.Row
                    cur = conn.cursor()
                    cur.execute(
                        """
                        SELECT id, study_area_id, segment_id, sumo_bus_stop_id,
                               tsp_detector_id, junction_id, stop_name,
                               platform_area_m2, latitude, longitude, routes_json
                        FROM transit_stops
                        WHERE id = ? OR sumo_bus_stop_id = ?
                        LIMIT 1
                        """,
                        (normalized_lookup, normalized_lookup),
                    )
                    stop_row = cur.fetchone()
                    if stop_row is not None:
                        resolved_id = str(stop_row["id"])
                        cur.execute(
                            """
                            SELECT observed_at, waiting_passengers, alighting_estimate,
                                   platform_area_m2, crowd_density_pax_m2, surge_risk,
                                   surge_alert_triggered, source_mode, sensor_type, quality_score
                            FROM transit_stop_observations
                            WHERE stop_id = ?
                            ORDER BY observed_at DESC, id DESC
                            LIMIT 1
                            """,
                            (resolved_id,),
                        )
                        obs_row = cur.fetchone()
                        routes_raw = str(stop_row["routes_json"] or "[]")
                        try:
                            parsed_routes = json.loads(routes_raw)
                        except Exception:
                            parsed_routes = []
                        return {
                            "exists": True,
                            "stopId": resolved_id,
                            "studyAreaId": stop_row["study_area_id"],
                            "segmentId": stop_row["segment_id"],
                            "sumoBusStopId": stop_row["sumo_bus_stop_id"],
                            "tspDetectorId": stop_row["tsp_detector_id"],
                            "junctionId": stop_row["junction_id"],
                            "stopName": str(stop_row["stop_name"]),
                            "platformAreaM2": float(stop_row["platform_area_m2"] or DEFAULT_PLATFORM_AREA_M2),
                            "latitude": float(stop_row["latitude"]) if stop_row["latitude"] is not None else None,
                            "longitude": float(stop_row["longitude"]) if stop_row["longitude"] is not None else None,
                            "routes": [str(r) for r in parsed_routes] if isinstance(parsed_routes, list) else [],
                            "waitingPassengers": int(obs_row["waiting_passengers"]) if obs_row is not None else 20,
                            "alightingEstimate": int(obs_row["alighting_estimate"]) if obs_row is not None else None,
                            "observedAt": str(obs_row["observed_at"]) if obs_row is not None else datetime.now(timezone.utc).isoformat(),
                            "sourceMode": str(obs_row["source_mode"]) if obs_row is not None else "REPLAY",
                            "sensorType": str(obs_row["sensor_type"]) if obs_row is not None else "TOF_OPTICAL_GRID",
                            "qualityScore": float(obs_row["quality_score"]) if obs_row is not None else 0.99,
                        }
        except Exception:
            pass

        for stop in FALLBACK_CORRIDOR_STOPS:
            if normalized_lookup in {str(stop["id"]), str(stop["sumoBusStopId"])}:
                return {
                    "exists": True,
                    **stop,
                    "observedAt": datetime.now(timezone.utc).isoformat(),
                    "sourceMode": "REPLAY",
                    "sensorType": "TOF_OPTICAL_GRID",
                    "qualityScore": 0.99,
                }

        # Generalized unknown municipal stop fallback (non-hardcoded corridor invariant)
        prof = DEFAULT_STOP_PROFILES.get(normalized_lookup)
        default_wait = int(prof["base_demand"]) if isinstance(prof, dict) else 20
        return {
            "exists": False,
            "stopId": normalized_lookup,
            "stopName": f"Transit Stop {normalized_lookup}",
            "platformAreaM2": DEFAULT_PLATFORM_AREA_M2,
            "routes": ["BUS-CORRIDOR-01"],
            "waitingPassengers": default_wait,
            "alightingEstimate": None,
            "observedAt": datetime.now(timezone.utc).isoformat(),
            "sourceMode": "REPLAY",
            "sensorType": "TOF_OPTICAL_GRID",
            "qualityScore": 0.95,
        }

    def list_stops(self, study_area_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Lists registered corridor transit stops with latest crowd flow density,
        surge status, and expected dwell estimate (observing state separation).
        """
        stops_rows: List[Dict[str, Any]] = []
        try:
            db_path = settings.resolved_sqlite_path
            if db_path.exists():
                with sqlite3.connect(str(db_path)) as conn:
                    conn.row_factory = sqlite3.Row
                    cur = conn.cursor()
                    if study_area_id:
                        cur.execute(
                            """
                            SELECT id, study_area_id, segment_id, sumo_bus_stop_id,
                                   tsp_detector_id, junction_id, stop_name,
                                   platform_area_m2, routes_json
                            FROM transit_stops
                            WHERE study_area_id = ?
                            ORDER BY id ASC
                            """,
                            (study_area_id,),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT id, study_area_id, segment_id, sumo_bus_stop_id,
                                   tsp_detector_id, junction_id, stop_name,
                                   platform_area_m2, routes_json
                            FROM transit_stops
                            ORDER BY id ASC
                            """
                        )
                    for row in cur.fetchall():
                        stop_id = str(row["id"])
                        meta = self._resolve_stop_metadata_and_latest_obs(stop_id)
                        stops_rows.append(meta)
        except Exception:
            stops_rows = []

        if not stops_rows:
            stops_rows = [
                self._resolve_stop_metadata_and_latest_obs(str(s["id"]))
                for s in FALLBACK_CORRIDOR_STOPS
                if not study_area_id or str(s.get("studyAreaId")) == study_area_id
            ]

        now_hour = datetime.now(timezone.utc).hour
        enriched: List[Dict[str, Any]] = []
        for meta in stops_rows:
            waiting = int(meta.get("waitingPassengers", 20))
            area = float(meta.get("platformAreaM2", DEFAULT_PLATFORM_AREA_M2))
            surge = evaluate_crowd_surge(waiting, area)
            routes_list = meta.get("routes") or ["BUS-CORRIDOR-01"]
            first_route = str(routes_list[0]) if routes_list else "BUS-CORRIDOR-01"
            pred = self.predict_dwell_time(
                stop_id=str(meta["stopId"]),
                route_id=first_route,
                current_crowd=waiting,
                hour=now_hour,
                alighting_count=meta.get("alightingEstimate"),
                platform_area_m2=area,
                stop_name=str(meta.get("stopName") or meta["stopId"]),
                persist_forecast=False,
            )
            enriched.append({
                "stopId": str(meta["stopId"]),
                "studyAreaId": meta.get("studyAreaId"),
                "segmentId": meta.get("segmentId"),
                "sumoBusStopId": meta.get("sumoBusStopId"),
                "tspDetectorId": meta.get("tspDetectorId"),
                "junctionId": meta.get("junctionId"),
                "stopName": str(meta.get("stopName") or meta["stopId"]),
                "observedAt": str(meta.get("observedAt") or datetime.now(timezone.utc).isoformat()),
                "waitingPassengers": waiting,
                "alightingEstimate": int(meta.get("alightingEstimate") or 0),
                "platformAreaM2": surge["platformAreaM2"],
                "crowdDensityPaxM2": surge["crowdDensityPaxM2"],
                "surgeRisk": surge["surgeRisk"],
                "surgeAlertActive": surge["surgeAlertActive"],
                "alertCode": surge["alertCode"],
                "latitude": meta.get("latitude"),
                "longitude": meta.get("longitude"),
                "routes": routes_list,
                "expectedDwellSec": pred.expectedDwellSec,
                "confidenceInterval90": pred.confidenceInterval90,
                "provenance": {
                    "sourceMode": str(meta.get("sourceMode") or "REPLAY"),
                    "sensorType": str(meta.get("sensorType") or "TOF_OPTICAL_GRID"),
                    "qualityStatus": "VALID",
                    "qualityScore": float(meta.get("qualityScore") or 0.99),
                    "unit": "passengers/m2",
                },
                "advisoryNotice": TRANSIT_ADVISORY_NOTICE,
            })
        return enriched

    def record_observation(
        self,
        stop_id: str,
        waiting_passengers: int,
        alighting_estimate: int = 0,
        platform_area_m2: Optional[float] = None,
        observed_at: Optional[str] = None,
        source_mode: str = "LIVE",
        sensor_type: str = "TOF_OPTICAL_GRID",
        quality_score: float = 0.99,
    ) -> Dict[str, Any]:
        """
        Persists a validated ToF optical passenger observation strictly into
        transit_stop_observations without overwriting predicted dwell tables.
        """
        meta = self._resolve_stop_metadata_and_latest_obs(stop_id)
        if not meta.get("exists"):
            raise LookupError(f"Transit stop '{stop_id}' not found.")
        resolved_stop_id = str(meta["stopId"])
        area = float(platform_area_m2) if platform_area_m2 is not None else float(meta.get("platformAreaM2", DEFAULT_PLATFORM_AREA_M2))
        obs_ts = observed_at or datetime.now(timezone.utc).isoformat()
        surge = evaluate_crowd_surge(waiting_passengers, area)
        normalized_mode = source_mode.upper() if source_mode.upper() in {"LIVE", "REPLAY", "SIMULATION"} else "LIVE"

        db_path = settings.resolved_sqlite_path
        if db_path.exists():
            with sqlite3.connect(str(db_path)) as conn:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT OR IGNORE INTO transit_stops (
                        id, stop_name, platform_area_m2, routes_json
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (
                        resolved_stop_id,
                        str(meta.get("stopName") or f"Transit Stop {resolved_stop_id}"),
                        area,
                        json.dumps(meta.get("routes") or ["BUS-CORRIDOR-01"]),
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO transit_stop_observations (
                        stop_id, observed_at, waiting_passengers, alighting_estimate,
                        platform_area_m2, crowd_density_pax_m2, surge_risk,
                        surge_alert_triggered, source_mode, sensor_type, quality_score
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        resolved_stop_id,
                        obs_ts,
                        int(waiting_passengers),
                        int(alighting_estimate),
                        area,
                        float(surge["crowdDensityPaxM2"]),
                        str(surge["surgeRisk"]),
                        1 if surge["surgeAlertActive"] else 0,
                        normalized_mode,
                        str(sensor_type),
                        float(quality_score),
                    ),
                )
                conn.commit()

        return {
            "stopId": resolved_stop_id,
            "stopName": str(meta.get("stopName") or resolved_stop_id),
            "observedAt": obs_ts,
            **surge,
            "provenance": {
                "sourceMode": normalized_mode,
                "sensorType": str(sensor_type),
                "qualityStatus": "VALID",
                "qualityScore": float(quality_score),
                "unit": "passengers/m2",
            },
        }

    def _persist_forecast(self, prediction: DwellPrediction) -> None:
        """Persists PREDICTED dwell output strictly in transit_dwell_forecasts."""
        try:
            db_path = settings.resolved_sqlite_path
            if not db_path.exists():
                return
            with sqlite3.connect(str(db_path)) as conn:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT 1 FROM transit_stops WHERE id = ? LIMIT 1
                    """,
                    (prediction.stopId,),
                )
                if cur.fetchone() is None:
                    return
                cur.execute(
                    """
                    INSERT INTO transit_dwell_forecasts (
                        stop_id, route_id, model_version_id, forecast_generated_at,
                        expected_dwell_sec, lower_90_sec, upper_90_sec,
                        predicted_boarding, predicted_alighting, t_ready_offset_sec,
                        crowd_density_pax_m2, surge_risk, source_mode, shap_attributions_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PREDICTED', ?)
                    """,
                    (
                        prediction.stopId,
                        prediction.routeId,
                        str(prediction.provenance.get("modelId") or "transit-dwell-xgb-v1"),
                        prediction.generatedAt,
                        prediction.expectedDwellSec,
                        float(prediction.confidenceInterval90[0]),
                        float(prediction.confidenceInterval90[1]),
                        prediction.predictedBoarding,
                        prediction.predictedAlighting,
                        prediction.tReadyOffsetSec,
                        prediction.crowdDensityPaxM2,
                        prediction.surgeRisk,
                        json.dumps(prediction.shapAttributions),
                    ),
                )
                conn.commit()
        except Exception:
            pass

    def predict_dwell_time(
        self,
        stop_id: str,
        route_id: str = "BUS-CORRIDOR-01",
        current_crowd: Optional[int] = None,
        hour: Optional[int] = None,
        alighting_count: Optional[int] = None,
        platform_area_m2: Optional[float] = None,
        route_headway_min: float = 10.0,
        arrival_eta_sec: float = 0.0,
        day_of_week: Optional[int] = None,
        stop_name: Optional[str] = None,
        persist_forecast: bool = False,
    ) -> DwellPrediction:
        """
        Predicts transit vehicle dwell duration using:
          t_dwell = t_door + beta * N_boarding + gamma * N_alighting + epsilon
        and computes platform crowd surge + TSP release readiness (T_ready - 8s).
        """
        now_utc = datetime.now(timezone.utc)
        eff_hour = int(hour) % 24 if hour is not None else now_utc.hour
        eff_dow = int(day_of_week) % 7 if day_of_week is not None else now_utc.weekday()

        meta = self._resolve_stop_metadata_and_latest_obs(stop_id)
        if not meta.get("exists"):
            raise LookupError(f"Transit stop '{stop_id}' not found.")
        resolved_stop_id = str(meta["stopId"])
        resolved_name = stop_name or str(meta.get("stopName") or resolved_stop_id)
        eff_area = (
            max(1.0, float(platform_area_m2))
            if platform_area_m2 is not None
            else float(meta.get("platformAreaM2", DEFAULT_PLATFORM_AREA_M2))
        )
        eff_crowd = (
            max(0, int(current_crowd))
            if current_crowd is not None
            else max(0, int(meta.get("waitingPassengers", 20)))
        )

        feat = extract_dwell_feature_row(
            current_crowd=eff_crowd,
            route_id=route_id,
            hour=eff_hour,
            day_of_week=eff_dow,
            platform_area_m2=eff_area,
            alighting_override=alighting_count,
            route_headway_min=route_headway_min,
        )
        n_boarding = float(feat["n_boarding"])
        n_alighting = float(feat["n_alighting"])
        physics_base = compute_physical_base_dwell(n_boarding, n_alighting)

        surge = evaluate_crowd_surge(eff_crowd, eff_area)
        conformal_summary: Optional[Dict[str, Any]] = None
        eval_metrics: Optional[Dict[str, Any]] = None
        explanation: Dict[str, Any] = {"available": False, "topContributors": []}
        model_id = "transit-dwell-physics-fallback"
        quality_status = "DEGRADED"

        if isinstance(self.artifact, dict) and self.artifact.get("residual_model") is not None:
            residual_model = self.artifact["residual_model"]
            feature_cols = list(self.artifact.get("features") or TRANSIT_DWELL_FEATURE_COLUMNS)
            input_df = pd.DataFrame([feat], columns=feature_cols)
            raw_eps = float(residual_model.predict(input_df[feature_cols])[0])
            epsilon_sec = max(0.0, round(raw_eps, 2))
            expected_dwell = round(physics_base + epsilon_sec, 2)
            conformal_summary = self.artifact.get("conformal_calibration")
            raw_metrics = self.artifact.get("metrics")
            eval_metrics = dict(raw_metrics) if isinstance(raw_metrics, dict) else None
            model_id = str(self.artifact.get("model_id", "transit-dwell-xgb-v1"))
            quality_status = "VALID"
            explanation = LocalModelExplainer.explain_prediction(
                model=residual_model,
                input_df=input_df,
                feature_names=feature_cols,
                top_k=5,
                displayed_prediction=epsilon_sec,
            )
        else:
            epsilon_sec = round(1.4 + 2.4 * max(0.0, float(feat["crowd_density_pax_m2"]) - 0.6), 2)
            expected_dwell = round(physics_base + epsilon_sec, 2)

        conformal_bands = _build_conformal_bands(expected_dwell, conformal_summary)
        band_90 = conformal_bands.get("interval90") or {}
        lower_90 = float(band_90.get("lower", max(T_DOOR_SEC, round(expected_dwell - 4.0, 2))))
        upper_90 = float(band_90.get("upper", round(expected_dwell + 4.0, 2)))
        ci90 = [round(lower_90, 2), round(upper_90, 2)]

        eta_sec = max(0.0, float(arrival_eta_sec))
        t_ready_offset = round(eta_sec + expected_dwell, 2)
        tsp_release_offset = round(max(0.0, t_ready_offset - TSP_HOLD_LEAD_SEC), 2)
        withhold_tsp = t_ready_offset > TSP_HOLD_LEAD_SEC

        shap_list = [
            {
                "feature": c["feature"],
                "displayName": c.get("displayName", c["feature"]),
                "contribution": c["contribution"],
                "impact": c.get("impact"),
            }
            for c in explanation.get("topContributors", [])[:5]
        ]

        prediction = DwellPrediction(
            stopId=resolved_stop_id,
            stopName=resolved_name,
            routeId=str(route_id),
            generatedAt=now_utc.isoformat(),
            observedWaitingPassengers=eff_crowd,
            platformAreaM2=surge["platformAreaM2"],
            crowdDensityPaxM2=surge["crowdDensityPaxM2"],
            surgeRisk=surge["surgeRisk"],
            surgeAlertActive=surge["surgeAlertActive"],
            alertCode=surge["alertCode"],
            surgeAdvisoryMessage=surge["surgeAdvisoryMessage"],
            tDoorSec=T_DOOR_SEC,
            betaBoardingSecPerPax=BETA_BOARDING_SEC_PER_PAX,
            gammaAlightingSecPerPax=GAMMA_ALIGHTING_SEC_PER_PAX,
            predictedBoarding=round(n_boarding, 2),
            predictedAlighting=round(n_alighting, 2),
            disturbanceEpsilonSec=epsilon_sec,
            expectedDwellSec=expected_dwell,
            confidenceInterval90=ci90,
            predictedDwellTimeSec={
                "expected": expected_dwell,
                "confidenceInterval90": ci90,
            },
            conformalIntervals=conformal_bands,
            tspHoldLeadSec=TSP_HOLD_LEAD_SEC,
            arrivalEtaSec=round(eta_sec, 2),
            tReadyOffsetSec=t_ready_offset,
            tspReleaseOffsetSec=tsp_release_offset,
            tspWithholdExtension=withhold_tsp,
            shapAttributions=shap_list,
            explanation=explanation,
            provenance={
                "sourceMode": "PREDICTED",
                "modelId": model_id,
                "qualityStatus": quality_status,
                "unit": "seconds",
                "evaluationMetrics": eval_metrics,
            },
            advisoryNotice=TRANSIT_ADVISORY_NOTICE,
        )

        if persist_forecast:
            self._persist_forecast(prediction)

        return prediction

    def get_model_metadata(self) -> Dict[str, Any]:
        """Returns registry metadata for ForecastService.list_models()."""
        if isinstance(self.artifact, dict):
            metrics = self.artifact.get("metrics") if isinstance(self.artifact.get("metrics"), dict) else {}
            return {
                "modelId": str(self.artifact.get("model_id", "transit-dwell-xgb-v1")),
                "domain": str(self.artifact.get("domain", "TRAFFIC")),
                "targetMetric": str(self.artifact.get("target_metric", "expectedDwellSec")),
                "horizonMinutes": int(self.artifact.get("horizon_minutes", 15)),
                "unit": str(self.artifact.get("unit", "seconds")),
                "status": str(self.artifact.get("status", "APPROVED_FOR_DEMO")),
                "testMae": metrics.get("testMAE"),
                "testRmse": metrics.get("testRMSE"),
                "improvementVsPersistencePct": metrics.get("improvementVsPersistencePct"),
                "trainedAt": str(self.artifact.get("trained_at", "")),
                "localityCaveat": str(self.artifact.get("locality_caveat", "")),
            }
        return {
            "modelId": "transit-dwell-physics-fallback",
            "domain": "TRAFFIC",
            "targetMetric": "expectedDwellSec",
            "horizonMinutes": 15,
            "unit": "seconds",
            "status": "FALLBACK",
            "testMae": None,
            "testRmse": None,
            "improvementVsPersistencePct": None,
            "trainedAt": "",
            "localityCaveat": "Heuristic physics fallback: transit dwell model artifact unavailable.",
        }


transit_dwell_service = TransitDwellService()


def predict_dwell_time(
    stop_id: str,
    route_id: str = "BUS-CORRIDOR-01",
    current_crowd: Optional[int] = None,
    hour: Optional[int] = None,
    **kwargs: Any,
) -> DwellPrediction:
    """Module-level convenience wrapper matching TASK-06 service signature."""
    return transit_dwell_service.predict_dwell_time(
        stop_id=stop_id,
        route_id=route_id,
        current_crowd=current_crowd,
        hour=hour,
        **kwargs,
    )
