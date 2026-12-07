"""
assets.py

Endpoints for querying static corridor assets: intersections, road segments,
sensors, and representative building zones.
"""

import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.database import get_db

logger = logging.getLogger("digital_twin.assets")

router = APIRouter(prefix="/assets", tags=["Corridor Assets"])

CORRIDOR_ASSETS_PATH = Path("data/samples/corridor_assets.json")
CORRIDOR_ASSETS_FALLBACK = Path("../data/samples/corridor_assets.json")
SENSOR_REGISTRY_PATH = Path("data/samples/sensor_registry.json")
SENSOR_REGISTRY_FALLBACK = Path("../data/samples/sensor_registry.json")
ENERGY_ASSETS_PATH = Path("data/samples/energy_assets.json")
ENERGY_ASSETS_FALLBACK = Path("../data/samples/energy_assets.json")


def _load_json_file(primary: Path, fallback: Path) -> Dict[str, Any]:
    path = primary if primary.exists() else fallback
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"Asset file {primary.name} not found")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except Exception:
            return default
    return raw


@router.get("/intersections", response_model=List[Dict[str, Any]])
async def get_intersections(
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db),
):
    if study_area_id:
        try:
            res = await session.execute(
                text(
                    "SELECT id, name, control_type, cycle_time_sec, phases_count, geom "
                    "FROM intersections WHERE study_area_id = :study_area_id ORDER BY id ASC"
                ),
                {"study_area_id": study_area_id},
            )
            rows = res.fetchall()
            if rows:
                seg_res = await session.execute(
                    text(
                        "SELECT id, geom FROM road_segments WHERE study_area_id = :study_area_id ORDER BY id ASC"
                    ),
                    {"study_area_id": study_area_id},
                )
                seg_rows = seg_res.fetchall()
                seg_coords_list: List[tuple[str, List[List[float]]]] = []
                for sr in seg_rows:
                    s_geom = _safe_json_loads(sr[1], {})
                    s_coords = s_geom.get("coordinates", []) if isinstance(s_geom, dict) else []
                    if isinstance(s_coords, list) and s_coords:
                        seg_coords_list.append((str(sr[0]), s_coords))

                items: List[Dict[str, Any]] = []
                for r in rows:
                    geom = _safe_json_loads(r[5], {})
                    coords = geom.get("coordinates", []) if isinstance(geom, dict) else []
                    connected: List[str] = []
                    if isinstance(coords, list) and len(coords) >= 2:
                        ix_lon, ix_lat = float(coords[0]), float(coords[1])
                        for seg_id, s_coords in seg_coords_list:
                            for pt in s_coords:
                                if isinstance(pt, list) and len(pt) >= 2:
                                    dlon = abs(float(pt[0]) - ix_lon)
                                    dlat = abs(float(pt[1]) - ix_lat)
                                    if dlon <= 0.002 and dlat <= 0.002:
                                        connected.append(seg_id)
                                        break
                    items.append({
                        "id": str(r[0]),
                        "name": str(r[1]),
                        "controlType": str(r[2]),
                        "cycleTimeSec": int(r[3]) if r[3] is not None else 90,
                        "phases": int(r[4]) if r[4] is not None else 4,
                        "coordinates": coords,
                        "connectedSegments": connected,
                        "studyAreaId": study_area_id,
                    })
                return items
        except Exception as exc:
            logger.debug("DB intersection query fallback for %s: %s", study_area_id, exc)

        data = _load_json_file(CORRIDOR_ASSETS_PATH, CORRIDOR_ASSETS_FALLBACK)
        if study_area_id != data.get("studyAreaId"):
            return []
        return data.get("intersections", [])

    data = _load_json_file(CORRIDOR_ASSETS_PATH, CORRIDOR_ASSETS_FALLBACK)
    return data.get("intersections", [])


@router.get("/segments", response_model=List[Dict[str, Any]])
async def get_road_segments(
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db),
):
    if study_area_id:
        try:
            res = await session.execute(
                text(
                    "SELECT id, name, direction, lane_count, speed_limit_kmh, geom "
                    "FROM road_segments WHERE study_area_id = :study_area_id ORDER BY id ASC"
                ),
                {"study_area_id": study_area_id},
            )
            rows = res.fetchall()
            if rows:
                items: List[Dict[str, Any]] = []
                for r in rows:
                    geom = _safe_json_loads(r[5], {})
                    coords = geom.get("coordinates", []) if isinstance(geom, dict) else []
                    items.append({
                        "id": str(r[0]),
                        "name": str(r[1]),
                        "direction": str(r[2]),
                        "lanes": int(r[3]) if r[3] is not None else 2,
                        "speedLimitKmh": float(r[4]) if r[4] is not None else 50.0,
                        "coordinates": coords,
                        "studyAreaId": study_area_id,
                    })
                return items
        except Exception as exc:
            logger.debug("DB segment query fallback for %s: %s", study_area_id, exc)

        data = _load_json_file(CORRIDOR_ASSETS_PATH, CORRIDOR_ASSETS_FALLBACK)
        if study_area_id != data.get("studyAreaId"):
            return []
        return data.get("roadSegments", [])

    data = _load_json_file(CORRIDOR_ASSETS_PATH, CORRIDOR_ASSETS_FALLBACK)
    return data.get("roadSegments", [])


@router.get("/sensors", response_model=List[Dict[str, Any]])
async def get_sensors(
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db),
):
    if study_area_id:
        try:
            res = await session.execute(
                text(
                    "SELECT id, name, linked_segment_id, direction, sensor_type, "
                    "sampling_interval_sec, freshness_threshold_sec, geom, properties "
                    "FROM sensors WHERE study_area_id = :study_area_id ORDER BY id ASC"
                ),
                {"study_area_id": study_area_id},
            )
            rows = res.fetchall()
            if rows:
                items: List[Dict[str, Any]] = []
                for r in rows:
                    geom = _safe_json_loads(r[7], {})
                    props = _safe_json_loads(r[8], {})
                    coords = geom.get("coordinates", []) if isinstance(geom, dict) else []
                    items.append({
                        "id": str(r[0]),
                        "name": str(r[1]),
                        "linkedSegmentId": str(r[2]),
                        "direction": str(r[3]),
                        "sensorType": str(r[4]),
                        "samplingIntervalSec": int(r[5]) if r[5] is not None else 60,
                        "freshnessThresholdSec": int(r[6]) if r[6] is not None else 180,
                        "coordinates": coords,
                        "metrics": props.get("metrics", []) if isinstance(props, dict) else [],
                        "studyAreaId": study_area_id,
                    })
                return items
        except Exception as exc:
            logger.debug("DB sensor query fallback for %s: %s", study_area_id, exc)

        data = _load_json_file(SENSOR_REGISTRY_PATH, SENSOR_REGISTRY_FALLBACK)
        if study_area_id != data.get("studyAreaId"):
            return []
        return data.get("sensors", [])

    data = _load_json_file(SENSOR_REGISTRY_PATH, SENSOR_REGISTRY_FALLBACK)
    return data.get("sensors", [])


@router.get("/energy", response_model=List[Dict[str, Any]])
async def get_energy_entities(
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db),
):
    if study_area_id:
        try:
            res = await session.execute(
                text(
                    "SELECT id, study_area_id, name, category, gross_floor_area_sqm, "
                    "occupancy_type, sanctioned_load_kva, contract_demand_kw, geom, properties "
                    "FROM building_zones WHERE study_area_id = :study_area_id ORDER BY id ASC"
                ),
                {"study_area_id": study_area_id},
            )
            rows = res.fetchall()
            if rows:
                entities: List[Dict[str, Any]] = []
                for r in rows:
                    geom = _safe_json_loads(r[8], None)
                    props = _safe_json_loads(r[9], {})
                    if not isinstance(props, dict):
                        props = {}
                    sanctioned_kva = float(r[6]) if r[6] is not None else 0.0
                    contract_kw = float(r[7]) if r[7] is not None else 0.0
                    substation_label = str(props.get("substation") or props.get("substationName") or "Registered Substation")
                    entities.append({
                        "id": str(r[0]),
                        "type": "Building",
                        "studyAreaId": str(r[1]),
                        "name": str(r[2]),
                        "category": str(r[3] or "COMMERCIAL_RETAIL"),
                        "location": geom if isinstance(geom, dict) else None,
                        "grossFloorAreaSqMeters": float(r[4]) if r[4] is not None else 0.0,
                        "occupancyType": str(r[5]) if r[5] is not None else "COMMERCIAL",
                        "electricalConnection": {
                            "substation": substation_label,
                            "sanctionedLoadKVA": sanctioned_kva,
                            "contractDemandKW": contract_kw,
                        },
                        "baselineMetrics": {
                            "averageDaytimeDemandKW": float(props.get("averageDaytimeDemandKW", 0.0)),
                            "peakEveningDemandKW": float(props.get("peakEveningDemandKW", 0.0)),
                            "nightBaseDemandKW": float(props.get("nightBaseDemandKW", 0.0)),
                            "powerFactor": float(props.get("powerFactor", 0.95)),
                        },
                        "provenanceNotice": "Registered building_zones registry record.",
                    })
                return entities
        except Exception as exc:
            logger.debug("DB building_zones query fallback for %s: %s", study_area_id, exc)

        data = _load_json_file(ENERGY_ASSETS_PATH, ENERGY_ASSETS_FALLBACK)
        if study_area_id != data.get("studyAreaId"):
            return []
        return data.get("entities", [])

    data = _load_json_file(ENERGY_ASSETS_PATH, ENERGY_ASSETS_FALLBACK)
    return data.get("entities", [])
