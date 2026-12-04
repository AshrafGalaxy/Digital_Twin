"""
arterial_coordinator.py

Arterial Two-Way Green Wave Progression and Offset Optimizer Engine (TASK-03).
Calculates nominal progression offset, downstream queue clearance wave adjustment,
and bidirectional coordination efficiency subject to queue storage safety invariants.
"""

from datetime import datetime, timezone
import json
import logging
import math
import re
import sqlite3
from typing import Any, Dict, List, Optional, Tuple, Union

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import create_engine, text

from backend.core.config import settings
from backend.core.database import persistence_manager
from backend.services.spatial_registry_service import spatial_service, SpatialRegistryService

logger = logging.getLogger("digital_twin.arterial_coordinator")


class ProgressionRequest(BaseModel):
    """
    Input request schema for arterial green wave progression offset calculation.
    Supports both snake_case and camelCase field aliases.
    """
    model_config = ConfigDict(populate_by_name=True)

    corridor_id: str = Field(default="CORRIDOR-NAGAR-ROAD", alias="corridorId", description="Corridor identifier")
    upstream_intersection_id: str = Field(..., alias="upstreamIntersectionId", description="Upstream intersection ID")
    downstream_intersection_id: str = Field(..., alias="downstreamIntersectionId", description="Downstream intersection ID")
    common_cycle_sec: int = Field(default=90, alias="commonCycleSec", ge=30, le=240, description="Common coordinated cycle length in seconds")
    downstream_queue_m: float = Field(default=0.0, alias="downstreamQueueMeters", ge=0.0, description="Downstream residual queue length in meters")
    progression_speed_kmh: float = Field(default=40.0, alias="progressionSpeedKmh", gt=0.0, le=120.0, description="Target design progression speed in km/h")
    distance_meters: Optional[float] = Field(default=None, alias="distanceMeters", gt=0.0, description="Optional explicit link distance override in meters")
    reverse_queue_m: float = Field(default=0.0, alias="reverseQueueMeters", ge=0.0, description="Reverse direction residual queue in meters")
    forward_weight: float = Field(default=0.5, alias="forwardWeight", ge=0.0, le=1.0, description="Weight for forward direction progression")
    reverse_weight: float = Field(default=0.5, alias="reverseWeight", ge=0.0, le=1.0, description="Weight for reverse direction progression")
    dissipation_speed_mps: float = Field(default=5.0, alias="dissipationSpeedMps", gt=0.0, description="Backward queue clearance wave dissipation speed in m/s")

    def to_dict(self) -> Dict[str, Any]:
        return self.model_dump(by_alias=True)


class ProgressionOffsetResult(BaseModel):
    """
    Standardized result for arterial green wave progression offset calculations.
    Maintains explicit separation between nominal, adjusted, and bidirectional metrics.
    """
    model_config = ConfigDict(populate_by_name=True)

    corridorId: str = Field(..., description="Corridor identifier")
    upstreamIntersectionId: str = Field(..., description="Upstream intersection identifier")
    downstreamIntersectionId: str = Field(..., description="Downstream intersection identifier")
    distanceMeters: float = Field(..., description="Link center-line distance in meters")
    commonCycleSec: int = Field(..., description="Common coordinated cycle length in seconds")
    progressionSpeedKmh: float = Field(..., description="Target progression speed in km/h")
    progressionSpeedMps: float = Field(..., description="Progression speed converted to m/s")
    nominalTravelTimeSec: float = Field(..., description="Nominal unconstrained travel time in seconds")
    nominalOffsetSec: float = Field(..., description="Nominal green wave offset in seconds")
    downstreamQueueMeters: float = Field(..., description="Residual downstream queue length in meters")
    effectiveDistanceMeters: float = Field(..., description="Effective link travel distance after queue deduction")
    effectiveTravelTimeSec: float = Field(..., description="Travel time to reach the back of the queue")
    dissipationSpeedMps: float = Field(default=5.0, description="Backward queue clearance wave speed in m/s")
    queueClearanceTimeSec: float = Field(..., description="Time required for downstream queue to dissipate")
    adjustedOffsetSec: float = Field(..., description="Queue clearance adjusted progression offset in seconds")
    coordinationMode: str = Field(..., description="Operational coordination mode: PROGRESSION_ACTIVE or QUEUE_FLUSH_REQUIRED")
    queueStorageRatio: float = Field(..., description="Downstream queue storage occupancy ratio Q / d")
    safetyStatus: str = Field(..., description="Safety validation envelope status")
    progressionSuspended: bool = Field(..., description="Whether progression is suspended due to spillback risk")
    forwardOffsetSec: float = Field(..., description="Ideal forward progression offset in seconds")
    reverseOffsetSec: float = Field(..., description="Ideal reverse progression offset in seconds")
    optimalCompromiseOffsetSec: float = Field(..., description="Optimal two-way compromise offset in seconds")
    forwardWeight: float = Field(default=0.5, description="Relative priority weight assigned to forward direction")
    reverseWeight: float = Field(default=0.5, description="Relative priority weight assigned to reverse direction")
    forwardEfficiency: float = Field(..., description="Forward progression efficiency between 0.0 and 1.0")
    reverseEfficiency: float = Field(..., description="Reverse progression efficiency between 0.0 and 1.0")
    bidirectionalEfficiency: float = Field(..., description="Composite weighted two-way progression efficiency between 0.0 and 1.0")
    bandwidthEfficiencyPct: float = Field(..., description="Progression bandwidth efficiency percentage")
    safetyAdvisory: str = Field(..., description="Advisory message for operators and controllers")
    advisoryStatus: str = Field(default="REQUIRES_HUMAN_APPROVAL", description="Governance compliance status")
    provenance: Dict[str, Any] = Field(default_factory=dict, description="Standardized provenance metadata")

    def to_dict(self) -> Dict[str, Any]:
        return self.model_dump(by_alias=True)


class CorridorCoordinationPlan(BaseModel):
    """
    Corridor-wide coordination plan covering multiple sequential junctions.
    """
    model_config = ConfigDict(populate_by_name=True)

    corridorId: str = Field(..., description="Corridor identifier")
    corridorName: str = Field(..., description="Descriptive corridor name")
    generatedAt: str = Field(..., description="ISO 8601 generation timestamp")
    commonCycleSec: int = Field(..., description="Common cycle length in seconds")
    progressionSpeedKmh: float = Field(..., description="Progression design speed in km/h")
    totalLengthMeters: float = Field(..., description="Total coordinated corridor length in meters")
    intersections: List[str] = Field(..., description="Ordered list of coordinated intersection IDs")
    links: List[ProgressionOffsetResult] = Field(..., description="List of progression offset results for consecutive links")
    networkBidirectionalEfficiency: float = Field(..., description="Overall corridor two-way efficiency between 0.0 and 1.0")
    networkBandwidthEfficiencyPct: float = Field(..., description="Overall corridor bandwidth efficiency percentage")
    overallSafetyStatus: str = Field(..., description="Corridor-wide safety status")
    coordinationMode: str = Field(..., description="Corridor-wide coordination mode")
    advisoryStatus: str = Field(default="REQUIRES_HUMAN_APPROVAL", description="Governance compliance status")
    provenance: Dict[str, Any] = Field(default_factory=dict, description="Standardized provenance metadata")

    def to_dict(self) -> Dict[str, Any]:
        return self.model_dump(by_alias=True)


def _circular_deviation(offset1: float, offset2: float, cycle: float) -> float:
    """Calculates the minimum circular deviation between two offsets on a cycle."""
    diff = abs(offset1 - offset2) % cycle
    return min(diff, cycle - diff)


def _directional_efficiency(offset: float, target_offset: float, cycle: float) -> float:
    """Calculates progression efficiency for a given target offset."""
    dev = _circular_deviation(offset, target_offset, cycle)
    return max(0.0, 1.0 - (2.0 * dev / cycle))


def _haversine_distance(coord1: List[float], coord2: List[float]) -> float:
    """Calculates geodesic distance in meters between two [lng, lat] coordinate pairs."""
    lng1, lat1 = coord1[0], coord1[1]
    lng2, lat2 = coord2[0], coord2[1]
    earth_radius_m = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return earth_radius_m * c


class ArterialProgressionCoordinator:
    """
    Arterial Two-Way Green Wave Progression and Offset Optimizer Engine.
    Implements:
    1. Nominal offset: theta = (d / v_prog) mod C in [0, C - 1] (or [0, C) float).
    2. Downstream queue clearance wave adjustment:
       d_eff = max(0, d - Q)
       t_eff = d_eff / v_prog
       t_clearance = Q / v_dissipation (v_dissipation = 5.0 m/s = 18 km/h)
       theta_adjusted = (t_eff - t_clearance) mod C in [0, C).
    3. Safety invariant:
       If Q / d > 0.65, set coordinationMode to 'QUEUE_FLUSH_REQUIRED',
       safetyStatus to 'QUEUE_SPILLBACK_RISK', and suspend progression.
       If Q / d <= 0.65, set coordinationMode to 'PROGRESSION_ACTIVE'
       and safetyStatus to 'ENVELOPE_VERIFIED'.
    4. Two-way bidirectional coordination efficiency weighting forward and reverse directions.
    5. Inter-junction distance resolution via spatial registry service / database topology with fallback to geometry.
    """

    DEFAULT_DISSIPATION_SPEED_MPS: float = 5.0
    QUEUE_STORAGE_SAFETY_THRESHOLD: float = 0.65
    FALLBACK_REFERENCE_DISTANCE_METERS: float = 850.0
    FALLBACK_GENERIC_DISTANCE_METERS: float = 800.0

    def __init__(self, registry_service: Optional[SpatialRegistryService] = None):
        self.spatial_service = registry_service or spatial_service

    @staticmethod
    def _normalize_node_id(identifier: Optional[str]) -> str:
        """Normalizes an intersection or junction identifier to a canonical key."""
        if not identifier:
            return ""
        cleaned = str(identifier).strip()
        if cleaned.startswith("urn:ngsi-ld:Intersection:"):
            parts = cleaned.split(":")
            cleaned = parts[-1] if len(parts) >= 4 else cleaned.replace("urn:ngsi-ld:Intersection:", "")
        if cleaned.upper().startswith("INT-"):
            cleaned = cleaned[4:]
        return cleaned.upper()

    @staticmethod
    def _extract_queue_meters(metrics_raw: Any) -> Optional[float]:
        """Extracts finite non-negative queueLengthMeters from metrics payload."""
        metrics: Dict[str, Any] = {}
        if isinstance(metrics_raw, dict):
            metrics = metrics_raw
        elif isinstance(metrics_raw, str) and metrics_raw.strip():
            try:
                loaded = json.loads(metrics_raw)
                if isinstance(loaded, dict):
                    metrics = loaded
            except Exception:
                return None
        for key in ("queueLengthMeters", "queue_length_meters"):
            val = metrics.get(key)
            if val is not None:
                try:
                    num = float(val)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(num) and num >= 0.0:
                    return num
        return None

    @staticmethod
    def _extract_point_coordinates(geom_raw: Any) -> Optional[List[float]]:
        """Extracts [lng, lat] from a GeoJSON Point geometry string or dict."""
        geom: Dict[str, Any] = {}
        if isinstance(geom_raw, dict):
            geom = geom_raw
        elif isinstance(geom_raw, str) and geom_raw.strip():
            try:
                loaded = json.loads(geom_raw)
                if isinstance(loaded, dict):
                    geom = loaded
            except Exception:
                return None
        coords = geom.get("coordinates")
        if isinstance(coords, (list, tuple)) and len(coords) >= 2:
            try:
                return [float(coords[0]), float(coords[1])]
            except (TypeError, ValueError):
                return None
        return None

    @classmethod
    def _order_intersections(
        cls,
        intersection_rows: List[Dict[str, Any]],
        segment_rows: List[Dict[str, Any]],
    ) -> List[str]:
        """
        Orders corridor intersections along directed from_intersection -> to_intersection links,
        falling back to dominant spatial axis progression or ID order when links are incomplete.
        """
        if not intersection_rows:
            return []

        canon_to_id: Dict[str, str] = {}
        coords_by_id: Dict[str, Optional[List[float]]] = {}
        ordered_raw_ids: List[str] = []
        for row in intersection_rows:
            raw_id = str(row["id"])
            ordered_raw_ids.append(raw_id)
            canon_to_id[cls._normalize_node_id(raw_id)] = raw_id
            coords_by_id[raw_id] = row.get("coords")

        if len(ordered_raw_ids) <= 1:
            return ordered_raw_ids

        # Build directed adjacency between matched corridor nodes
        adj: Dict[str, List[str]] = {nid: [] for nid in ordered_raw_ids}
        indeg: Dict[str, int] = {nid: 0 for nid in ordered_raw_ids}
        outdeg: Dict[str, int] = {nid: 0 for nid in ordered_raw_ids}

        for seg in segment_rows:
            from_id = canon_to_id.get(cls._normalize_node_id(seg.get("from_intersection")))
            to_id = canon_to_id.get(cls._normalize_node_id(seg.get("to_intersection")))
            if from_id and to_id and from_id != to_id and to_id not in adj[from_id]:
                adj[from_id].append(to_id)
                indeg[to_id] += 1
                outdeg[from_id] += 1

        has_directed_edges = any(indeg[nid] > 0 or outdeg[nid] > 0 for nid in ordered_raw_ids)

        def _spatial_sort_key(nid: str) -> Tuple[float, str]:
            coord = coords_by_id.get(nid)
            if not coord:
                return (0.0, nid)
            valid_coords = [c for c in coords_by_id.values() if c is not None]
            if len(valid_coords) >= 2:
                lng_span = max(c[0] for c in valid_coords) - min(c[0] for c in valid_coords)
                lat_span = max(c[1] for c in valid_coords) - min(c[1] for c in valid_coords)
                axis_val = coord[0] if lng_span >= lat_span else coord[1]
                return (axis_val, nid)
            return (coord[0], nid)

        if has_directed_edges:
            # Prefer traversal from a root / net-source node along forward links
            start_node = min(
                ordered_raw_ids,
                key=lambda nid: (
                    0 if indeg[nid] == 0 else 1,
                    -(outdeg[nid] - indeg[nid]),
                    _spatial_sort_key(nid),
                ),
            )
            visited: List[str] = []
            seen = set()
            queue_nodes = [start_node]
            while queue_nodes:
                curr = queue_nodes.pop(0)
                if curr in seen:
                    continue
                seen.add(curr)
                visited.append(curr)
                for nxt in sorted(adj.get(curr, []), key=_spatial_sort_key):
                    if nxt not in seen:
                        queue_nodes.append(nxt)
            for rem in sorted(ordered_raw_ids, key=_spatial_sort_key):
                if rem not in seen:
                    seen.add(rem)
                    visited.append(rem)
            return visited

        return sorted(ordered_raw_ids, key=_spatial_sort_key)

    @classmethod
    def _match_study_area(
        cls,
        corridor_id: str,
        study_areas: List[Dict[str, Any]],
    ) -> Optional[Dict[str, Any]]:
        """Matches corridor_id to a configured DB study_areas row without substring hijack."""
        if not study_areas:
            return None
        corr_clean = (corridor_id or "").strip()
        corr_upper = corr_clean.upper()
        corr_slug = re.sub(r"[^A-Z0-9]+", "-", corr_upper).strip("-")

        for sa in study_areas:
            sa_id = str(sa.get("id") or "")
            sa_upper = sa_id.upper()
            if sa_upper == corr_upper:
                return sa

        for sa in study_areas:
            sa_id = str(sa.get("id") or "")
            sa_name = str(sa.get("name") or "")
            tail = sa_id.split(":")[-1].upper()
            if tail == corr_upper or sa_name.upper() == corr_upper:
                return sa

        for sa in study_areas:
            sa_id = str(sa.get("id") or "")
            sa_name = str(sa.get("name") or "")
            tail_slug = re.sub(r"[^A-Z0-9]+", "-", sa_id.split(":")[-1].upper()).strip("-")
            name_slug = re.sub(r"[^A-Z0-9]+", "-", sa_name.upper()).strip("-")
            if tail_slug == corr_slug or name_slug == corr_slug:
                return sa

        # Reference pilot alias only if no distinct custom corridor matched above
        if corr_upper in ("CORRIDOR-NAGAR-ROAD", "VN-SN-CORRIDOR", "NAGAR-ROAD", "VN-SN"):
            for sa in study_areas:
                sa_id = str(sa.get("id") or "").upper()
                if "VN-SN-CORRIDOR" in sa_id:
                    return sa
        return None

    @classmethod
    def hydrate_corridor_context_from_rows(
        cls,
        corridor_id: str,
        study_areas: List[Dict[str, Any]],
        intersections_rows: List[Dict[str, Any]],
        segment_rows: List[Dict[str, Any]],
        queue_by_segment: Dict[str, float],
    ) -> Dict[str, Any]:
        """
        Builds ordered corridor intersections, link distances, and live downstream/reverse
        queue maps from queried database rows.
        """
        matched_sa = cls._match_study_area(corridor_id, study_areas)
        scoped_intersections: List[Dict[str, Any]] = []
        scoped_segments: List[Dict[str, Any]] = []
        corridor_name: Optional[str] = None

        if matched_sa is not None:
            sa_id = str(matched_sa["id"])
            scoped_intersections = [r for r in intersections_rows if str(r.get("study_area_id") or "") == sa_id]
            scoped_segments = [r for r in segment_rows if str(r.get("study_area_id") or "") == sa_id]
            if matched_sa.get("name"):
                corridor_name = str(matched_sa["name"])

        nodes = cls._order_intersections(scoped_intersections, scoped_segments)
        coords_by_norm: Dict[str, List[float]] = {}
        for row in scoped_intersections:
            c = row.get("coords")
            if c:
                coords_by_norm[cls._normalize_node_id(str(row["id"]))] = c

        # Build link distances and directional queues from scoped_segments (or all segments if nodes match catalog)
        active_segments = scoped_segments if scoped_segments else segment_rows
        link_distances: Dict[Tuple[str, str], float] = {}
        direct_queues: Dict[Tuple[str, str], float] = {}
        incoming_queues_by_norm: Dict[str, float] = {}

        for seg in active_segments:
            seg_id = str(seg.get("id") or "")
            from_norm = cls._normalize_node_id(seg.get("from_intersection"))
            to_norm = cls._normalize_node_id(seg.get("to_intersection"))
            raw_len = seg.get("length_meters")
            q_val = queue_by_segment.get(seg_id)

            if from_norm and to_norm and from_norm != to_norm:
                if raw_len is not None and float(raw_len) > 0.0:
                    existing_len = link_distances.get((from_norm, to_norm))
                    if existing_len is None:
                        link_distances[(from_norm, to_norm)] = float(raw_len)
                if q_val is not None:
                    prev_q = direct_queues.get((from_norm, to_norm))
                    direct_queues[(from_norm, to_norm)] = q_val if prev_q is None else max(prev_q, q_val)

            if to_norm and q_val is not None:
                prev_in = incoming_queues_by_norm.get(to_norm)
                incoming_queues_by_norm[to_norm] = q_val if prev_in is None else max(prev_in, q_val)

        return {
            "matched_study_area": matched_sa,
            "corridor_name": corridor_name,
            "intersections": nodes,
            "coords_by_norm": coords_by_norm,
            "link_distances": link_distances,
            "direct_queues": direct_queues,
            "incoming_queues_by_norm": incoming_queues_by_norm,
        }

    def _load_db_corridor_context(self, corridor_id: str) -> Dict[str, Any]:
        """Reads study_areas, intersections, road_segments, and live queue states synchronously."""
        try:
            use_sqlite = (
                persistence_manager._active_backend == "sqlite"
                or settings.DATABASE_BACKEND.strip().lower() == "sqlite"
            )
            study_areas: List[Dict[str, Any]] = []
            intersections_rows: List[Dict[str, Any]] = []
            segment_rows: List[Dict[str, Any]] = []
            queue_by_segment: Dict[str, float] = {}

            if use_sqlite:
                db_path = settings.resolved_sqlite_path
                if not db_path.exists():
                    return {}
                with sqlite3.connect(str(db_path), timeout=5.0) as conn:
                    sa_rows = conn.execute("SELECT id, name FROM study_areas").fetchall()
                    ix_rows = conn.execute("SELECT id, study_area_id, name, geom FROM intersections").fetchall()
                    seg_rows = conn.execute(
                        """
                        SELECT id, study_area_id, from_intersection, to_intersection, length_meters
                        FROM road_segments
                        """
                    ).fetchall()
                    state_rows = conn.execute(
                        """
                        SELECT entity_id, metrics
                        FROM entity_current_state
                        WHERE entity_type = 'RoadSegment'
                        """
                    ).fetchall()
                    obs_q_rows = conn.execute(
                        """
                        SELECT segment_id, queue_length_meters
                        FROM traffic_observations
                        WHERE queue_length_meters IS NOT NULL
                        ORDER BY observed_at DESC, id DESC
                        LIMIT 200
                        """
                    ).fetchall()
            else:
                engine = create_engine(settings.sync_database_url, pool_pre_ping=True)
                try:
                    with engine.connect() as conn:
                        sa_rows = conn.execute(text("SELECT id, name FROM study_areas")).fetchall()
                        ix_rows = conn.execute(text("SELECT id, study_area_id, name, geom FROM intersections")).fetchall()
                        seg_rows = conn.execute(
                            text(
                                """
                                SELECT id, study_area_id, from_intersection, to_intersection, length_meters
                                FROM road_segments
                                """
                            )
                        ).fetchall()
                        state_rows = conn.execute(
                            text(
                                """
                                SELECT entity_id, metrics
                                FROM entity_current_state
                                WHERE entity_type = 'RoadSegment'
                                """
                            )
                        ).fetchall()
                        obs_q_rows = conn.execute(
                            text(
                                """
                                SELECT segment_id, queue_length_meters
                                FROM traffic_observations
                                WHERE queue_length_meters IS NOT NULL
                                ORDER BY observed_at DESC, id DESC
                                LIMIT 200
                                """
                            )
                        ).fetchall()
                finally:
                    engine.dispose()

            for row in sa_rows:
                study_areas.append({"id": str(row[0]), "name": str(row[1]) if row[1] is not None else ""})
            for row in ix_rows:
                intersections_rows.append({
                    "id": str(row[0]),
                    "study_area_id": str(row[1]) if row[1] is not None else "",
                    "name": str(row[2]) if row[2] is not None else "",
                    "coords": self._extract_point_coordinates(row[3]),
                })
            for row in seg_rows:
                segment_rows.append({
                    "id": str(row[0]),
                    "study_area_id": str(row[1]) if row[1] is not None else "",
                    "from_intersection": str(row[2]) if row[2] is not None else None,
                    "to_intersection": str(row[3]) if row[3] is not None else None,
                    "length_meters": float(row[4]) if row[4] is not None else None,
                })
            for entity_id, metrics_raw in state_rows:
                q_val = self._extract_queue_meters(metrics_raw)
                if q_val is not None:
                    eid = str(entity_id)
                    prev = queue_by_segment.get(eid)
                    queue_by_segment[eid] = q_val if prev is None else max(prev, q_val)
            for seg_id_raw, obs_q in obs_q_rows:
                sid = str(seg_id_raw)
                if sid not in queue_by_segment and obs_q is not None:
                    q_num = float(obs_q)
                    if math.isfinite(q_num) and q_num >= 0.0:
                        queue_by_segment[sid] = q_num

            return self.hydrate_corridor_context_from_rows(
                corridor_id=corridor_id,
                study_areas=study_areas,
                intersections_rows=intersections_rows,
                segment_rows=segment_rows,
                queue_by_segment=queue_by_segment,
            )
        except Exception as exc:
            logger.debug("Corridor DB context unavailable for '%s': %s", corridor_id, exc)
            return {}

    def resolve_link_distance(
        self,
        upstream_id: str,
        downstream_id: str,
        corridor_id: Optional[str] = None
    ) -> float:
        """
        Resolves the center-line distance between two signalized intersections.
        Resolution order:
        1. Exact segment match in spatial registry catalog (fromJunction, toJunction).
        2. Reverse segment match in spatial registry catalog (toJunction, fromJunction).
        3. Connected intersection departure and approach edge lookup.
        4. Geodesic Haversine distance between intersection coordinates.
        5. Reference corridor fallback (850.0m for Nagar Road pilot) or generic fallback (800.0m).
        """
        if not upstream_id or not downstream_id:
            raise ValueError("Upstream and downstream intersection identifiers must be non-empty strings.")

        up_norm = self._normalize_node_id(upstream_id)
        down_norm = self._normalize_node_id(downstream_id)

        if up_norm == down_norm:
            return 0.0

        try:
            cat = self.spatial_service.catalog
        except Exception as e:
            logger.warning("Spatial registry catalog unavailable during distance resolution: %s", e)
            cat = None

        if cat:
            # Step 1 & 2: Direct or reverse road segment mapping lookup
            for seg in cat.roadSegmentMappings:
                seg_from = self._normalize_node_id(seg.fromJunction)
                seg_to = self._normalize_node_id(seg.toJunction)
                if (seg_from == up_norm and seg_to == down_norm) or (seg_from == down_norm and seg_to == up_norm):
                    logger.debug("Resolved link distance %.1fm from segment %s", seg.lengthMeters, seg.segmentId)
                    return float(seg.lengthMeters)

            # Step 3: Intersection entity resolution and approach/departure edge intersection
            up_res = self.spatial_service.resolve_entity(upstream_id)
            down_res = self.spatial_service.resolve_entity(downstream_id)

            if up_res.spatialFound and down_res.spatialFound:
                up_dep = set(up_res.properties.get("departureEdges", []))
                down_app = set(down_res.properties.get("approachEdges", []))
                common_edges = up_dep.intersection(down_app)
                if common_edges:
                    edge_id = next(iter(common_edges))
                    for seg in cat.roadSegmentMappings:
                        if seg.sumoEdgeId == edge_id or seg.segmentId.endswith(edge_id):
                            logger.debug("Resolved link distance %.1fm via connected edge %s", seg.lengthMeters, edge_id)
                            return float(seg.lengthMeters)

                # Step 4: Geodesic Haversine distance between intersection coordinates
                if up_res.coordinates and down_res.coordinates:
                    calc_dist = _haversine_distance(up_res.coordinates, down_res.coordinates)
                    if calc_dist > 10.0:
                        logger.debug("Resolved link distance %.1fm via Haversine geometry", calc_dist)
                        return round(calc_dist, 1)

        # Step 5: Corridor specific fallback
        corr_upper = (corridor_id or "").upper()
        if "NAGAR" in corr_upper or (up_norm in ("VN-01", "SN-01") and down_norm in ("VN-01", "SN-01")):
            return self.FALLBACK_REFERENCE_DISTANCE_METERS

        return self.FALLBACK_GENERIC_DISTANCE_METERS

    @staticmethod
    def compute_bidirectional_efficiency(
        forward_target_offset: float,
        reverse_target_offset: float,
        common_cycle_sec: float,
        forward_weight: float = 0.5,
        reverse_weight: float = 0.5
    ) -> Tuple[float, float, float, float, float]:
        """
        Calculates the two-way progression efficiency and determines the optimal compromise offset.
        Returns:
            Tuple of (optimal_compromise_offset, forward_eff, reverse_eff, weighted_bidi_eff, pct_eff)
        """
        cycle = float(common_cycle_sec)
        w_sum = forward_weight + reverse_weight
        if w_sum <= 0.0:
            w_fwd = 0.5
            w_rev = 0.5
        else:
            w_fwd = forward_weight / w_sum
            w_rev = reverse_weight / w_sum

        fwd_target = forward_target_offset % cycle
        rev_target = reverse_target_offset % cycle

        # Candidates for optimal offset: target offsets, circular midpoints, and integer seconds
        candidates = [
            fwd_target,
            rev_target,
            ((fwd_target + rev_target) / 2.0) % cycle,
            ((fwd_target + rev_target + cycle) / 2.0) % cycle,
        ]
        # Include integer seconds on cycle to ensure coverage
        step = max(1, int(cycle // 90))
        for s in range(0, int(cycle), step):
            candidates.append(float(s))

        best_offset = fwd_target
        best_score = -1.0
        best_fwd_eff = 0.0
        best_rev_eff = 0.0

        for cand in candidates:
            cand_norm = cand % cycle
            eff_f = _directional_efficiency(cand_norm, fwd_target, cycle)
            eff_r = _directional_efficiency(cand_norm, rev_target, cycle)
            score = w_fwd * eff_f + w_rev * eff_r
            if score > best_score:
                best_score = score
                best_offset = cand_norm
                best_fwd_eff = eff_f
                best_rev_eff = eff_r

        best_score = max(0.0, min(1.0, best_score))
        return (
            round(best_offset, 2),
            round(best_fwd_eff, 4),
            round(best_rev_eff, 4),
            round(best_score, 4),
            round(best_score * 100.0, 1),
        )

    def calculate_progression_offset(
        self,
        upstream_intersection_id: Optional[Union[str, ProgressionRequest]] = None,
        downstream_intersection_id: Optional[str] = None,
        common_cycle_sec: int = 90,
        downstream_queue_m: float = 0.0,
        progression_speed_kmh: float = 40.0,
        distance_meters: Optional[float] = None,
        corridor_id: str = "CORRIDOR-NAGAR-ROAD",
        forward_weight: float = 0.5,
        reverse_weight: float = 0.5,
        reverse_queue_m: float = 0.0,
        dissipation_speed_mps: float = 5.0,
        request: Optional[ProgressionRequest] = None,
        **kwargs: Any
    ) -> ProgressionOffsetResult:
        """
        Calculates optimal progression offsets between sequential signalized junctions.
        Accepts either a ProgressionRequest object or explicit parameters.
        """
        # Unpack ProgressionRequest if passed as first parameter or keyword argument
        if isinstance(upstream_intersection_id, ProgressionRequest):
            req = upstream_intersection_id
        elif request is not None:
            req = request
        else:
            up_id = str(upstream_intersection_id or kwargs.get("upstream_id") or "")
            down_id = str(downstream_intersection_id or kwargs.get("downstream_id") or "")
            cycle = int(kwargs.get("common_cycle", common_cycle_sec))
            queue_m = float(kwargs.get("downstream_queue", downstream_queue_m))
            speed = float(kwargs.get("speed_kmh", progression_speed_kmh))
            dist = distance_meters if distance_meters is not None else kwargs.get("distance_m")
            corr = str(kwargs.get("corridor", corridor_id))
            w_fwd = float(kwargs.get("forward_weight", forward_weight))
            w_rev = float(kwargs.get("reverse_weight", reverse_weight))
            rev_q = float(kwargs.get("reverse_queue_m", reverse_queue_m))
            diss_speed = float(kwargs.get("dissipation_speed_mps", dissipation_speed_mps))

            req = ProgressionRequest.model_validate({
                "corridor_id": corr,
                "upstream_intersection_id": up_id,
                "downstream_intersection_id": down_id,
                "common_cycle_sec": cycle,
                "downstream_queue_m": queue_m,
                "progression_speed_kmh": speed,
                "distance_meters": float(dist) if dist is not None else None,
                "reverse_queue_m": rev_q,
                "forward_weight": w_fwd,
                "reverse_weight": w_rev,
                "dissipation_speed_mps": diss_speed,
            })

        # 1. Distance resolution
        if req.distance_meters is not None and req.distance_meters > 0.0:
            link_distance_m = float(req.distance_meters)
        else:
            link_distance_m = self.resolve_link_distance(
                upstream_id=req.upstream_intersection_id,
                downstream_id=req.downstream_intersection_id,
                corridor_id=req.corridor_id,
            )

        # Guard against degenerate zero/negative link distance
        if link_distance_m <= 0.0:
            link_distance_m = self.FALLBACK_GENERIC_DISTANCE_METERS

        cycle_sec = float(req.common_cycle_sec)
        v_prog_mps = float(req.progression_speed_kmh) / 3.6
        if v_prog_mps <= 0.0:
            raise ValueError("Progression speed must be greater than zero.")

        # 2. Nominal progression travel time and offset: theta = (d / v_prog) mod C in [0, C)
        nominal_travel_time_sec = link_distance_m / v_prog_mps
        nominal_offset_sec = nominal_travel_time_sec % cycle_sec

        # 3. Downstream queue clearance wave adjustment:
        #    d_eff = max(0, d - Q)
        #    t_eff = d_eff / v_prog
        #    t_clearance = Q / v_dissipation with v_dissipation = 5.0 m/s
        #    theta_adjusted = (t_eff - t_clearance) mod C in [0, C)
        effective_distance_m = max(0.0, link_distance_m - float(req.downstream_queue_m))
        effective_travel_time_sec = effective_distance_m / v_prog_mps
        v_dissipation = float(req.dissipation_speed_mps) if req.dissipation_speed_mps > 0.0 else self.DEFAULT_DISSIPATION_SPEED_MPS
        queue_clearance_time_sec = float(req.downstream_queue_m) / v_dissipation

        raw_adjusted_offset = (effective_travel_time_sec - queue_clearance_time_sec) % cycle_sec
        if raw_adjusted_offset < 0.0:
            raw_adjusted_offset += cycle_sec

        # 4. Safety invariant check:
        #    If Q / d > 0.65, set coordinationMode to 'QUEUE_FLUSH_REQUIRED',
        #    safetyStatus to 'QUEUE_SPILLBACK_RISK', and suspend progression.
        #    If Q / d <= 0.65, set coordinationMode to 'PROGRESSION_ACTIVE'
        #    and safetyStatus to 'ENVELOPE_VERIFIED'.
        queue_storage_ratio = float(req.downstream_queue_m) / link_distance_m
        if queue_storage_ratio > self.QUEUE_STORAGE_SAFETY_THRESHOLD:
            coordination_mode = "QUEUE_FLUSH_REQUIRED"
            safety_status = "QUEUE_SPILLBACK_RISK"
            progression_suspended = True
            safety_advisory = (
                "Downstream queue storage ratio exceeds 0.65 threshold. "
                "Green wave progression suspended. Upstream metering and queue-flush protocol required."
            )
        else:
            coordination_mode = "PROGRESSION_ACTIVE"
            safety_status = "ENVELOPE_VERIFIED"
            progression_suspended = False
            safety_advisory = (
                "Downstream queue storage ratio is within verified safety envelope (<= 0.65). "
                "Green wave progression active."
            )

        # 5. Reverse direction offset calculation
        effective_distance_rev_m = max(0.0, link_distance_m - float(req.reverse_queue_m))
        effective_travel_time_rev_sec = effective_distance_rev_m / v_prog_mps
        queue_clearance_rev_sec = float(req.reverse_queue_m) / v_dissipation
        raw_rev_travel = (effective_travel_time_rev_sec - queue_clearance_rev_sec) % cycle_sec
        if raw_rev_travel < 0.0:
            raw_rev_travel += cycle_sec
        reverse_target_offset = (cycle_sec - raw_rev_travel) % cycle_sec

        # 6. Two-way bidirectional coordination efficiency
        opt_offset, fwd_eff, rev_eff, bidi_eff, bidi_pct = self.compute_bidirectional_efficiency(
            forward_target_offset=raw_adjusted_offset,
            reverse_target_offset=reverse_target_offset,
            common_cycle_sec=cycle_sec,
            forward_weight=req.forward_weight,
            reverse_weight=req.reverse_weight,
        )

        if progression_suspended:
            bidi_eff = 0.0
            bidi_pct = 0.0
            fwd_eff = 0.0
            rev_eff = 0.0

        now_iso = datetime.now(timezone.utc).isoformat()
        provenance = {
            "sourceMode": "PREDICTED",
            "calculatedAt": now_iso,
            "timestamp": now_iso,
            "qualityScore": 1.0,
            "sourceDetail": "ArterialProgressionCoordinator",
            "method": "Modified Webster-Bandwidth Offset Optimization",
            "advisoryCompliance": "REQUIRES_HUMAN_APPROVAL",
        }

        return ProgressionOffsetResult(
            corridorId=req.corridor_id,
            upstreamIntersectionId=req.upstream_intersection_id,
            downstreamIntersectionId=req.downstream_intersection_id,
            distanceMeters=round(link_distance_m, 1),
            commonCycleSec=int(req.common_cycle_sec),
            progressionSpeedKmh=round(float(req.progression_speed_kmh), 1),
            progressionSpeedMps=round(v_prog_mps, 3),
            nominalTravelTimeSec=round(nominal_travel_time_sec, 2),
            nominalOffsetSec=round(nominal_offset_sec, 2),
            downstreamQueueMeters=round(float(req.downstream_queue_m), 1),
            effectiveDistanceMeters=round(effective_distance_m, 1),
            effectiveTravelTimeSec=round(effective_travel_time_sec, 2),
            dissipationSpeedMps=round(v_dissipation, 1),
            queueClearanceTimeSec=round(queue_clearance_time_sec, 2),
            adjustedOffsetSec=round(raw_adjusted_offset, 2),
            coordinationMode=coordination_mode,
            queueStorageRatio=round(queue_storage_ratio, 4),
            safetyStatus=safety_status,
            progressionSuspended=progression_suspended,
            forwardOffsetSec=round(raw_adjusted_offset, 2),
            reverseOffsetSec=round(reverse_target_offset, 2),
            optimalCompromiseOffsetSec=opt_offset,
            forwardWeight=round(req.forward_weight, 2),
            reverseWeight=round(req.reverse_weight, 2),
            forwardEfficiency=fwd_eff,
            reverseEfficiency=rev_eff,
            bidirectionalEfficiency=bidi_eff,
            bandwidthEfficiencyPct=bidi_pct,
            safetyAdvisory=safety_advisory,
            advisoryStatus="REQUIRES_HUMAN_APPROVAL",
            provenance=provenance,
        )

    def compute_corridor_coordination_plan(
        self,
        corridor_id: str = "CORRIDOR-NAGAR-ROAD",
        common_cycle_sec: int = 90,
        progression_speed_kmh: float = 40.0,
        intersections: Optional[List[str]] = None,
        downstream_queues: Optional[Dict[str, float]] = None,
        forward_weight: float = 0.5,
        reverse_weight: float = 0.5,
        reverse_queues: Optional[Dict[str, float]] = None,
        link_distances: Optional[Dict[Tuple[str, str], float]] = None,
        corridor_name: Optional[str] = None,
        db_context: Optional[Dict[str, Any]] = None,
    ) -> CorridorCoordinationPlan:
        """
        Computes a comprehensive two-way progression coordination plan across sequential
        intersections along an arterial corridor using live segment queue telemetry and
        DB/registry topology when available.
        """
        resolved_ctx = db_context if db_context is not None else self._load_db_corridor_context(corridor_id)
        db_nodes: List[str] = list(resolved_ctx.get("intersections") or [])
        db_coords: Dict[str, List[float]] = dict(resolved_ctx.get("coords_by_norm") or {})
        db_distances: Dict[Tuple[str, str], float] = dict(resolved_ctx.get("link_distances") or {})
        db_direct_queues: Dict[Tuple[str, str], float] = dict(resolved_ctx.get("direct_queues") or {})
        db_incoming_queues: Dict[str, float] = dict(resolved_ctx.get("incoming_queues_by_norm") or {})
        if link_distances:
            for (u_key, d_key), dist_val in link_distances.items():
                db_distances[(self._normalize_node_id(u_key), self._normalize_node_id(d_key))] = float(dist_val)

        topology_source = "EXPLICIT"
        # Resolve corridor intersection sequence
        if not intersections:
            if len(db_nodes) >= 2:
                nodes = db_nodes
                resolved_name = corridor_name or resolved_ctx.get("corridor_name") or f"Arterial Corridor {corridor_id}"
                topology_source = "DATABASE"
            else:
                corr_upper = corridor_id.upper()
                if corr_upper in ("CORRIDOR-NAGAR-ROAD", "VN-SN-CORRIDOR", "NAGAR-ROAD", "VN-SN"):
                    nodes = ["INT-VN-01", "INT-SN-01"]
                    resolved_name = corridor_name or "Reference Arterial Corridor"
                    topology_source = "REFERENCE_CATALOG"
                else:
                    # Dynamic discovery from spatial catalog
                    try:
                        cat = self.spatial_service.catalog
                        nodes = [inter.sumoJunctionId for inter in cat.intersectionMappings]
                        topology_source = "SPATIAL_CATALOG"
                    except Exception:
                        nodes = ["INT-VN-01", "INT-SN-01"]
                        topology_source = "FALLBACK"
                    resolved_name = corridor_name or f"Arterial Corridor {corridor_id}"
        else:
            nodes = list(intersections)
            resolved_name = corridor_name or f"Coordinated Corridor {corridor_id}"

        queues = downstream_queues or {}
        rev_queues_map = reverse_queues or {}
        normalized_queues: Dict[str, float] = {
            self._normalize_node_id(k): float(v)
            for k, v in queues.items()
            if k is not None and v is not None
        }
        normalized_rev_queues: Dict[str, float] = {
            self._normalize_node_id(k): float(v)
            for k, v in rev_queues_map.items()
            if k is not None and v is not None
        }

        links: List[ProgressionOffsetResult] = []
        total_length_m = 0.0
        any_live_queue_hydrated = False

        for i in range(len(nodes) - 1):
            up = nodes[i]
            down = nodes[i + 1]
            up_norm = self._normalize_node_id(up)
            down_norm = self._normalize_node_id(down)

            # Resolve distance: explicit/DB segment -> reverse DB segment -> DB Haversine -> registry/fallback
            override_dist: Optional[float] = db_distances.get((up_norm, down_norm))
            if override_dist is None:
                override_dist = db_distances.get((down_norm, up_norm))
            if override_dist is None and up_norm in db_coords and down_norm in db_coords:
                calc_haversine = _haversine_distance(db_coords[up_norm], db_coords[down_norm])
                if calc_haversine > 10.0:
                    override_dist = round(calc_haversine, 1)

            # Resolve downstream queue: explicit caller override -> direct (up -> down) DB queue -> incoming down DB queue -> 0.0
            if down in queues:
                q_m = float(queues[down])
                q_source = "EXPLICIT_OVERRIDE"
            elif f"{up}->{down}" in queues:
                q_m = float(queues[f"{up}->{down}"])
                q_source = "EXPLICIT_OVERRIDE"
            elif down_norm in normalized_queues:
                q_m = normalized_queues[down_norm]
                q_source = "EXPLICIT_OVERRIDE"
            elif (up_norm, down_norm) in db_direct_queues:
                q_m = float(db_direct_queues[(up_norm, down_norm)])
                q_source = "LIVE_STATE"
                any_live_queue_hydrated = True
            elif down_norm in db_incoming_queues:
                q_m = float(db_incoming_queues[down_norm])
                q_source = "LIVE_STATE"
                any_live_queue_hydrated = True
            else:
                q_m = 0.0
                q_source = "DEFAULT_ZERO"

            # Resolve reverse queue similarly
            if up in rev_queues_map:
                rev_q_m = float(rev_queues_map[up])
            elif up_norm in normalized_rev_queues:
                rev_q_m = normalized_rev_queues[up_norm]
            elif (down_norm, up_norm) in db_direct_queues:
                rev_q_m = float(db_direct_queues[(down_norm, up_norm)])
                any_live_queue_hydrated = True
            else:
                rev_q_m = 0.0

            link_res = self.calculate_progression_offset(
                upstream_intersection_id=up,
                downstream_intersection_id=down,
                common_cycle_sec=common_cycle_sec,
                downstream_queue_m=q_m,
                reverse_queue_m=rev_q_m,
                progression_speed_kmh=progression_speed_kmh,
                distance_meters=override_dist,
                corridor_id=corridor_id,
                forward_weight=forward_weight,
                reverse_weight=reverse_weight,
            )
            link_res.provenance["downstreamQueueSource"] = q_source
            links.append(link_res)
            total_length_m += link_res.distanceMeters

        # Overall corridor safety status and mode
        any_suspended = any(lnk.progressionSuspended for lnk in links)
        if any_suspended:
            overall_safety = "QUEUE_SPILLBACK_RISK"
            coordination_mode = "QUEUE_FLUSH_REQUIRED"
            network_efficiency = 0.0
            network_pct = 0.0
        else:
            overall_safety = "ENVELOPE_VERIFIED"
            coordination_mode = "PROGRESSION_ACTIVE"
            if links:
                network_efficiency = round(sum(lnk.bidirectionalEfficiency for lnk in links) / len(links), 4)
                network_pct = round(sum(lnk.bandwidthEfficiencyPct for lnk in links) / len(links), 1)
            else:
                network_efficiency = 1.0
                network_pct = 100.0

        now_iso = datetime.now(timezone.utc).isoformat()
        provenance = {
            "sourceMode": "PREDICTED",
            "calculatedAt": now_iso,
            "timestamp": now_iso,
            "qualityScore": 1.0,
            "sourceDetail": "ArterialProgressionCoordinator",
            "coordinationType": "Corridor Two-Way Arterial Green Wave",
            "topologySource": topology_source,
            "liveQueueHydrated": any_live_queue_hydrated,
            "advisoryCompliance": "REQUIRES_HUMAN_APPROVAL",
        }

        return CorridorCoordinationPlan(
            corridorId=corridor_id,
            corridorName=resolved_name,
            generatedAt=datetime.now(timezone.utc).isoformat(),
            commonCycleSec=common_cycle_sec,
            progressionSpeedKmh=progression_speed_kmh,
            totalLengthMeters=round(total_length_m, 1),
            intersections=nodes,
            links=links,
            networkBidirectionalEfficiency=network_efficiency,
            networkBandwidthEfficiencyPct=network_pct,
            overallSafetyStatus=overall_safety,
            coordinationMode=coordination_mode,
            advisoryStatus="REQUIRES_HUMAN_APPROVAL",
            provenance=provenance,
        )


# Exported singleton instance and canonical module aliases
arterial_coordinator = ArterialProgressionCoordinator()
