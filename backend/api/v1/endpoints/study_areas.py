"""
study_areas.py

REST API endpoints for location-agnostic Study Area Onboarding and Network Topology
Importer (TASK-11).
"""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.api.v1.endpoints.auth import get_current_authenticated_officer
from backend.services.study_area_onboarding import study_area_onboarding_service

router = APIRouter(prefix="/study-areas", tags=["Study Areas Onboarding"])


class StudyAreaOnboardRequest(BaseModel):
    id: str = Field(..., min_length=2, max_length=128)
    name: str = Field(..., min_length=2, max_length=255)
    city: str = Field(..., min_length=1, max_length=100)
    state: Optional[str] = Field("N/A", max_length=100)
    country: str = Field(..., min_length=1, max_length=100)
    primaryHighway: Optional[str] = Field("", max_length=255)
    timezone: str = Field("UTC", max_length=64)
    version: str = Field("1.0.0", max_length=64)
    sumoNetFile: Optional[str] = Field(None, max_length=255)
    crosswalkWidthM: float = Field(7.0, gt=0.0, le=60.0)
    minWalkTimeSec: float = Field(7.0, gt=0.0, le=120.0)
    calibrationParams: Optional[Dict[str, Any]] = None
    networkGeojson: Dict[str, Any]


class VerifyLayersRequest(BaseModel):
    layers: Dict[str, bool]


@router.get("")
async def list_study_areas() -> Dict[str, Any]:
    """Lists all registered study areas and their active topology verification status."""
    areas: List[Dict[str, Any]] = await study_area_onboarding_service.list_study_areas()
    return {
        "studyAreas": areas,
        "count": len(areas),
        "provenance": {
            "sourceMode": "REPLAY",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "qualityStatus": "VALID",
        },
    }


@router.get("/{study_area_id}")
async def get_study_area_detail(study_area_id: str) -> Dict[str, Any]:
    """Returns detailed metadata, bounding box, and verification status for a study area."""
    area = await study_area_onboarding_service.get_study_area(study_area_id)
    if area is None:
        raise HTTPException(status_code=404, detail=f"Study area '{study_area_id}' not found.")
    return {
        "studyArea": area,
        "provenance": {
            "sourceMode": "REPLAY",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "qualityStatus": "VALID",
        },
    }


@router.post("/onboard", status_code=201)
async def onboard_study_area(
    req: StudyAreaOnboardRequest,
    _officer: Dict[str, Any] = Depends(get_current_authenticated_officer),
) -> Dict[str, Any]:
    """Registers a new location-agnostic study area and imports its GeoJSON network topology."""
    try:
        created = await study_area_onboarding_service.onboard_study_area(req.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {
        "studyArea": created,
        "provenance": {
            "sourceMode": "REPLAY",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "qualityStatus": "VALID",
        },
    }


@router.post("/{study_area_id}/verify")
async def verify_study_area_layers(
    study_area_id: str,
    req: VerifyLayersRequest,
    _officer: Dict[str, Any] = Depends(get_current_authenticated_officer),
) -> Dict[str, Any]:
    """Updates 5-layer onboarding verification flags and promotes to ACTIVE only when all pass."""
    updated = await study_area_onboarding_service.verify_study_area_layers(study_area_id, req.layers)
    if updated is None:
        raise HTTPException(status_code=404, detail=f"Topology for study area '{study_area_id}' not found.")
    return {
        "studyArea": updated,
        "provenance": {
            "sourceMode": "REPLAY",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "qualityStatus": "VALID",
        },
    }


@router.get("/{study_area_id}/topology")
async def get_study_area_topology(study_area_id: str) -> Dict[str, Any]:
    """Returns active network graph GeoJSON, node/edge counts, and calibration metadata."""
    topo = await study_area_onboarding_service.get_topology(study_area_id)
    if topo is None:
        raise HTTPException(status_code=404, detail=f"Topology for study area '{study_area_id}' not found.")
    return {
        "topology": topo,
        "provenance": {
            "sourceMode": "REPLAY",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "qualityStatus": "VALID",
        },
    }
