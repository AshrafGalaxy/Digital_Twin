"""
transit.py

FastAPI endpoints for Multimodal Transit Stop Crowd Flow Monitoring and
Dynamic Dwell Time Forecasting (TASK-06).
All forecast outputs carry strict PREDICTED provenance and non-actuation boundaries.
"""

from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from backend.schemas.transit import (
    DwellForecastResponse,
    TransitObservationIngestRequest,
    TransitStopsListResponse,
)
from backend.services.transit_dwell_service import transit_dwell_service
from ml.pipelines.transit_dwell_pipeline import SURGE_DENSITY_THRESHOLD_PAX_M2

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/transit", tags=["Multimodal Transit & Dwell Forecasting"])


@router.get("/stops", response_model=TransitStopsListResponse)
def list_corridor_transit_stops(
    study_area_id: Optional[str] = Query(
        None,
        description="Optional study area identifier to filter corridor transit stops",
    ),
):
    """
    Lists registered corridor transit stops with latest ToF optical waiting passenger counts,
    platform density (pax/m2), surge risk status, and expected dwell times.
    """
    try:
        stops = transit_dwell_service.list_stops(study_area_id=study_area_id)
        surge_count = sum(1 for s in stops if bool(s.get("surgeAlertActive")))
        return {
            "count": len(stops),
            "surgeAlertsCount": surge_count,
            "surgeThresholdPaxM2": SURGE_DENSITY_THRESHOLD_PAX_M2,
            "stops": stops,
        }
    except Exception as e:
        logger.error("Failed to list transit stops: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to retrieve corridor transit stops.")


@router.get("/stops/{stop_id}/dwell-forecast", response_model=DwellForecastResponse)
def get_transit_stop_dwell_forecast(
    stop_id: str,
    route_id: str = Query("BUS-CORRIDOR-01", description="Incoming transit route identifier"),
    current_crowd: Optional[int] = Query(
        None,
        ge=0,
        le=5000,
        description="Observed waiting passenger count at stop platform",
    ),
    hour: Optional[int] = Query(
        None,
        ge=0,
        le=23,
        description="Reference local hour of day (0-23)",
    ),
    alighting_count: Optional[int] = Query(
        None,
        ge=0,
        le=1000,
        description="Optional alighting passenger count override",
    ),
    platform_area_m2: Optional[float] = Query(
        None,
        gt=0.0,
        description="Optional effective shelter waiting area in m2",
    ),
    arrival_eta_sec: float = Query(
        0.0,
        ge=0.0,
        le=3600.0,
        description="Bus arrival ETA in seconds for T_ready TSP window calculation",
    ),
    persist: bool = Query(
        False,
        description="Whether to append forecast snapshot to transit_dwell_forecasts",
    ),
):
    """
    Forecasts dynamic transit bus dwell time, 90% conformal interval, platform
    crowd surge risk (CROWD_SURGE_ALERT when D_stop > 2.5 pax/m2), and
    TSP departure readiness timing (T_ready - 8s).
    """
    try:
        pred = transit_dwell_service.predict_dwell_time(
            stop_id=stop_id,
            route_id=route_id,
            current_crowd=current_crowd,
            hour=hour,
            alighting_count=alighting_count,
            platform_area_m2=platform_area_m2,
            arrival_eta_sec=arrival_eta_sec,
            persist_forecast=persist,
        )
        return pred
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        logger.error("Dwell forecast failed for stop %s: %s", stop_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to compute transit stop dwell forecast.")


@router.post("/stops/{stop_id}/observations")
def ingest_transit_stop_observation(
    stop_id: str,
    payload: TransitObservationIngestRequest,
):
    """
    Ingests privacy-preserving ToF optical crowd count telemetry strictly into
    transit_stop_observations without overwriting predicted dwell outputs.
    """
    try:
        return transit_dwell_service.record_observation(
            stop_id=stop_id,
            waiting_passengers=payload.waitingPassengers,
            alighting_estimate=payload.alightingEstimate,
            platform_area_m2=payload.platformAreaM2,
            observed_at=payload.observedAt,
            source_mode=payload.sourceMode,
            sensor_type=payload.sensorType,
            quality_score=payload.qualityScore,
        )
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        logger.error("Observation ingestion failed for stop %s: %s", stop_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to ingest transit stop observation.")
