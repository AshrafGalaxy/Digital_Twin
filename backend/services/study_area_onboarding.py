"""
study_area_onboarding.py

Location-agnostic Study Area Onboarding and Network Topology Importer (TASK-11).
Implements the 5-layer verification pipeline, statutory pedestrian walk-time envelope
checks, GeoJSON graph parsing, and persistent topology storage without mutating
operational telemetry state.
"""

from datetime import datetime, timezone
import json
import logging
import math
from typing import Any, Dict, List, Optional, Tuple
import uuid

from sqlalchemy import text

from backend.core.database import AsyncSessionLocal

logger = logging.getLogger(__name__)

ONBOARDING_LAYERS: Tuple[str, ...] = (
    "imported_base_map",
    "verified_network",
    "connected_devices",
    "safety_policy",
    "calibration",
)


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Computes great-circle distance in kilometers between two WGS84 coordinates."""
    r_km = 6371.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    return r_km * (2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a))))


def validate_pedestrian_walk_envelope(crosswalk_width_m: float, min_walk_time_sec: float) -> None:
    """Enforces statutory minimum pedestrian walk time: t_walk >= crosswalk_width / 1.2 m/s."""
    if crosswalk_width_m <= 0.0:
        raise ValueError("crosswalk_width_m must be positive.")
    required_sec = crosswalk_width_m / 1.2
    if min_walk_time_sec < required_sec:
        raise ValueError(
            f"Minimum pedestrian walk time ({min_walk_time_sec:.2f}s) violates statutory "
            f"crossing threshold ({required_sec:.2f}s for {crosswalk_width_m:.2f}m crosswalk at 1.2 m/s)."
        )


def parse_network_geojson(network_geojson: Dict[str, Any]) -> Dict[str, Any]:
    """
    Validates an imported GeoJSON FeatureCollection and extracts node/edge counts,
    bounding box, centroid, and approximate corridor length in kilometers.
    """
    if not isinstance(network_geojson, dict) or network_geojson.get("type") != "FeatureCollection":
        raise ValueError("networkGeojson must be a valid GeoJSON FeatureCollection.")

    features = network_geojson.get("features")
    if not isinstance(features, list) or len(features) == 0:
        raise ValueError("networkGeojson must contain at least one GeoJSON feature.")

    intersections_count = 0
    road_segments_count = 0
    buildings_count = 0
    secondary_streets_count = 0
    transit_stops_count = 0
    all_lons: List[float] = []
    all_lats: List[float] = []
    total_length_km = 0.0

    for feat in features:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry")
        props = dict(feat.get("properties") or {})
        layer = str(props.get("layer") or "").strip().lower()
        entity_type = str(props.get("entityType") or "").strip()
        if not isinstance(geom, dict):
            continue
        gtype = str(geom.get("type") or "")
        coords = geom.get("coordinates")

        if gtype == "Point" and isinstance(coords, list) and len(coords) >= 2:
            lon = float(coords[0])
            lat = float(coords[1])
            all_lons.append(lon)
            all_lats.append(lat)
            if layer == "transit_stops" or entity_type == "TransitStop":
                transit_stops_count += 1
            elif layer in ("intersections", "") or entity_type == "Intersection":
                intersections_count += 1
        elif gtype == "LineString" and isinstance(coords, list) and len(coords) >= 2:
            is_secondary = layer == "secondary_streets"
            if is_secondary:
                secondary_streets_count += 1
            elif layer in ("roads", "") or entity_type == "RoadSegment":
                road_segments_count += 1
            prev_lat: Optional[float] = None
            prev_lon: Optional[float] = None
            for pt in coords:
                if isinstance(pt, list) and len(pt) >= 2:
                    lon = float(pt[0])
                    lat = float(pt[1])
                    all_lons.append(lon)
                    all_lats.append(lat)
                    if not is_secondary and prev_lat is not None and prev_lon is not None:
                        total_length_km += _haversine_km(prev_lat, prev_lon, lat, lon)
                    prev_lat = lat
                    prev_lon = lon
        elif gtype == "MultiLineString" and isinstance(coords, list):
            is_secondary = layer == "secondary_streets"
            for line in coords:
                if isinstance(line, list) and len(line) >= 2:
                    if is_secondary:
                        secondary_streets_count += 1
                    else:
                        road_segments_count += 1
                    prev_lat_m: Optional[float] = None
                    prev_lon_m: Optional[float] = None
                    for pt in line:
                        if isinstance(pt, list) and len(pt) >= 2:
                            lon = float(pt[0])
                            lat = float(pt[1])
                            all_lons.append(lon)
                            all_lats.append(lat)
                            if not is_secondary and prev_lat_m is not None and prev_lon_m is not None:
                                total_length_km += _haversine_km(prev_lat_m, prev_lon_m, lat, lon)
                            prev_lat_m = lat
                            prev_lon_m = lon
        elif gtype == "Polygon" and isinstance(coords, list):
            if layer == "buildings" or entity_type == "BuildingZone":
                buildings_count += 1
            for ring in coords:
                if isinstance(ring, list):
                    for pt in ring:
                        if isinstance(pt, list) and len(pt) >= 2:
                            all_lons.append(float(pt[0]))
                            all_lats.append(float(pt[1]))
        elif gtype == "MultiPolygon" and isinstance(coords, list):
            if layer == "buildings" or entity_type == "BuildingZone":
                buildings_count += 1
            for poly in coords:
                if isinstance(poly, list):
                    for ring in poly:
                        if isinstance(ring, list):
                            for pt in ring:
                                if isinstance(pt, list) and len(pt) >= 2:
                                    all_lons.append(float(pt[0]))
                                    all_lats.append(float(pt[1]))

    if not all_lons or not all_lats:
        raise ValueError("networkGeojson contains no valid WGS84 coordinates.")

    min_lon, max_lon = min(all_lons), max(all_lons)
    min_lat, max_lat = min(all_lats), max(all_lats)
    center_lat = (min_lat + max_lat) / 2.0
    center_lon = (min_lon + max_lon) / 2.0

    bbox_polygon = {
        "type": "Polygon",
        "coordinates": [[
            [min_lon, min_lat],
            [max_lon, min_lat],
            [max_lon, max_lat],
            [min_lon, max_lat],
            [min_lon, min_lat],
        ]],
    }

    return {
        "intersectionsCount": intersections_count,
        "roadSegmentsCount": road_segments_count,
        "buildingsCount": buildings_count,
        "secondaryStreetsCount": secondary_streets_count,
        "transitStopsCount": transit_stops_count,
        "centerLatitude": round(center_lat, 6),
        "centerLongitude": round(center_lon, 6),
        "corridorLengthKm": round(total_length_km, 3),
        "boundingBoxGeojson": bbox_polygon,
    }


class StudyAreaOnboardingService:
    """Manages generic study area registration, topology import, and 5-layer verification."""

    async def list_study_areas(self) -> List[Dict[str, Any]]:
        async with AsyncSessionLocal() as session:
            areas_res = await session.execute(
                text(
                    "SELECT id, name, city, state, country, primary_highway, corridor_length_km, "
                    "boundary_version, crs, geom, created_at FROM study_areas ORDER BY created_at DESC"
                )
            )
            area_rows = areas_res.fetchall()

            topo_res = await session.execute(
                text(
                    "SELECT id, study_area_id, version, intersections_count, road_segments_count, "
                    "is_verified, verification_layers_json, center_latitude, center_longitude, "
                    "timezone, status, created_at, "
                    "CASE WHEN network_geojson LIKE '%\"buildings\"%' OR network_geojson LIKE '%\"secondary_streets\"%' THEN 1 ELSE 0 END AS has_rich_gis "
                    "FROM study_area_topologies ORDER BY created_at DESC"
                )
            )
            topo_by_area: Dict[str, Any] = {}
            for trow in topo_res.fetchall():
                sa_id = str(trow[1])
                if sa_id not in topo_by_area:
                    topo_by_area[sa_id] = trow

        results: List[Dict[str, Any]] = []
        for row in area_rows:
            sa_id = str(row[0])
            trow = topo_by_area.get(sa_id)
            is_verified = bool(trow[5]) if trow is not None else True
            layers = json.loads(str(trow[6])) if (trow is not None and trow[6]) else {
                layer: True for layer in ONBOARDING_LAYERS
            }
            results.append({
                "id": sa_id,
                "name": str(row[1]),
                "city": str(row[2]),
                "state": str(row[3]),
                "country": str(row[4]),
                "primaryHighway": str(row[5]) if row[5] is not None else None,
                "corridorLengthKm": float(row[6]) if row[6] is not None else 0.0,
                "activeTopologyVersion": str(trow[2]) if trow is not None else str(row[7]),
                "crs": str(row[8]),
                "intersectionsCount": int(trow[3]) if trow is not None else 0,
                "roadSegmentsCount": int(trow[4]) if trow is not None else 0,
                "isVerified": is_verified,
                "canPromoteToAdvisory": is_verified,
                "verificationLayers": layers,
                "centerLatitude": float(trow[7]) if trow is not None else None,
                "centerLongitude": float(trow[8]) if trow is not None else None,
                "timezone": str(trow[9]) if trow is not None else "UTC",
                "status": str(trow[10]) if trow is not None else "ACTIVE",
                "hasRichGis": bool(trow[12]) if trow is not None else True,
                "createdAt": str(row[10]) if row[10] is not None else datetime.now(timezone.utc).isoformat(),
            })
        return results

    async def get_study_area(self, study_area_id: str) -> Optional[Dict[str, Any]]:
        items = await self.list_study_areas()
        for item in items:
            if item["id"] == study_area_id:
                return item
        return None

    async def onboard_study_area(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        study_area_id = str(payload["id"]).strip()
        if not study_area_id:
            raise ValueError("Study area id must not be empty.")

        crosswalk_width = float(payload.get("crosswalkWidthM", 7.0))
        min_walk_time = float(payload.get("minWalkTimeSec", 7.0))
        validate_pedestrian_walk_envelope(crosswalk_width, min_walk_time)

        parsed = parse_network_geojson(payload["networkGeojson"])
        version = str(payload.get("version") or "1.0.0")
        tz = str(payload.get("timezone") or "UTC")
        now_iso = datetime.now(timezone.utc).isoformat()
        topo_id = f"topo-{study_area_id}-{uuid.uuid4().hex[:8]}"

        verification_layers = {
            "imported_base_map": True,
            "verified_network": False,
            "connected_devices": False,
            "safety_policy": True,
            "calibration": False,
        }
        calibration_params = dict(payload.get("calibrationParams") or {})
        calibration_params.setdefault("crosswalkWidthM", crosswalk_width)
        calibration_params.setdefault("minWalkTimeSec", min_walk_time)

        bbox_json = json.dumps(parsed["boundingBoxGeojson"])
        network_json = json.dumps(payload["networkGeojson"])
        layers_json = json.dumps(verification_layers)
        calib_json = json.dumps(calibration_params)

        async with AsyncSessionLocal() as session:
            existing = await session.execute(
                text("SELECT id FROM study_areas WHERE id = :id"),
                {"id": study_area_id},
            )
            if existing.fetchone() is not None:
                raise ValueError(f"Study area '{study_area_id}' already exists.")

            await session.execute(
                text(
                    """
                    INSERT INTO study_areas (
                        id, name, city, state, country, primary_highway,
                        corridor_length_km, boundary_version, crs, geom, created_at
                    ) VALUES (
                        :id, :name, :city, :state, :country, :primary_highway,
                        :corridor_length_km, :boundary_version, :crs, :geom, :created_at
                    )
                    """
                ),
                {
                    "id": study_area_id,
                    "name": str(payload["name"]),
                    "city": str(payload["city"]),
                    "state": str(payload.get("state") or "N/A"),
                    "country": str(payload["country"]),
                    "primary_highway": str(payload.get("primaryHighway") or ""),
                    "corridor_length_km": float(parsed["corridorLengthKm"]),
                    "boundary_version": version,
                    "crs": "EPSG:4326",
                    "geom": bbox_json,
                    "created_at": now_iso,
                },
            )

            await session.execute(
                text(
                    """
                    INSERT INTO study_area_topologies (
                        id, study_area_id, version, network_geojson, sumo_net_file,
                        intersections_count, road_segments_count, is_verified,
                        verification_layers_json, calibration_params_json,
                        center_latitude, center_longitude, timezone, status, created_at
                    ) VALUES (
                        :id, :study_area_id, :version, :network_geojson, :sumo_net_file,
                        :intersections_count, :road_segments_count, :is_verified,
                        :verification_layers_json, :calibration_params_json,
                        :center_latitude, :center_longitude, :timezone, :status, :created_at
                    )
                    """
                ),
                {
                    "id": topo_id,
                    "study_area_id": study_area_id,
                    "version": version,
                    "network_geojson": network_json,
                    "sumo_net_file": payload.get("sumoNetFile"),
                    "intersections_count": int(parsed["intersectionsCount"]),
                    "road_segments_count": int(parsed["roadSegmentsCount"]),
                    "is_verified": False,
                    "verification_layers_json": layers_json,
                    "calibration_params_json": calib_json,
                    "center_latitude": float(parsed["centerLatitude"]),
                    "center_longitude": float(parsed["centerLongitude"]),
                    "timezone": tz,
                    "status": "UNVERIFIED_IMPORT",
                    "created_at": now_iso,
                },
            )
            await session.commit()

        created = await self.get_study_area(study_area_id)
        if created is None:
            raise RuntimeError("Failed to read back newly onboarded study area.")
        return created

    async def verify_study_area_layers(
        self, study_area_id: str, layer_updates: Dict[str, bool]
    ) -> Optional[Dict[str, Any]]:
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                text(
                    "SELECT id, verification_layers_json FROM study_area_topologies "
                    "WHERE study_area_id = :sa_id ORDER BY created_at DESC LIMIT 1"
                ),
                {"sa_id": study_area_id},
            )
            row = res.fetchone()
            if row is None:
                return None

            topo_id = str(row[0])
            current_layers = json.loads(str(row[1])) if row[1] else {
                layer: False for layer in ONBOARDING_LAYERS
            }
            for k, v in layer_updates.items():
                if k in ONBOARDING_LAYERS:
                    current_layers[k] = bool(v)

            all_verified = all(bool(current_layers.get(layer, False)) for layer in ONBOARDING_LAYERS)
            new_status = "ACTIVE" if all_verified else "UNVERIFIED_IMPORT"

            await session.execute(
                text(
                    "UPDATE study_area_topologies SET is_verified = :verified, "
                    "verification_layers_json = :layers, status = :status WHERE id = :id"
                ),
                {
                    "verified": all_verified,
                    "layers": json.dumps(current_layers),
                    "status": new_status,
                    "id": topo_id,
                },
            )
            await session.commit()

        return await self.get_study_area(study_area_id)

    async def get_topology(self, study_area_id: str) -> Optional[Dict[str, Any]]:
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                text(
                    "SELECT id, study_area_id, version, network_geojson, sumo_net_file, "
                    "intersections_count, road_segments_count, is_verified, "
                    "verification_layers_json, calibration_params_json, "
                    "center_latitude, center_longitude, timezone, status, created_at "
                    "FROM study_area_topologies WHERE study_area_id = :sa_id "
                    "ORDER BY created_at DESC LIMIT 1"
                ),
                {"sa_id": study_area_id},
            )
            row = res.fetchone()
            if row is None:
                return None

        is_verified = bool(row[7])
        return {
            "topologyId": str(row[0]),
            "studyAreaId": str(row[1]),
            "version": str(row[2]),
            "networkGeojson": json.loads(str(row[3])),
            "sumoNetFile": str(row[4]) if row[4] is not None else None,
            "intersectionsCount": int(row[5]),
            "roadSegmentsCount": int(row[6]),
            "isVerified": is_verified,
            "canPromoteToAdvisory": is_verified,
            "verificationLayers": json.loads(str(row[8])) if row[8] else {},
            "calibrationParams": json.loads(str(row[9])) if row[9] else {},
            "centerLatitude": float(row[10]),
            "centerLongitude": float(row[11]),
            "timezone": str(row[12]),
            "status": str(row[13]),
            "createdAt": str(row[14]),
        }

    async def update_topology_geojson(
        self, study_area_id: str, enriched_geojson: Dict[str, Any]
    ) -> Optional[Dict[str, Any]]:
        """Updates an existing study area's stored topology GeoJSON and recomputed counts."""
        parsed = parse_network_geojson(enriched_geojson)
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                text(
                    "SELECT id FROM study_area_topologies WHERE study_area_id = :sa_id "
                    "ORDER BY created_at DESC LIMIT 1"
                ),
                {"sa_id": study_area_id},
            )
            row = res.fetchone()
            if row is None:
                return None

            topo_id = str(row[0])
            await session.execute(
                text(
                    "UPDATE study_area_topologies SET network_geojson = :geojson, "
                    "intersections_count = :ic, road_segments_count = :rc, "
                    "center_latitude = :lat, center_longitude = :lon WHERE id = :id"
                ),
                {
                    "geojson": json.dumps(enriched_geojson),
                    "ic": int(parsed["intersectionsCount"]),
                    "rc": int(parsed["roadSegmentsCount"]),
                    "lat": float(parsed["centerLatitude"]),
                    "lon": float(parsed["centerLongitude"]),
                    "id": topo_id,
                },
            )
            await session.execute(
                text(
                    "UPDATE study_areas SET corridor_length_km = :len_km, geom = :geom WHERE id = :sa_id"
                ),
                {
                    "len_km": float(parsed["corridorLengthKm"]),
                    "geom": json.dumps(parsed["boundingBoxGeojson"]),
                    "sa_id": study_area_id,
                },
            )
            await session.commit()

        return await self.get_topology(study_area_id)


study_area_onboarding_service = StudyAreaOnboardingService()
