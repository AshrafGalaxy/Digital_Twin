"""
spatial.py

FastAPI endpoints for the Spatial Fidelity Foundation (Phase 8A).
Exposes the versioned spatial registry, SUMO-to-PostGIS cross-references,
and 3D-ready GeoJSON layers for Cesium and MapLibre.
"""

from typing import Any, Dict, Optional
from fastapi import APIRouter, HTTPException, Query, Path

from backend.schemas.spatial import SpatialRegistryCatalog, SpatialEntityResolution
from backend.services.spatial_registry_service import spatial_service

router = APIRouter(prefix="/spatial", tags=["Spatial Registry & 3D Geometry"])


@router.get("/registry", response_model=Dict[str, Any])
async def get_spatial_registry(
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Returns the complete, authoritative corridor spatial registry (or custom study area registry).
    Contains versioned mappings between entities, simulation IDs, signal controllers, buildings, and sensors.
    """
    try:
        if study_area_id and spatial_service._is_custom_study_area(study_area_id):
            return spatial_service.get_catalog_dict(study_area_id=study_area_id)
        return spatial_service.catalog.model_dump()
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (FileNotFoundError, RuntimeError):
        raise HTTPException(status_code=503, detail="Spatial registry catalog unavailable")


@router.get("/corridor-3d", response_model=Dict[str, Any])
async def get_corridor_3d_geojson(
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Returns a unified 3D GeoJSON FeatureCollection structured for 2D/3D canvas ingestion.
    Includes extruded building footprints with height/level attributes,
    road centerlines with lane counts, signal heads at stop lines, and sensor markers.
    """
    try:
        return spatial_service.get_corridor_3d_geojson(study_area_id=study_area_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (FileNotFoundError, RuntimeError):
        raise HTTPException(status_code=503, detail="Spatial registry catalog unavailable")


@router.get("/layers/{layer_name}", response_model=Dict[str, Any])
async def get_spatial_layer(
    layer_name: str = Path(..., description="Target layer: buildings, roads, intersections, signals, sensors, trees, secondary_streets, study_area"),
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Returns a GeoJSON FeatureCollection filtered to a specific spatial layer.
    """
    valid_layers = {"buildings", "roads", "intersections", "signals", "sensors", "trees", "secondary_streets", "study_area"}
    norm_layer = layer_name.lower().strip()
    if norm_layer not in valid_layers:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid layer '{layer_name}'. Valid layers are: {', '.join(sorted(valid_layers))}"
        )
    try:
        return spatial_service.get_layer_geojson(norm_layer, study_area_id=study_area_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (FileNotFoundError, RuntimeError):
        raise HTTPException(status_code=503, detail="Spatial registry catalog unavailable")


@router.get("/resolve/{entity_id}", response_model=SpatialEntityResolution)
async def resolve_spatial_entity(
    entity_id: str = Path(..., description="Canonical URN or short-form ID of the entity"),
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Resolves any entity identifier to its coordinates, simulation ID,
    and associated spatial properties.
    """
    try:
        res = spatial_service.resolve_entity(entity_id, study_area_id=study_area_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (FileNotFoundError, RuntimeError):
        raise HTTPException(status_code=503, detail="Spatial registry catalog unavailable")
    if not res.spatialFound:
        raise HTTPException(status_code=404, detail=f"Entity '{entity_id}' not found in spatial registry")
    return res


@router.get("/signals", response_model=Dict[str, Any])
async def get_signal_registry(
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Returns the signal controller and signal group mapping specifications.
    """
    try:
        if study_area_id and spatial_service._is_custom_study_area(study_area_id):
            sig_layer = spatial_service.get_layer_geojson("signals", study_area_id=study_area_id)
            ix_layer = spatial_service.get_layer_geojson("intersections", study_area_id=study_area_id)
            controllers = sig_layer["features"] or ix_layer["features"]
            return {
                "registryVersion": "1.0.0-custom",
                "studyAreaId": study_area_id,
                "totalControllers": len(controllers),
                "controllers": controllers,
            }
        cat = spatial_service.catalog
        return {
            "registryVersion": cat.registryVersion,
            "studyAreaId": cat.studyAreaId,
            "totalControllers": len(cat.signalControllers),
            "controllers": [c.model_dump() for c in cat.signalControllers],
        }
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/buildings", response_model=Dict[str, Any])
async def get_building_registry(
    study_area_id: Optional[str] = Query(None, description="Optional custom study area ID"),
):
    """
    Returns building footprint polygons, heights, levels, and energy zone associations.
    """
    try:
        if study_area_id and spatial_service._is_custom_study_area(study_area_id):
            bld_layer = spatial_service.get_layer_geojson("buildings", study_area_id=study_area_id)
            return {
                "registryVersion": "1.0.0-custom",
                "studyAreaId": study_area_id,
                "totalBuildings": len(bld_layer["features"]),
                "buildings": bld_layer["features"],
            }
        cat = spatial_service.catalog
        return {
            "registryVersion": cat.registryVersion,
            "studyAreaId": cat.studyAreaId,
            "totalBuildings": len(cat.buildingZoneMappings),
            "buildings": [b.model_dump() for b in cat.buildingZoneMappings],
        }
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
