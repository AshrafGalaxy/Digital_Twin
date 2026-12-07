"""
forecasts.py

API endpoints for querying real-time traffic and energy forecasts,
prediction intervals, model versions, and baseline accuracy comparisons.
All outputs are strictly tagged as PREDICTED provenance.
"""

import logging
from typing import List, Optional
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger(__name__)

from backend.services.forecast_service import ForecastService
from backend.schemas.forecasts import (
    TrafficForecastResponse,
    EnergyForecastResponse,
    ModelVersionInfo,
    QueueForecastResponse,
)

router = APIRouter(prefix="/forecasts", tags=["Forecasts & Predictive ML"])
forecast_service = ForecastService()


@router.get("/queue/{segment_id}", response_model=QueueForecastResponse)
def get_queue_forecast(
    segment_id: str,
    horizon_minutes: int = Query(30, description="Forecast horizon in minutes (15, 30, 45, or 60)"),
    current_queue_meters: Optional[float] = Query(None, ge=0.0, description="Current observed queue length in meters"),
    storage_meters: Optional[float] = Query(None, gt=0.0, description="Approach physical queue storage capacity in meters"),
    volume_capacity_ratio: Optional[float] = Query(None, ge=0.0, le=2.0, description="Volume-to-capacity ratio (V/C)"),
    rainfall_intensity_mmh: float = Query(0.0, ge=0.0, description="Current rainfall intensity in mm/h"),
):
    """
    Returns multi-horizon quantile queue length (q10/q50/q90), spillback probability,
    conformal intervals, and top-5 TreeSHAP attributions for a corridor segment.
    """
    try:
        return forecast_service.get_queue_forecast(
            segment_id=segment_id,
            horizon_minutes=horizon_minutes,
            current_queue_meters=current_queue_meters,
            storage_meters=storage_meters,
            volume_capacity_ratio=volume_capacity_ratio,
            rainfall_intensity_mmh=rainfall_intensity_mmh,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        logger.error("Queue forecast generation failed for segment %s: %s", segment_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate queue length forecast.")


@router.get("/traffic/{segment_id}", response_model=TrafficForecastResponse)
def get_traffic_forecast(
    segment_id: str,
    current_speed: Optional[float] = Query(None, description="Optional current observed speed in km/h"),
    horizon_minutes: int = Query(15, description="Forecast horizon in minutes (15, 30, or 60)"),
):
    """
    Returns a 15m, 30m, or 60m ahead vehicle speed forecast for a corridor road segment.
    Includes 80%/90% conformal calibration intervals, baseline comparison, and model version.
    """
    if horizon_minutes not in (15, 30, 60):
        raise HTTPException(
            status_code=422,
            detail="Unsupported horizon_minutes. Supported traffic speed horizons are 15, 30, or 60.",
        )
    try:
        if horizon_minutes == 15:
            forecast = forecast_service.get_traffic_forecast(segment_id, current_speed=current_speed)
        else:
            forecast = forecast_service.get_traffic_forecast(
                segment_id,
                current_speed=current_speed,
                horizon_minutes=horizon_minutes,
            )
        return forecast
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        logger.error("Traffic forecast generation failed for segment %s: %s", segment_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate traffic forecast.")


@router.get("/energy/{building_id}", response_model=EnergyForecastResponse)
def get_energy_forecast(
    building_id: str,
    current_kw: Optional[float] = Query(None, description="Optional current observed load in kW")
):
    """
    Returns a 60-minute ahead active power demand forecast for a commercial building.
    Includes 80% prediction interval, peak load advisory threshold flag, and baseline comparison.
    """
    try:
        forecast = forecast_service.get_energy_forecast(building_id, current_kw=current_kw)
        return forecast
    except Exception as e:
        logger.error("Energy forecast generation failed for building %s: %s", building_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate energy forecast.")


@router.get("/models", response_model=List[ModelVersionInfo])
def list_forecast_models():
    """Lists all active forecasting models and test evaluation metrics."""
    return forecast_service.list_models()
