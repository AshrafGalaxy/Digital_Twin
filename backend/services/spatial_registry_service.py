"""
spatial_registry_service.py

Service layer for the Spatial Fidelity Foundation (Phase 8A).
Loads the authoritative corridor spatial registry, provides entity cross-referencing
between PostGIS and SUMO, and generates GeoJSON for 2D/3D visualization layers.
"""

import json
import logging
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.core.config import settings

from backend.schemas.spatial import (
    SpatialRegistryCatalog,
    SpatialEntityResolution,
    RoadSegmentSUMOMap,
    IntersectionSUMOMap,
    SignalControllerSUMOMap,
    BuildingZoneSpatialMap,
    SensorSpatialMap,
)

logger = logging.getLogger("digital_twin.spatial_service")


class SpatialRegistryService:
    def __init__(self, registry_path: Optional[Path] = None):
        self.registry_path = registry_path or self._resolve_registry_path()
        self._catalog: Optional[SpatialRegistryCatalog] = None
        self._raw_data: Optional[Dict[str, Any]] = None
        self._load()

    def _resolve_registry_path(self) -> Path:
        candidates = [
            Path(__file__).resolve().parents[2] / "data" / "spatial" / "corridor_spatial_registry.json",
            Path.cwd() / "data" / "spatial" / "corridor_spatial_registry.json",
            Path("data/spatial/corridor_spatial_registry.json"),
        ]
        for p in candidates:
            if p.exists():
                return p
        return candidates[0]

    def _load(self) -> None:
        if not self.registry_path.exists():
            logger.error("Spatial registry file not found at %s", self.registry_path)
            raise FileNotFoundError(f"Spatial registry file not found at {self.registry_path}")
        try:
            with open(self.registry_path, "r", encoding="utf-8") as f:
                self._raw_data = json.load(f)
                self._catalog = SpatialRegistryCatalog(**self._raw_data)
                logger.info(
                    "Loaded spatial registry v%s: %d segments, %d junctions, %d controllers, %d buildings",
                    self._catalog.registryVersion,
                    len(self._catalog.roadSegmentMappings),
                    len(self._catalog.intersectionMappings),
                    len(self._catalog.signalControllers),
                    len(self._catalog.buildingZoneMappings),
                )
        except Exception as e:
            logger.error("Failed to parse spatial registry JSON: %s", e)
            raise

    @property
    def catalog(self) -> SpatialRegistryCatalog:
        if self._catalog is None:
            self._load()
        if self._catalog is None:
            raise RuntimeError("Spatial registry catalog is unavailable")
        return self._catalog

    def _infer_custom_layer(self, feature: Dict[str, Any]) -> str:
        props = feature.get("properties") or {}
        explicit = str(props.get("layer") or "").strip().lower()
        if explicit:
            return explicit
        entity_type = str(props.get("entityType") or props.get("type") or "").strip().lower()
        gtype = str((feature.get("geometry") or {}).get("type") or "").strip()
        if entity_type in {"roadsegment", "road"} or gtype in {"LineString", "MultiLineString"}:
            return "roads"
        if entity_type in {"intersection", "signalhead", "trafficsignal"} or gtype == "Point":
            return "signals" if entity_type in {"signalhead", "trafficsignal"} else "intersections"
        if entity_type in {"buildingzone", "building"} or gtype in {"Polygon", "MultiPolygon"}:
            return "buildings"
        return "other"

    def _load_custom_study_area(self, study_area_id: str) -> Dict[str, Any]:
        """
        Loads a registered non-pilot study area's metadata and GeoJSON topology from SQLite.
        Raises LookupError if the study area is missing.
        """
        db_path = settings.resolved_sqlite_path
        if not db_path.exists():
            raise LookupError(f"Study area '{study_area_id}' not found.")

        with sqlite3.connect(str(db_path)) as conn:
            conn.row_factory = sqlite3.Row
            sa_row = conn.execute(
                "SELECT id, name, crs, geom FROM study_areas WHERE id = ? LIMIT 1",
                (study_area_id,),
            ).fetchone()
            if sa_row is None:
                raise LookupError(f"Study area '{study_area_id}' not found.")
            topo_row = conn.execute(
                "SELECT network_geojson, center_latitude, center_longitude, intersections_count, road_segments_count "
                "FROM study_area_topologies WHERE study_area_id = ? ORDER BY created_at DESC LIMIT 1",
                (study_area_id,),
            ).fetchone()

        raw_geojson: Dict[str, Any] = {"type": "FeatureCollection", "features": []}
        if topo_row is not None and topo_row["network_geojson"]:
            try:
                parsed = json.loads(str(topo_row["network_geojson"]))
                if isinstance(parsed, dict):
                    raw_geojson = parsed
            except Exception:
                pass

        features = list(raw_geojson.get("features") or [])
        normalized_features: List[Dict[str, Any]] = []
        lons: List[float] = []
        lats: List[float] = []

        def _track(c: Any) -> None:
            if isinstance(c, list) and len(c) >= 2 and isinstance(c[0], (int, float)) and isinstance(c[1], (int, float)):
                lons.append(float(c[0]))
                lats.append(float(c[1]))
            elif isinstance(c, list):
                for item in c:
                    _track(item)

        for idx, feat in enumerate(features):
            if not isinstance(feat, dict):
                continue
            fcopy = dict(feat)
            props = dict(fcopy.get("properties") or {})
            if not props.get("layer"):
                props["layer"] = self._infer_custom_layer(fcopy)
            if not fcopy.get("id"):
                fcopy["id"] = str(props.get("id") or f"{study_area_id}:feat-{idx + 1}")
            fcopy["properties"] = props
            _track((fcopy.get("geometry") or {}).get("coordinates"))
            normalized_features.append(fcopy)

        if lons and lats:
            bbox = [min(lons), min(lats), max(lons), max(lats)]
        elif topo_row is not None and topo_row["center_longitude"] is not None and topo_row["center_latitude"] is not None:
            clon = float(topo_row["center_longitude"])
            clat = float(topo_row["center_latitude"])
            bbox = [clon - 0.01, clat - 0.01, clon + 0.01, clat + 0.01]
        else:
            bbox = None

        return {
            "studyAreaId": str(sa_row["id"]),
            "name": str(sa_row["name"] or sa_row["id"]),
            "crs": str(sa_row["crs"] or "EPSG:4326"),
            "bbox": bbox,
            "features": normalized_features,
        }

    def _is_custom_study_area(self, study_area_id: Optional[str]) -> bool:
        if not study_area_id:
            return False
        return study_area_id.strip() != self.catalog.studyAreaId

    def get_catalog_dict(self, study_area_id: Optional[str] = None) -> Dict[str, Any]:
        if study_area_id is None or not self._is_custom_study_area(study_area_id):
            return self._raw_data or {}

        custom = self._load_custom_study_area(study_area_id.strip())
        features = custom["features"]
        roads = [f for f in features if self._infer_custom_layer(f) == "roads"]
        intersections = [f for f in features if self._infer_custom_layer(f) in {"intersections", "signals"}]
        buildings = [f for f in features if self._infer_custom_layer(f) == "buildings"]
        return {
            "registryVersion": "1.0.0-custom",
            "studyAreaId": custom["studyAreaId"],
            "name": custom["name"],
            "crs": custom["crs"],
            "bbox": custom["bbox"],
            "roadSegmentMappings": [
                {
                    "segmentId": f.get("id"),
                    "name": (f.get("properties") or {}).get("name") or f.get("id"),
                    "coordinates": (f.get("geometry") or {}).get("coordinates") or [],
                }
                for f in roads
            ],
            "intersectionMappings": [
                {
                    "intersectionId": f.get("id"),
                    "name": (f.get("properties") or {}).get("name") or f.get("id"),
                    "coordinates": (f.get("geometry") or {}).get("coordinates") or [],
                }
                for f in intersections
            ],
            "buildingZoneMappings": [
                {
                    "buildingId": f.get("id"),
                    "name": (f.get("properties") or {}).get("name") or f.get("id"),
                }
                for f in buildings
            ],
        }

    def resolve_entity(
        self, entity_id: str, study_area_id: Optional[str] = None
    ) -> SpatialEntityResolution:
        """
        Resolves an entity identifier to its PostGIS coordinates, SUMO equivalent ID,
        and spatial attributes. Handles both URN and short-form IDs, scoped to study_area_id.
        """
        norm_id = entity_id.strip()
        if study_area_id is not None and self._is_custom_study_area(study_area_id):
            custom = self._load_custom_study_area(study_area_id.strip())
            for feat in custom["features"]:
                props = feat.get("properties") or {}
                candidates = {
                    str(feat.get("id") or ""),
                    str(props.get("id") or ""),
                    str(props.get("sumoEdgeId") or ""),
                    str(props.get("sumoJunctionId") or ""),
                    str(props.get("name") or ""),
                }
                if norm_id in candidates:
                    layer = self._infer_custom_layer(feat)
                    etype = (
                        "RoadSegment"
                        if layer == "roads"
                        else "Intersection"
                        if layer == "intersections"
                        else "SignalHead"
                        if layer == "signals"
                        else "BuildingZone"
                        if layer == "buildings"
                        else str(props.get("entityType") or "SpatialAsset")
                    )
                    coords = (feat.get("geometry") or {}).get("coordinates")
                    return SpatialEntityResolution(
                        entityId=str(feat.get("id") or norm_id),
                        entityType=etype,
                        spatialFound=True,
                        sumoEquivalentId=props.get("sumoEdgeId") or props.get("sumoJunctionId"),
                        coordinates=coords if isinstance(coords, list) and coords and isinstance(coords[0], (int, float, list)) else None,
                        properties={**props, "studyAreaId": custom["studyAreaId"]},
                    )
            return SpatialEntityResolution(
                entityId=entity_id,
                entityType="Unknown",
                spatialFound=False,
                sumoEquivalentId=None,
                coordinates=None,
                properties={"studyAreaId": custom["studyAreaId"]},
            )

        cat = self.catalog

        # Check Road Segments
        for seg in cat.roadSegmentMappings:
            if norm_id in (seg.segmentId, seg.sumoEdgeId) or norm_id.endswith(seg.sumoEdgeId):
                return SpatialEntityResolution(
                    entityId=seg.segmentId,
                    entityType="RoadSegment",
                    spatialFound=True,
                    sumoEquivalentId=seg.sumoEdgeId,
                    coordinates=seg.coordinates,
                    properties={
                        "name": seg.name,
                        "direction": seg.direction,
                        "lengthMeters": seg.lengthMeters,
                        "laneCount": seg.laneCount,
                        "speedLimitKmh": seg.speedLimitKmh,
                        "osmHighway": seg.osmHighway,
                        "lanes": [l.model_dump() for l in seg.lanes],
                    },
                )

        # Check Intersections
        for inter in cat.intersectionMappings:
            if norm_id in (inter.intersectionId, inter.sumoJunctionId) or norm_id.endswith(inter.sumoJunctionId):
                return SpatialEntityResolution(
                    entityId=inter.intersectionId,
                    entityType="Intersection",
                    spatialFound=True,
                    sumoEquivalentId=inter.sumoJunctionId,
                    coordinates=inter.coordinates,
                    properties={
                        "name": inter.name,
                        "controlType": inter.controlType,
                        "cycleTimeSec": inter.cycleTimeSec,
                        "phasesCount": inter.phasesCount,
                        "approachEdges": inter.approachEdges,
                        "departureEdges": inter.departureEdges,
                        "tlsProgramId": inter.tlsProgramId,
                    },
                )

        # Check Buildings
        phoenix_aliases = {
            "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            "urn:ngsi-ld:BuildingZone:PUNE:BLD-PHOENIX-01",
            "urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01",
            "BLD-PHOENIX-01",
            "PHOENIX-01",
        }
        for bld in cat.buildingZoneMappings:
            bld_short = bld.buildingId.split(":")[-1]
            matches = False
            if norm_id == bld.buildingId or norm_id == bld_short:
                matches = True
            elif "PHOENIX" in bld.buildingId.upper() or "PHOENIX" in bld.name.upper():
                if norm_id in phoenix_aliases or "PHOENIX" in norm_id.upper():
                    matches = True

            if matches:
                return SpatialEntityResolution(
                    entityId=bld.buildingId,
                    entityType="BuildingZone",
                    spatialFound=True,
                    sumoEquivalentId=None,
                    coordinates=bld.centroid,
                    properties={
                        "name": bld.name,
                        "category": bld.category,
                        "grossFloorAreaSqm": bld.grossFloorAreaSqm,
                        "contractDemandKw": bld.contractDemandKw,
                        "heightMeters": bld.heightMeters,
                        "buildingLevels": bld.buildingLevels,
                        "modelFidelityLevel": bld.modelFidelityLevel,
                        "footprintPolygon": bld.footprintPolygon,
                    },
                )

        # Check Sensors
        for sns in cat.sensorMappings:
            if norm_id in (sns.sensorId, sns.name) or (sns.sumoEdgeId and norm_id.endswith(sns.sumoEdgeId)):
                return SpatialEntityResolution(
                    entityId=sns.sensorId,
                    entityType="Sensor",
                    spatialFound=True,
                    sumoEquivalentId=sns.sumoEdgeId,
                    coordinates=sns.coordinates,
                    properties={
                        "name": sns.name,
                        "segmentId": sns.segmentId,
                        "sensorType": sns.sensorType,
                        "direction": sns.direction,
                        "elevationMeters": sns.elevationMeters,
                    },
                )

        # Not found
        return SpatialEntityResolution(
            entityId=entity_id,
            entityType="Unknown",
            spatialFound=False,
            sumoEquivalentId=None,
            coordinates=None,
            properties={},
        )

    def get_corridor_3d_geojson(self, study_area_id: Optional[str] = None) -> Dict[str, Any]:
        """
        Produces a consolidated 3D GeoJSON FeatureCollection optimized for 2D/3D canvas ingestion.
        Supports registered custom study areas as well as the default reference corridor.
        """
        if study_area_id is not None and self._is_custom_study_area(study_area_id):
            custom = self._load_custom_study_area(study_area_id.strip())
            return {
                "type": "FeatureCollection",
                "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
                "metadata": {
                    "registryVersion": "1.0.0-custom",
                    "totalFeatures": len(custom["features"]),
                    "studyArea": custom["studyAreaId"],
                    "name": custom["name"],
                },
                "features": custom["features"],
            }

        features: List[Dict[str, Any]] = []
        cat = self.catalog

        # 1. Study Area Polygon
        features.append({
            "type": "Feature",
            "id": cat.studyAreaId,
            "geometry": {
                "type": "Polygon",
                "coordinates": [cat.boundaryCoordinates],
            },
            "properties": {
                "layer": "study_area",
                "entityType": "StudyArea",
                "name": cat.name,
                "crs": cat.crs,
            },
        })

        # 2. Buildings (Polygons with 3D extrusion heights)
        for bld in cat.buildingZoneMappings:
            features.append({
                "type": "Feature",
                "id": bld.buildingId,
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [bld.footprintPolygon],
                },
                "properties": {
                    "layer": "buildings",
                    "entityType": "BuildingZone",
                    "name": bld.name,
                    "category": getattr(bld, "category", "COMMERCIAL_RETAIL"),
                    "heightMeters": bld.heightMeters,
                    "buildingLevels": bld.buildingLevels,
                    "modelFidelityLevel": bld.modelFidelityLevel,
                    "colorTint": bld.colorTint,
                    "roofType": bld.roofType,
                    "grossFloorAreaSqm": bld.grossFloorAreaSqm,
                    "contractDemandKw": bld.contractDemandKw,
                },
            })

        # 3. Road Segments (LineStrings with lane counts & direction)
        for seg in cat.roadSegmentMappings:
            features.append({
                "type": "Feature",
                "id": seg.segmentId,
                "geometry": {
                    "type": "LineString",
                    "coordinates": seg.coordinates,
                },
                "properties": {
                    "layer": "roads",
                    "entityType": "RoadSegment",
                    "sumoEdgeId": seg.sumoEdgeId,
                    "name": seg.name,
                    "direction": seg.direction,
                    "laneCount": seg.laneCount,
                    "lengthMeters": seg.lengthMeters,
                    "speedLimitKmh": seg.speedLimitKmh,
                    "osmHighway": seg.osmHighway,
                    "lanes": [l.model_dump() for l in seg.lanes],
                },
            })

        # 4. Intersections (Points with junction control metadata)
        for inter in cat.intersectionMappings:
            features.append({
                "type": "Feature",
                "id": inter.intersectionId,
                "geometry": {
                    "type": "Point",
                    "coordinates": inter.coordinates,
                },
                "properties": {
                    "layer": "intersections",
                    "entityType": "Intersection",
                    "sumoJunctionId": inter.sumoJunctionId,
                    "name": inter.name,
                    "controlType": inter.controlType,
                    "cycleTimeSec": inter.cycleTimeSec,
                    "phasesCount": inter.phasesCount,
                    "tlsProgramId": inter.tlsProgramId,
                },
            })

        # 5. Signal Controllers & Signal Heads (Points at stop lines with azimuth)
        for tsc in cat.signalControllers:
            for sg in tsc.signalGroups:
                features.append({
                    "type": "Feature",
                    "id": f"{tsc.controllerId}:{sg.groupId}",
                    "geometry": {
                        "type": "Point",
                        "coordinates": sg.stopLineCoordinate,
                    },
                    "properties": {
                        "layer": "signals",
                        "entityType": "SignalHead",
                        "controllerId": tsc.controllerId,
                        "intersectionId": tsc.intersectionId,
                        "groupId": sg.groupId,
                        "name": sg.name,
                        "approachEdge": sg.approachEdge,
                        "headingDegrees": sg.headingDegrees,
                        "sumoLinks": sg.sumoLinks,
                        "greenDurationSec": sg.greenDurationSec,
                        "yellowDurationSec": sg.yellowDurationSec,
                    },
                })

        # 6. Sensors (Points with elevation & metric)
        for sns in cat.sensorMappings:
            features.append({
                "type": "Feature",
                "id": sns.sensorId,
                "geometry": {
                    "type": "Point",
                    "coordinates": sns.coordinates,
                },
                "properties": {
                    "layer": "sensors",
                    "entityType": "Sensor",
                    "name": sns.name,
                    "sensorType": sns.sensorType,
                    "segmentId": sns.segmentId,
                    "sumoEdgeId": sns.sumoEdgeId,
                    "direction": sns.direction,
                    "elevationMeters": sns.elevationMeters,
                    "samplingIntervalSec": sns.samplingIntervalSec,
                },
            })

        # 7. Urban Tree Canopies (Points with canopy diameter & height)
        for tree in getattr(cat, "urbanTreeMappings", []) or []:
            features.append({
                "type": "Feature",
                "id": tree.get("treeId", "TREE-01"),
                "geometry": {
                    "type": "Point",
                    "coordinates": tree.get("coordinates", [73.918, 18.561]),
                },
                "properties": {
                    "layer": "trees",
                    "entityType": "UrbanTreeCanopy",
                    "species": tree.get("species", "Gulmohar / Neem"),
                    "heightMeters": tree.get("heightMeters", 7.5),
                    "canopyDiameterMeters": tree.get("canopyDiameterMeters", 5.5),
                    "trunkHeightMeters": tree.get("trunkHeightMeters", 2.5),
                    "isFlowering": tree.get("isFlowering", False),
                    "locationSide": tree.get("locationSide", "SIDEWALK"),
                },
            })

        # 8. Secondary & Connector Streets (LineStrings with highway types)
        for st in getattr(cat, "secondaryStreetMappings", []) or []:
            features.append({
                "type": "Feature",
                "id": st.get("streetId", "SEC-01"),
                "geometry": {
                    "type": "LineString",
                    "coordinates": st.get("coordinates", []),
                },
                "properties": {
                    "layer": "secondary_streets",
                    "entityType": "SecondaryStreet",
                    "name": st.get("name", "Connector"),
                    "highwayType": st.get("highwayType", "residential"),
                },
            })

        return {
            "type": "FeatureCollection",
            "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
            "metadata": {
                "registryVersion": cat.registryVersion,
                "totalFeatures": len(features),
                "corridorLengthKm": 1.8,
                "studyArea": cat.studyAreaId,
            },
            "features": features,
        }

    def get_layer_geojson(self, layer: str, study_area_id: Optional[str] = None) -> Dict[str, Any]:
        """Filters the 3D GeoJSON package by specific layer and optional study area."""
        full_collection = self.get_corridor_3d_geojson(study_area_id=study_area_id)
        target_layer = layer.lower().strip()
        filtered = [
            f for f in full_collection["features"]
            if (f.get("properties") or {}).get("layer", "").lower() == target_layer
        ]
        return {
            "type": "FeatureCollection",
            "crs": full_collection["crs"],
            "metadata": {
                "layer": target_layer,
                "count": len(filtered),
                "studyArea": (full_collection.get("metadata") or {}).get("studyArea"),
            },
            "features": filtered,
        }


# Global singleton instance and canonical module alias
spatial_service = SpatialRegistryService()
spatial_registry_service = spatial_service
