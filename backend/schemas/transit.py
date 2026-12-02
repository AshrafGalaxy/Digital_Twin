"""
transit.py

Pydantic API response and ingestion schemas for Multimodal Transit Stop
Crowd Flow & Dynamic Dwell Time Forecasting (TASK-06).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class TransitProvenance(BaseModel):
    sourceMode: str
    sensorType: Optional[str] = None
    modelId: Optional[str] = None
    qualityStatus: str = "VALID"
    qualityScore: Optional[float] = None
    unit: Optional[str] = None
    evaluationMetrics: Optional[Dict[str, Any]] = None


class TransitStopCrowdResponse(BaseModel):
    stopId: str
    studyAreaId: Optional[str] = None
    segmentId: Optional[str] = None
    sumoBusStopId: Optional[str] = None
    tspDetectorId: Optional[str] = None
    junctionId: Optional[str] = None
    stopName: str
    observedAt: str
    waitingPassengers: int
    alightingEstimate: int = 0
    platformAreaM2: float = 45.0
    crowdDensityPaxM2: float
    surgeRisk: str
    surgeAlertActive: bool
    alertCode: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    routes: List[str] = []
    expectedDwellSec: Optional[float] = None
    confidenceInterval90: Optional[List[float]] = None
    provenance: TransitProvenance
    advisoryNotice: str


class TransitStopsListResponse(BaseModel):
    count: int
    surgeAlertsCount: int
    surgeThresholdPaxM2: float = 2.5
    stops: List[TransitStopCrowdResponse]


class DwellIntervalSummary(BaseModel):
    expected: float
    confidenceInterval90: List[float]


class DwellShapAttribution(BaseModel):
    feature: str
    displayName: str
    contribution: float
    impact: Optional[str] = None


class DwellForecastResponse(BaseModel):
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
    predictedDwellTimeSec: DwellIntervalSummary
    conformalIntervals: Dict[str, Any]
    tspHoldLeadSec: float = 8.0
    arrivalEtaSec: float = 0.0
    tReadyOffsetSec: float
    tspReleaseOffsetSec: float
    tspWithholdExtension: bool
    shapAttributions: List[DwellShapAttribution] = []
    explanation: Dict[str, Any] = {}
    provenance: TransitProvenance
    advisoryNotice: str


class TransitObservationIngestRequest(BaseModel):
    observedAt: Optional[str] = Field(None, description="ISO-8601 observation timestamp")
    waitingPassengers: int = Field(..., ge=0, le=5000, description="Optical/ToF waiting passenger count")
    alightingEstimate: int = Field(0, ge=0, le=1000, description="Estimated alighting passenger count")
    platformAreaM2: Optional[float] = Field(None, gt=0.0, description="Effective waiting platform area in m2")
    sourceMode: str = Field("LIVE", description="Provenance mode (LIVE, REPLAY, or SIMULATION)")
    sensorType: str = Field("TOF_OPTICAL_GRID", description="Passenger counting sensor modality")
    qualityScore: float = Field(0.99, ge=0.0, le=1.0, description="Sensor quality confidence score")
