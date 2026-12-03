"""
osm_topology_service.py

Location-agnostic OpenStreetMap (Nominatim + Overpass API) geographic fetcher
and GeoJSON enrichment engine for municipal digital twin study areas.

Produces multi-layer GeoJSON FeatureCollections matching the Reference Pilot schema:
- study_area (bounding corridor perimeter polygon)
- roads (primary arterial road segments with OSM lane/speed/length properties)
- intersections (signalized junctions & multi-way crossings)
- secondary_streets (surrounding arterial cross-streets & neighborhood roads)
- buildings (2D/3D building footprints with height & category classification)
- transit_stops (bus stops & rail/metro transit access nodes)
"""

from collections import defaultdict
import logging
import math
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_ENDPOINTS: Tuple[str, ...] = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)
HTTP_HEADERS = {
    "User-Agent": "UrbanDigitalTwinPlatform/1.0 (municipal-decision-support)",
    "Accept": "application/json",
}

DEFAULT_LANES_BY_HIGHWAY: Dict[str, int] = {
    "motorway": 4,
    "trunk": 3,
    "primary": 3,
    "secondary": 2,
    "tertiary": 2,
    "unclassified": 1,
    "residential": 1,
}

DEFAULT_SPEED_BY_HIGHWAY: Dict[str, float] = {
    "motorway": 80.0,
    "trunk": 60.0,
    "primary": 50.0,
    "secondary": 45.0,
    "tertiary": 40.0,
    "unclassified": 30.0,
    "residential": 30.0,
}

PRIMARY_HIGHWAY_TYPES = {"trunk", "primary", "secondary", "trunk_link", "primary_link"}


def _haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Computes great-circle distance in meters between two WGS84 coordinates."""
    r_m = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    return r_m * (2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a))))


def _polyline_length_meters(coords: List[List[float]]) -> float:
    total = 0.0
    for idx in range(1, len(coords)):
        total += _haversine_meters(coords[idx - 1][1], coords[idx - 1][0], coords[idx][1], coords[idx][0])
    return total


def _clamp_bbox(
    south: float, west: float, north: float, east: float, min_span_deg: float = 0.008, max_span_deg: float = 0.024
) -> Tuple[float, float, float, float]:
    """Ensures bbox spans a balanced urban corridor window without overloading Overpass."""
    c_lat = (south + north) / 2.0
    c_lon = (west + east) / 2.0
    lat_span = min(max(abs(north - south), min_span_deg), max_span_deg)
    lon_span = min(max(abs(east - west), min_span_deg), max_span_deg)
    return (
        round(c_lat - lat_span / 2.0, 6),
        round(c_lon - lon_span / 2.0, 6),
        round(c_lat + lat_span / 2.0, 6),
        round(c_lon + lon_span / 2.0, 6),
    )


def _bbox_around_center(lat: float, lon: float, radius_km: float = 0.75) -> Tuple[float, float, float, float]:
    radius_km = max(0.25, min(float(radius_km), 1.8))
    lat_delta = radius_km / 111.32
    cos_lat = max(0.2, math.cos(math.radians(lat)))
    lon_delta = radius_km / (111.32 * cos_lat)
    return _clamp_bbox(lat - lat_delta, lon - lon_delta, lat + lat_delta, lon + lon_delta)


def _parse_int_tag(val: Any, default: int) -> int:
    if val is None:
        return default
    raw = str(val).strip().split(";")[0].split()[0]
    try:
        parsed = int(float(raw))
        return parsed if parsed > 0 else default
    except (TypeError, ValueError):
        return default


def _parse_float_tag(val: Any, default: float) -> float:
    if val is None:
        return default
    raw = str(val).strip().lower().replace("km/h", "").replace("kmh", "").replace("m", "").strip()
    if "mph" in raw:
        try:
            return round(float(raw.replace("mph", "").strip()) * 1.60934, 1)
        except (TypeError, ValueError):
            return default
    try:
        parsed = float(raw.split(";")[0].split()[0])
        return parsed if parsed > 0 else default
    except (TypeError, ValueError):
        return default


def _classify_building(tags: Dict[str, Any]) -> str:
    b_type = str(tags.get("building") or "").lower()
    amenity = str(tags.get("amenity") or "").lower()
    shop = str(tags.get("shop") or "").lower()
    office = str(tags.get("office") or "").lower()
    tourism = str(tags.get("tourism") or "").lower()

    if amenity in {"hospital", "clinic", "doctors", "pharmacy"} or b_type == "hospital":
        return "HEALTHCARE"
    if amenity in {"school", "college", "university", "library", "public_building"} or b_type in {"school", "university", "civic"}:
        return "CIVIC_EDUCATION"
    if tourism in {"hotel", "motel", "guest_house"} or b_type == "hotel":
        return "HOSPITALITY_HOTEL"
    if shop or b_type in {"retail", "commercial", "supermarket", "mall"} or amenity == "marketplace":
        return "COMMERCIAL_RETAIL"
    if office or b_type == "office":
        return "COMMERCIAL_OFFICE"
    if b_type in {"apartments", "residential", "house", "detached", "terrace", "dormitory"}:
        return "RESIDENTIAL_COMPLEX"
    return "MIXED_USE"


def _compute_bearing_direction(coords: List[List[float]]) -> str:
    if len(coords) < 2:
        return "BI"
    dlon = coords[-1][0] - coords[0][0]
    dlat = coords[-1][1] - coords[0][1]
    if abs(dlon) >= abs(dlat):
        return "EB" if dlon >= 0 else "WB"
    return "NB" if dlat >= 0 else "SB"


def _way_matches_primary(tags: Dict[str, Any], primary_highway: str) -> bool:
    hw = str(tags.get("highway") or "").lower()
    name = str(tags.get("name") or "").lower()
    ref = str(tags.get("ref") or "").lower()
    query = primary_highway.strip().lower()
    if query:
        tokens = [t for t in query.replace(",", " ").split() if len(t) >= 2]
        if query in name or query in ref:
            return True
        if len(tokens) >= 2 and all(tok in f"{name} {ref}" for tok in tokens[:2]):
            return True
    return hw in {"trunk", "primary"}


def build_geojson_from_overpass_elements(
    elements: List[Dict[str, Any]],
    bbox: Tuple[float, float, float, float],
    study_area_id: str,
    name: str,
    primary_highway: str = "",
    max_buildings: int = 240,
) -> Dict[str, Any]:
    """
    Converts raw Overpass JSON elements into a multi-layer GeoJSON FeatureCollection
    compatible with Reference Pilot map layers and Study Area verification.
    """
    south, west, north, east = bbox
    nodes_by_id: Dict[int, Tuple[float, float, Dict[str, Any]]] = {}
    ways: List[Dict[str, Any]] = []

    for el in elements:
        etype = el.get("type")
        if etype == "node" and "lat" in el and "lon" in el:
            nodes_by_id[int(el["id"])] = (float(el["lon"]), float(el["lat"]), dict(el.get("tags") or {}))
        elif etype == "way" and isinstance(el.get("nodes"), list):
            ways.append(el)

    features: List[Dict[str, Any]] = [
        {
            "type": "Feature",
            "id": study_area_id or "study-area-boundary",
            "properties": {
                "id": study_area_id or "study-area-boundary",
                "name": name or "Imported Corridor Study Area",
                "layer": "study_area",
                "entityType": "StudyArea",
                "crs": "EPSG:4326",
                "source": "osm",
            },
            "geometry": {
                "type": "Polygon",
                "coordinates": [[
                    [west, south],
                    [east, south],
                    [east, north],
                    [west, north],
                    [west, south],
                ]],
            },
        }
    ]

    primary_way_features: List[Dict[str, Any]] = []
    secondary_way_features: List[Dict[str, Any]] = []
    building_candidates: List[Tuple[float, Dict[str, Any]]] = []
    node_street_names: Dict[int, List[str]] = defaultdict(list)
    signal_node_ids: set[int] = set()

    for nid, (_lon, _lat, tags) in nodes_by_id.items():
        if str(tags.get("highway") or "").lower() == "traffic_signals":
            signal_node_ids.add(nid)
        elif str(tags.get("highway") or "").lower() == "bus_stop" or str(tags.get("railway") or "").lower() in {
            "station",
            "halt",
            "tram_stop",
        }:
            stop_name = str(tags.get("name") or f"OSM Transit Stop {nid}")
            features.append({
                "type": "Feature",
                "id": f"STOP-OSM-{nid}",
                "properties": {
                    "id": f"STOP-OSM-{nid}",
                    "name": stop_name,
                    "layer": "transit_stops",
                    "entityType": "TransitStop",
                    "source": "osm",
                },
                "geometry": {"type": "Point", "coordinates": [_lon, _lat]},
            })

    # First pass over highway ways to collect intersection street names & classify road hierarchy
    candidate_road_ways: List[Dict[str, Any]] = []
    for way in ways:
        tags = dict(way.get("tags") or {})
        node_ids = [int(n) for n in way.get("nodes") or [] if int(n) in nodes_by_id]
        if len(node_ids) < 2:
            continue

        if "highway" in tags:
            candidate_road_ways.append(way)
            street_label = str(tags.get("name") or tags.get("ref") or "").strip()
            for nid in node_ids:
                if street_label and street_label not in node_street_names[nid]:
                    node_street_names[nid].append(street_label)
        elif "building" in tags and len(node_ids) >= 3:
            ring = [[nodes_by_id[nid][0], nodes_by_id[nid][1]] for nid in node_ids]
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            if len(ring) >= 4:
                lons = [pt[0] for pt in ring]
                lats = [pt[1] for pt in ring]
                area_proxy = (max(lons) - min(lons)) * (max(lats) - min(lats))
                levels = _parse_int_tag(tags.get("building:levels"), 3)
                height_m = round(_parse_float_tag(tags.get("height"), levels * 3.5), 1)
                bld_id = f"BLD-OSM-{way['id']}"
                bld_feat = {
                    "type": "Feature",
                    "id": bld_id,
                    "properties": {
                        "id": bld_id,
                        "layer": "buildings",
                        "entityType": "BuildingZone",
                        "name": str(tags.get("name") or tags.get("addr:housename") or f"Building {way['id']}"),
                        "category": _classify_building(tags),
                        "heightMeters": height_m,
                        "buildingLevels": levels,
                        "source": "osm",
                    },
                    "geometry": {"type": "Polygon", "coordinates": [ring]},
                }
                building_candidates.append((area_proxy, bld_feat))

    # Build primary vs secondary road features
    matched_primary = [w for w in candidate_road_ways if _way_matches_primary(dict(w.get("tags") or {}), primary_highway)]
    if not matched_primary:
        matched_primary = [
            w for w in candidate_road_ways
            if str((w.get("tags") or {}).get("highway") or "").lower() in PRIMARY_HIGHWAY_TYPES
        ]
    if not matched_primary:
        matched_primary = candidate_road_ways[:12]

    matched_ids = {int(w["id"]) for w in matched_primary}

    for way in candidate_road_ways:
        wid = int(way["id"])
        tags = dict(way.get("tags") or {})
        hw = str(tags.get("highway") or "road").lower()
        node_ids = [int(n) for n in way.get("nodes") or [] if int(n) in nodes_by_id]
        coords = [[nodes_by_id[nid][0], nodes_by_id[nid][1]] for nid in node_ids]
        if len(coords) < 2:
            continue

        length_m = round(_polyline_length_meters(coords), 1)
        if length_m < 8.0:
            continue

        seg_id = f"SEG-OSM-{wid}"
        seg_name = str(tags.get("name") or tags.get("ref") or f"{hw.title()} Link {wid}")
        lanes = _parse_int_tag(tags.get("lanes"), DEFAULT_LANES_BY_HIGHWAY.get(hw, 2))
        speed_kmh = _parse_float_tag(tags.get("maxspeed"), DEFAULT_SPEED_BY_HIGHWAY.get(hw, 40.0))
        direction = _compute_bearing_direction(coords)

        if wid in matched_ids:
            primary_way_features.append({
                "type": "Feature",
                "id": seg_id,
                "properties": {
                    "id": seg_id,
                    "layer": "roads",
                    "entityType": "RoadSegment",
                    "name": seg_name,
                    "direction": direction,
                    "laneCount": lanes,
                    "lanes": lanes,
                    "lengthMeters": length_m,
                    "speedLimitKmh": speed_kmh,
                    "osmHighway": hw,
                    "oneway": str(tags.get("oneway") or "no"),
                    "source": "osm",
                },
                "geometry": {"type": "LineString", "coordinates": coords},
            })
        else:
            secondary_way_features.append({
                "type": "Feature",
                "id": f"SEC-OSM-{wid}",
                "properties": {
                    "id": f"SEC-OSM-{wid}",
                    "layer": "secondary_streets",
                    "name": seg_name,
                    "osmHighway": hw,
                    "lanes": lanes,
                    "source": "osm",
                },
                "geometry": {"type": "LineString", "coordinates": coords},
            })

    # Identify real intersections: OSM traffic_signals + shared primary road vertices
    primary_vertex_counts: Dict[int, int] = defaultdict(int)
    for way in matched_primary:
        for nid in way.get("nodes") or []:
            nid_int = int(nid)
            if nid_int in nodes_by_id:
                primary_vertex_counts[nid_int] += 1

    intersection_node_ids: List[int] = sorted(signal_node_ids)
    for nid, count in primary_vertex_counts.items():
        if count >= 2 or len(node_street_names.get(nid, [])) >= 2:
            if nid not in signal_node_ids:
                intersection_node_ids.append(nid)

    # Spatial deduplication (~35m spacing) so clustered signal heads at one junction become a clean intersection pin
    selected_intersections: List[Tuple[float, float]] = []
    intersection_features: List[Dict[str, Any]] = []
    for nid in intersection_node_ids:
        if nid not in nodes_by_id:
            continue
        lon, lat, tags = nodes_by_id[nid]
        if any(_haversine_meters(lat, lon, p_lat, p_lon) < 35.0 for p_lon, p_lat in selected_intersections):
            continue
        selected_intersections.append((lon, lat))
        streets = node_street_names.get(nid, [])
        raw_name = str(tags.get("name") or "").strip()
        if raw_name:
            ix_name = raw_name
        elif len(streets) >= 2:
            ix_name = f"{streets[0]} / {streets[1]}"
        elif len(streets) == 1:
            ix_name = f"{streets[0]} Junction"
        else:
            ix_name = f"Signal Junction {len(intersection_features) + 1}"

        is_signal = nid in signal_node_ids
        ix_id = f"INT-OSM-{nid}"
        intersection_features.append({
            "type": "Feature",
            "id": ix_id,
            "properties": {
                "id": ix_id,
                "layer": "intersections",
                "entityType": "Intersection",
                "name": ix_name,
                "controlType": "SIGNALIZED" if is_signal else "PRIORITY_JUNCTION",
                "cycleTimeSec": 90 if is_signal else 0,
                "phasesCount": 4 if is_signal else 2,
                "source": "osm",
            },
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
        })
        if len(intersection_features) >= 35:
            break

    # Keep top building footprints sorted by footprint area so browser rendering stays fast
    building_candidates.sort(key=lambda item: item[0], reverse=True)
    kept_buildings = [item[1] for item in building_candidates[:max_buildings]]

    features.extend(primary_way_features)
    features.extend(secondary_way_features[:350])
    features.extend(intersection_features)
    features.extend(kept_buildings)

    return {
        "type": "FeatureCollection",
        "name": study_area_id or "osm_study_area",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
        "features": features,
    }


async def geocode_corridor_bbox(
    city: str,
    country: str,
    primary_highway: str = "",
    state: Optional[str] = None,
    radius_km: float = 0.75,
) -> Dict[str, Any]:
    """Resolves a municipal corridor or city street into real WGS84 coordinates using Nominatim."""
    queries: List[str] = []
    parts_primary = [p.strip() for p in (primary_highway, city, state or "", country) if p and p.strip()]
    if primary_highway.strip():
        queries.append(", ".join(parts_primary))
    parts_city = [p.strip() for p in (city, state or "", country) if p and p.strip()]
    if parts_city:
        queries.append(", ".join(parts_city))

    if not queries:
        raise ValueError("City and country (or latitude/longitude) are required to geocode a corridor.")

    async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS) as client:
        best_hit: Optional[Dict[str, Any]] = None
        for q in queries:
            resp = await client.get(
                NOMINATIM_SEARCH_URL,
                params={"q": q, "format": "jsonv2", "limit": 5, "addressdetails": 1},
            )
            resp.raise_for_status()
            hits = resp.json()
            if isinstance(hits, list) and hits:
                # Prefer street/highway hits over broad admin regions when primary_highway was given
                if primary_highway.strip():
                    street_hit = next(
                        (h for h in hits if h.get("class") == "highway" or h.get("type") in {"primary", "secondary", "trunk", "road", "residential"}),
                        hits[0],
                    )
                    best_hit = street_hit
                else:
                    best_hit = hits[0]
                break

    if not best_hit:
        raise ValueError(f"Nominatim could not locate '{queries[0]}'. Verify spelling or supply center coordinates.")

    lat = float(best_hit["lat"])
    lon = float(best_hit["lon"])
    raw_bb = best_hit.get("boundingbox")
    if isinstance(raw_bb, list) and len(raw_bb) == 4 and primary_highway.strip():
        south, north, west, east = float(raw_bb[0]), float(raw_bb[1]), float(raw_bb[2]), float(raw_bb[3])
        if abs(north - south) > 0.003 or abs(east - west) > 0.003:
            bbox = _clamp_bbox(south, west, north, east)
        else:
            bbox = _bbox_around_center(lat, lon, radius_km)
    else:
        bbox = _bbox_around_center(lat, lon, radius_km)

    return {
        "centerLatitude": round((bbox[0] + bbox[2]) / 2.0, 6),
        "centerLongitude": round((bbox[1] + bbox[3]) / 2.0, 6),
        "boundingBox": bbox,
        "displayName": str(best_hit.get("display_name") or queries[0]),
    }


async def query_overpass_bbox(bbox: Tuple[float, float, float, float]) -> List[Dict[str, Any]]:
    """Queries live Overpass API mirrors for roads, signal junctions, transit stops, and buildings."""
    south, west, north, east = bbox
    overpass_ql = (
        f"[out:json][timeout:25];("
        f'way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential)$"]({south},{west},{north},{east});'
        f'node["highway"="traffic_signals"]({south},{west},{north},{east});'
        f'node["highway"="bus_stop"]({south},{west},{north},{east});'
        f'node["railway"~"^(station|halt|tram_stop)$"]({south},{west},{north},{east});'
        f'way["building"]({south},{west},{north},{east});'
        f");out body;>;out skel qt;"
    )

    last_exc: Optional[Exception] = None
    async with httpx.AsyncClient(timeout=28.0, headers=HTTP_HEADERS) as client:
        for endpoint in OVERPASS_ENDPOINTS:
            try:
                resp = await client.post(endpoint, data={"data": overpass_ql})
                resp.raise_for_status()
                payload = resp.json()
                elements = payload.get("elements")
                if isinstance(elements, list):
                    return elements
            except Exception as exc:  # pragma: no cover - fallback mirror attempt
                logger.warning("Overpass mirror %s failed: %s", endpoint, exc)
                last_exc = exc

    raise RuntimeError(f"All OpenStreetMap Overpass mirrors failed: {last_exc}")


async def fetch_osm_study_area(
    *,
    study_area_id: str = "corridor-osm",
    name: str = "Corridor Study Area",
    city: str = "",
    state: Optional[str] = None,
    country: str = "",
    primary_highway: str = "",
    latitude: Optional[float] = None,
    longitude: Optional[float] = None,
    radius_km: float = 0.75,
) -> Dict[str, Any]:
    """Fetches a real multi-layer OSM GeoJSON corridor for any city or coordinate window."""
    if latitude is not None and longitude is not None:
        bbox = _bbox_around_center(float(latitude), float(longitude), radius_km)
        display_name = name or f"{latitude:.4f}, {longitude:.4f}"
    else:
        geo = await geocode_corridor_bbox(
            city=city,
            country=country,
            primary_highway=primary_highway,
            state=state,
            radius_km=radius_km,
        )
        bbox = geo["boundingBox"]
        display_name = geo["displayName"]

    elements = await query_overpass_bbox(bbox)
    geojson = build_geojson_from_overpass_elements(
        elements=elements,
        bbox=bbox,
        study_area_id=study_area_id,
        name=name,
        primary_highway=primary_highway,
    )
    return {
        "networkGeojson": geojson,
        "centerLatitude": round((bbox[0] + bbox[2]) / 2.0, 6),
        "centerLongitude": round((bbox[1] + bbox[3]) / 2.0, 6),
        "boundingBox": bbox,
        "resolvedLocation": display_name,
    }


def _extract_bbox_from_geojson(geojson: Dict[str, Any], padding_deg: float = 0.0035) -> Tuple[float, float, float, float]:
    lons: List[float] = []
    lats: List[float] = []

    def _walk(coords: Any) -> None:
        if not isinstance(coords, list):
            return
        if len(coords) >= 2 and isinstance(coords[0], (int, float)) and isinstance(coords[1], (int, float)):
            lons.append(float(coords[0]))
            lats.append(float(coords[1]))
            return
        for item in coords:
            _walk(item)

    for feat in geojson.get("features") or []:
        if isinstance(feat, dict) and isinstance(feat.get("geometry"), dict):
            _walk(feat["geometry"].get("coordinates"))

    if not lons or not lats:
        raise ValueError("Cannot compute bounding box: GeoJSON contains no valid coordinates.")

    return _clamp_bbox(
        min(lats) - padding_deg,
        min(lons) - padding_deg,
        max(lats) + padding_deg,
        max(lons) + padding_deg,
    )


async def enrich_existing_geojson_with_osm(
    network_geojson: Dict[str, Any],
    *,
    study_area_id: str,
    name: str,
    primary_highway: str = "",
) -> Dict[str, Any]:
    """
    Takes any user-imported GeoJSON corridor (even a simple 2-node + 1-line link),
    fetches surrounding real OSM roads, side-streets, signals, transit stops, and
    2D/3D building footprints around those exact coordinates, and merges them cleanly.
    """
    bbox = _extract_bbox_from_geojson(network_geojson)
    elements = await query_overpass_bbox(bbox)
    osm_geojson = build_geojson_from_overpass_elements(
        elements=elements,
        bbox=bbox,
        study_area_id=study_area_id,
        name=name,
        primary_highway=primary_highway,
    )

    user_features = [
        f for f in (network_geojson.get("features") or [])
        if isinstance(f, dict) and (f.get("properties") or {}).get("source") != "osm"
    ]
    user_has_roads = any(
        (f.get("geometry") or {}).get("type") in {"LineString", "MultiLineString"}
        and (f.get("properties") or {}).get("layer") != "secondary_streets"
        for f in user_features
    )
    user_has_intersections = any(
        (f.get("geometry") or {}).get("type") == "Point"
        and (f.get("properties") or {}).get("layer") != "transit_stops"
        for f in user_features
    )

    # Preserve user boundary/custom nodes+links when minimal, while adding full OSM context
    merged: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    for f in user_features:
        fid = str(f.get("id") or (f.get("properties") or {}).get("id") or "")
        if fid:
            seen_ids.add(fid)
        props = dict(f.get("properties") or {})
        gtype = str((f.get("geometry") or {}).get("type") or "")
        if not props.get("layer"):
            if gtype == "Point":
                props["layer"] = "intersections"
                props.setdefault("entityType", "Intersection")
            elif gtype in {"LineString", "MultiLineString"}:
                props["layer"] = "roads"
                props.setdefault("entityType", "RoadSegment")
        merged.append({**f, "properties": props})

    for f in osm_geojson.get("features") or []:
        props = f.get("properties") or {}
        layer = props.get("layer")
        fid = str(f.get("id") or props.get("id") or "")
        # Skip OSM boundary if user already provided one
        if layer == "study_area" and any((uf.get("properties") or {}).get("layer") == "study_area" for uf in merged):
            continue
        if fid and fid in seen_ids:
            continue
        if fid:
            seen_ids.add(fid)
        merged.append(f)

    return {
        "type": "FeatureCollection",
        "name": study_area_id,
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
        "features": merged,
    }
