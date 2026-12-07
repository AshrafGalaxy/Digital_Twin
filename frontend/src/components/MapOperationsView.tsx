import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  GeoJSONSource as MapboxGeoJSONSource,
  Map as MapboxMap,
  MapLayerMouseEvent as MapboxMapLayerMouseEvent,
  Marker as MapboxMarker
} from 'mapbox-gl';
import { Map, Globe, TableProperties, Satellite, Compass, Zap, RotateCcw, Radio, Layers, Bus, ChevronDown, AlertTriangle } from 'lucide-react';

type MapboxModule = typeof import('mapbox-gl')['default'];
import {
  EntityCurrentState,
  IntersectionAsset,
  RoadSegmentAsset,
  SourceMode,
  SPaTState,
  StudyAreaTopology,
  TransitStopStatus,
} from '../types/twin';
import { ProvenanceBadge } from './ProvenanceBadge';
import { WebGLRecoveryOverlay } from './common/WebGLRecoveryOverlay';
import { attachWebGLContextListeners } from '../utils/webglRecovery';
import { fetchCorridor3DGeoJson } from '../services/spatialApi';
import { fetchIntersectionSPaT, fetchTransitStops } from '../services/api';
import { Corridor3DFeatureCollection } from '../types/spatial';
import { syncSignalHeadMarkers } from './map/layers/SignalHeadLayer';
import { syncLaneQueueLayer } from './map/layers/LaneQueueLayer';
import { syncTransitStopCrowdOverlay } from './map/layers/TransitStopCrowdLayer';
import { extractStudyAreaMapEntities } from '../utils/studyAreaGeoJson';

export function filterVerifiedBuildingFeatures(
  features: any[] = [],
  allowCustomOsmPolygons = false
): any[] {
  return features.filter((f) => {
    if (f?.properties?.layer !== 'buildings') return false;
    if (f?.id?.includes('BLD-METRO-') || f?.properties?.category === 'TRANSIT_INFRASTRUCTURE') {
      return false;
    }
    const geomType = f?.geometry?.type;
    const ring =
      geomType === 'Polygon'
        ? f?.geometry?.coordinates?.[0]
        : geomType === 'MultiPolygon'
        ? f?.geometry?.coordinates?.[0]?.[0]
        : null;
    if (!Array.isArray(ring)) return false;
    // Allow valid closed OSM polygons (4+ vertices) for custom imported study areas;
    // preserve strict (> 6 vertices) filter on Reference Pilot to drop coarse synthetic boxes.
    const minVertices = allowCustomOsmPolygons ? 4 : 7;
    return ring.length >= minVertices;
  });
}

interface MapOperationsViewProps {
  studyAreaGeoJson: any;
  activeStudyArea?: StudyAreaTopology | null;
  focusCenter?: [number, number] | null;
  onResetStudyArea?: () => void;
  roadSegments: RoadSegmentAsset[];
  intersections: IntersectionAsset[];
  liveStates: Record<string, EntityCurrentState>;
  sourceMode?: SourceMode;
  liveTransitUpdates?: Record<
    string,
    {
      waitingPassengers: number;
      crowdDensityPaxM2: number;
      surgeRisk: string;
      surgeAlertActive: boolean;
      alertCode?: string | null;
      observedAt: string;
      sourceMode: SourceMode;
    }
  >;
  liveSpatUpdates?: Record<string, { data: SPaTState; fetchedAtMs: number }>;
  streamState?: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  selectedEntity?: RoadSegmentAsset | IntersectionAsset | null;
  compareEntity?: RoadSegmentAsset | null;
  currentTheme?: 'light' | 'dark';
  isTableView?: boolean;
  onToggleTableView?: (isTable: boolean) => void;
  on3DModeChange?: (is3D: boolean) => void;
  onSelectEntity: (entity: RoadSegmentAsset | IntersectionAsset) => void;
  onSelectCompareEntity?: (entity: RoadSegmentAsset | null) => void;
}

// Stopline geometry for signalized intersection approaches (Surveyed Ground Truth, Indian LHD)
const STOPLINES_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    {
      type: 'Feature' as const,
      id: 'stopline-vn-eb',
      properties: { id: 'stopline-vn-eb', name: 'Westbound Chowk EB Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.91814, 18.56070],
          [73.91816, 18.56084]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'stopline-vn-wb',
      properties: { id: 'stopline-vn-wb', name: 'Westbound Chowk WB Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.91834, 18.56096],
          [73.91836, 18.56110]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'stopline-vn-nb',
      properties: { id: 'stopline-vn-nb', name: 'Westbound Approach Leg Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.91865, 18.56082],
          [73.91874, 18.56082]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'stopline-sn-eb',
      properties: { id: 'stopline-sn-eb', name: 'Eastbound Chowk EB Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92776, 18.56260],
          [73.92780, 18.56274]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'stopline-sn-wb',
      properties: { id: 'stopline-sn-wb', name: 'Eastbound Chowk WB Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92800, 18.56286],
          [73.92804, 18.56300]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'stopline-sn-nb',
      properties: { id: 'stopline-sn-nb', name: 'Eastbound Approach Leg Stopline' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92784, 18.56255],
          [73.92794, 18.56255]
        ]
      }
    }
  ]
};

// Intersection Yellow Box Junction Polygons (Do Not Block Chowk)
const JUNCTION_BOXES_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    {
      type: 'Feature' as const,
      id: 'box-vn',
      properties: { id: 'box-vn', name: 'Westbound Chowk Yellow Box Junction' },
      geometry: {
        type: 'Polygon' as const,
        coordinates: [
          [
            [73.91816, 18.56070],
            [73.91834, 18.56070],
            [73.91834, 18.56110],
            [73.91816, 18.56110],
            [73.91816, 18.56070]
          ]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'box-sn',
      properties: { id: 'box-sn', name: 'Eastbound Chowk Yellow Box Junction' },
      geometry: {
        type: 'Polygon' as const,
        coordinates: [
          [
            [73.92778, 18.56260],
            [73.92802, 18.56260],
            [73.92802, 18.56300],
            [73.92778, 18.56300],
            [73.92778, 18.56260]
          ]
        ]
      }
    }
  ]
};

// Pedestrian Zebra Crossing Markings across Intersection Approach Legs (IRC:35 High-Fidelity)
const ZEBRA_CROSSINGS_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    {
      type: 'Feature' as const,
      id: 'zebra-vn-w',
      properties: { id: 'zebra-vn-w', name: 'Westbound Chowk West Pedestrian Crossing' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.91812, 18.56068],
          [73.91812, 18.56112]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'zebra-vn-e',
      properties: { id: 'zebra-vn-e', name: 'Westbound Chowk East Pedestrian Crossing' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.91838, 18.56068],
          [73.91838, 18.56112]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'zebra-sn-w',
      properties: { id: 'zebra-sn-w', name: 'Eastbound Chowk West Pedestrian Crossing' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92774, 18.56258],
          [73.92774, 18.56302]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'zebra-sn-e',
      properties: { id: 'zebra-sn-e', name: 'Eastbound Chowk East Pedestrian Crossing' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92806, 18.56258],
          [73.92806, 18.56302]
        ]
      }
    },
    {
      type: 'Feature' as const,
      id: 'zebra-sn-s',
      properties: { id: 'zebra-sn-s', name: 'Eastbound Chowk South Pedestrian Crossing' },
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [73.92778, 18.56258],
          [73.92802, 18.56258]
        ]
      }
    }
  ]
};

// Generates an offscreen directional chevron arrow for roadway traffic flow markers
const createFlowArrowImage = (): ImageData | null => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 24;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, 24, 24);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(8, 5);
  ctx.lineTo(16, 12);
  ctx.lineTo(8, 19);
  ctx.stroke();
  return ctx.getImageData(0, 0, 24, 24);
};

const computeGeoJsonBounds = (geojson: any): [[number, number], [number, number]] | null => {
  if (!geojson) return null;
  const coords: Array<[number, number]> = [];
  const pushCoord = (c: any) => {
    if (Array.isArray(c) && c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
      coords.push([c[0], c[1]]);
    }
  };
  const walkGeom = (geom: any) => {
    if (!geom) return;
    if (geom.type === 'Point') pushCoord(geom.coordinates);
    else if (geom.type === 'LineString' || geom.type === 'MultiPoint') geom.coordinates?.forEach(pushCoord);
    else if (geom.type === 'Polygon' || geom.type === 'MultiLineString') geom.coordinates?.forEach((ring: any) => ring?.forEach(pushCoord));
    else if (geom.type === 'MultiPolygon') geom.coordinates?.forEach((poly: any) => poly?.forEach((ring: any) => ring?.forEach(pushCoord)));
  };
  if (geojson.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    geojson.features.forEach((f: any) => walkGeom(f?.geometry));
  } else if (geojson.type === 'Feature') {
    walkGeom(geojson.geometry);
  } else {
    walkGeom(geojson);
  }
  if (coords.length === 0) return null;
  let minLng = coords[0][0];
  let maxLng = coords[0][0];
  let minLat = coords[0][1];
  let maxLat = coords[0][1];
  coords.forEach(([lng, lat]) => {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  });
  if (maxLng - minLng < 0.004) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - 0.004;
    maxLng = mid + 0.004;
  }
  if (maxLat - minLat < 0.004) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - 0.004;
    maxLat = mid + 0.004;
  }
  return [[minLng, minLat], [maxLng, maxLat]];
};

export const MapOperationsView: React.FC<MapOperationsViewProps> = ({
  studyAreaGeoJson,
  activeStudyArea = null,
  focusCenter,
  onResetStudyArea,
  roadSegments,
  intersections,
  liveStates,
  liveTransitUpdates,
  liveSpatUpdates,
  streamState,
  selectedEntity,
  compareEntity,
  currentTheme = 'dark',
  isTableView: isTableViewProp,
  onToggleTableView,
  on3DModeChange,
  onSelectEntity,
  onSelectCompareEntity
}) => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<MapboxMap | null>(null);
  const mapboxRef = useRef<MapboxModule | null>(null);
  const markersRef = useRef<MapboxMarker[]>([]);
  const signalHeadMarkersRef = useRef(
    new globalThis.Map<string, { marker: MapboxMarker; el: HTMLDivElement }>()
  );
  const transitMarkersRef = useRef(
    new globalThis.Map<string, { marker: MapboxMarker; el: HTMLDivElement }>()
  );
  const [showSignalHeads, setShowSignalHeads] = useState<boolean>(true);
  const [showLaneQueues, setShowLaneQueues] = useState<boolean>(true);
  const [showTransitStops, setShowTransitStops] = useState<boolean>(true);
  const [spatStates, setSpatStates] = useState<Record<string, { data: SPaTState; fetchedAtMs: number }>>({});
  const [transitStops, setTransitStops] = useState<TransitStopStatus[]>([]);
  const [spatTick, setSpatTick] = useState<number>(0);
  const [is3DMode, setIs3DMode] = useState<boolean>(false);
  const [basemapMode, setBasemapMode] = useState<'satellite' | 'streets'>('streets');
  const [isLayersOpen, setIsLayersOpen] = useState<boolean>(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [styleRevision, setStyleRevision] = useState<number>(0);
  const [mapLoaded, setMapLoaded] = useState<boolean>(false);
  const [mapboxFallbackReason, setMapboxFallbackReason] = useState<string | null>(null);
  const [webglContextLost, setWebglContextLost] = useState<boolean>(false);
  const [mapRebuildNonce, setMapRebuildNonce] = useState<number>(0);
  const wasCustomPreviewRef = useRef<boolean>(false);
  const savedCameraRef = useRef<{
    center: [number, number];
    zoom: number;
    pitch: number;
    bearing: number;
  } | null>(null);
  const [corridorGeoJson, setCorridorGeoJson] = useState<Corridor3DFeatureCollection | null>(null);
  const isCustomPreview = Boolean(activeStudyArea);
  const customAssets = useMemo(() => extractStudyAreaMapEntities(activeStudyArea), [activeStudyArea]);
  const activeRoadSegments = isCustomPreview ? customAssets.roadSegments : roadSegments;
  const activeIntersections = isCustomPreview ? customAssets.intersections : intersections;
  const activeCorridorGeoJson = isCustomPreview ? customAssets.corridorGeoJson : corridorGeoJson;
  const activeTransitStops = isCustomPreview ? customAssets.transitStops : transitStops;
  const activeRoadSegmentsRef = useRef<RoadSegmentAsset[]>(activeRoadSegments);
  activeRoadSegmentsRef.current = activeRoadSegments;
  const [internalTableView, setInternalTableView] = useState<boolean>(false);
  const [hoveredBuilding, setHoveredBuilding] = useState<{
    name: string;
    category: string;
    height: number;
    levels: number;
    demandKw?: number;
    areaSqm?: number;
  } | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);

  const isTableView = isTableViewProp !== undefined ? isTableViewProp : internalTableView;
  const handleToggleTableView = (val: boolean) => {
    setInternalTableView(val);
    if (onToggleTableView) onToggleTableView(val);
  };

  useEffect(() => {
    if (!isLayersOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setIsLayersOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsLayersOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isLayersOpen]);

  // Fetch Spatial Corridor 3D GeoJSON for secondary streets and spatial layers
  useEffect(() => {
    fetchCorridor3DGeoJson()
      .then(data => setCorridorGeoJson(data))
      .catch(err => console.warn('Could not load corridor 3D GeoJSON for 2D map:', err));
  }, []);

  // Mapbox Vector Styles Map
  const MAPBOX_STYLES: Record<string, string> = {
    dark: 'mapbox://styles/mapbox/dark-v11',
    satellite: 'mapbox://styles/mapbox/satellite-streets-v12',
    streets: 'mapbox://styles/mapbox/navigation-day-v1'
  };

  // Initialize Mapbox GL JS Vector Map after first paint so initial shell/LCP renders unblocked
  useEffect(() => {
    if (!mapContainer.current || map.current) return;

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;
    let detachWebGLListeners: (() => void) | null = null;
    let activeMap: MapboxMap | null = null;

    const initMapbox = async () => {
      try {
        const [mapboxModule] = await Promise.all([
          import('mapbox-gl'),
          import('mapbox-gl/dist/mapbox-gl.css')
        ]);
        if (cancelled || !mapContainer.current || map.current) return;

        const mapboxgl = mapboxModule.default;
        mapboxRef.current = mapboxgl;

        const token = (import.meta as any).env?.VITE_MAPBOX_TOKEN || '';
        mapboxgl.accessToken = token;

        const openFallbackStyle =
          currentTheme === 'light'
            ? 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json'
            : 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

        if (!token) {
          setMapboxFallbackReason('Mapbox token not configured; rendering with open fallback vector basemap.');
        } else {
          setMapboxFallbackReason(null);
        }

        const initialStyle = !token
          ? openFallbackStyle
          : basemapMode === 'satellite'
          ? MAPBOX_STYLES.satellite
          : currentTheme === 'dark'
          ? MAPBOX_STYLES.dark
          : MAPBOX_STYLES.streets;
        const savedCam = savedCameraRef.current;
        const hasExternalFocus = Boolean(activeStudyArea || focusCenter);
        const derivedBounds = hasExternalFocus ? computeGeoJsonBounds(studyAreaGeoJson) : null;
        const fallbackCenter: [number, number] = derivedBounds
          ? [
              (derivedBounds[0][0] + derivedBounds[1][0]) / 2,
              (derivedBounds[0][1] + derivedBounds[1][1]) / 2
            ]
          : [73.9220, 18.5615];

        const newMap = new mapboxgl.Map({
          container: mapContainer.current,
          style: initialStyle,
          center: focusCenter ?? (hasExternalFocus ? fallbackCenter : savedCam?.center ?? [73.9220, 18.5615]),
          zoom: hasExternalFocus ? 14.0 : (savedCam?.zoom ?? 15.0),
          pitch: hasExternalFocus ? 20 : (savedCam?.pitch ?? 36),
          bearing: hasExternalFocus ? 0 : (savedCam?.bearing ?? -10),
          maxZoom: 20,
          minZoom: hasExternalFocus ? 2.0 : 13.0,
          maxBounds: hasExternalFocus
            ? undefined
            : [
                [73.890, 18.535],
                [73.955, 18.585]
              ],
          attributionControl: false
        });

        activeMap = newMap;

        newMap.on('load', () => {
          if (cancelled) return;
          setWebglContextLost(false);
          setMapLoaded(true);
        });

        newMap.on('error', (e) => {
          // Graceful fallback if token is invalid or tile/style load fails
          const errStatus = (e?.error as any)?.status;
          if (e?.error && (errStatus === 401 || errStatus === 403 || !token)) {
            console.warn('Mapbox authorization/load failed, falling back to open vector style:', e.error);
            setMapboxFallbackReason(
              'Mapbox basemap authorization/load failed; switched to open fallback vector style.'
            );
            newMap.setStyle(openFallbackStyle);
          }
        });

        newMap.addControl(new mapboxgl.NavigationControl({ showCompass: true }), 'bottom-right');
        newMap.addControl(new mapboxgl.AttributionControl({ compact: true }), 'bottom-right');

        let canvasEl: HTMLCanvasElement | null = null;
        try {
          canvasEl = newMap.getCanvas();
        } catch {
          canvasEl = null;
        }

        detachWebGLListeners = attachWebGLContextListeners(canvasEl, {
          onLost: () => {
            try {
              const c = newMap.getCenter();
              savedCameraRef.current = {
                center: [c.lng, c.lat],
                zoom: newMap.getZoom(),
                pitch: newMap.getPitch(),
                bearing: newMap.getBearing()
              };
            } catch {
              // Keep existing saved camera if canvas query fails during GPU reset
            }
            setMapLoaded(false);
            setWebglContextLost(true);
          },
          onRestored: () => {
            setWebglContextLost(false);
            setMapRebuildNonce((prev) => prev + 1);
          }
        });

        map.current = newMap;
      } catch (err) {
        console.error('[MapOperationsView] Failed to initialize Mapbox GL:', err);
      }
    };

    rafId = window.requestAnimationFrame(() => {
      timerId = window.setTimeout(() => {
        void initMapbox();
      }, 0);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      if (detachWebGLListeners) {
        detachWebGLListeners();
      }
      markersRef.current.forEach(m => m.remove());
      markersRef.current = [];
      signalHeadMarkersRef.current.forEach(({ marker }) => marker.remove());
      signalHeadMarkersRef.current.clear();
      transitMarkersRef.current.forEach(({ marker }) => marker.remove());
      transitMarkersRef.current.clear();
      if (activeMap) {
        activeMap.remove();
      }
      map.current = null;
      setMapLoaded(false);
    };
  }, [mapRebuildNonce]);

  const handleManualMapRebuild = () => {
    setWebglContextLost(false);
    setMapRebuildNonce((prev) => prev + 1);
  };

  // Dynamically update Mapbox style when switching between Satellite and Streets (following global theme)
  useEffect(() => {
    const currentMap = map.current;
    if (!currentMap || !mapLoaded) return;

    const targetStyle =
      basemapMode === 'satellite'
        ? MAPBOX_STYLES.satellite
        : currentTheme === 'dark'
        ? MAPBOX_STYLES.dark
        : MAPBOX_STYLES.streets;
    currentMap.setStyle(targetStyle);

    const handleStyleData = () => {
      if (currentMap.isStyleLoaded()) {
        currentMap.off('styledata', handleStyleData);
        setStyleRevision(prev => prev + 1);
      }
    };
    currentMap.on('styledata', handleStyleData);

    return () => {
      currentMap.off('styledata', handleStyleData);
    };
  }, [basemapMode, currentTheme, mapLoaded]);

  // Dynamically synchronize overlay paint colors with current visual theme
  useEffect(() => {
    const currentMap = map.current;
    if (!currentMap) return;

    const applyTheme = () => {
      if (!currentMap.isStyleLoaded()) {
        currentMap.once('styledata', applyTheme);
        return;
      }
      if (currentMap.getLayer('study-area-line')) {
        currentMap.setPaintProperty('study-area-line', 'line-color', currentTheme === 'light' ? '#006B6F' : '#388BFD');
      }
      if (currentMap.getLayer('study-area-fill')) {
        currentMap.setPaintProperty('study-area-fill', 'fill-color', currentTheme === 'light' ? '#006B6F' : '#1F6FEB');
        currentMap.setPaintProperty('study-area-fill', 'fill-opacity', currentTheme === 'light' ? 0.08 : 0.04);
      }
    };

    if (currentMap.isStyleLoaded()) {
      applyTheme();
    } else {
      currentMap.once('styledata', applyTheme);
    }

    return () => {
      currentMap.off('styledata', applyTheme);
    };
  }, [currentTheme]);

  // Poll SPaT signal phase states & smooth 1Hz local countdown progression (TASK-09)
  useEffect(() => {
    if (isTableView || isCustomPreview || activeIntersections.length === 0) return;
    let isMounted = true;

    const loadAllSpat = async () => {
      const results = await Promise.allSettled(
        activeIntersections.map((ix) => fetchIntersectionSPaT(ix.id))
      );
      if (!isMounted) return;
      const nowMs = Date.now();
      setSpatStates((prev) => {
        const next = { ...prev };
        results.forEach((res, idx) => {
          if (res.status === 'fulfilled' && res.value) {
            next[activeIntersections[idx].id] = { data: res.value, fetchedAtMs: nowMs };
          }
        });
        return next;
      });
    };

    void loadAllSpat();
    // WebSocket stream pushes SPAT_PHASE_CHANGED live; only poll REST as a fallback when WS is not connected.
    const pollId = streamState !== 'connected'
      ? window.setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          void loadAllSpat();
        }, 10000)
      : null;
    const tickId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setSpatTick((t) => (t + 1) % 10000);
    }, 1000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadAllSpat();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      isMounted = false;
      if (pollId !== null) window.clearInterval(pollId);
      window.clearInterval(tickId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [activeIntersections, isCustomPreview, isTableView, streamState]);

  // Poll Transit Stop crowd density telemetry (TASK-06 & TASK-09)
  useEffect(() => {
    if (isTableView || isCustomPreview) return;
    let isMounted = true;

    const loadTransitStops = async () => {
      try {
        const data = await fetchTransitStops(activeStudyArea?.studyAreaId || null);
        if (isMounted && Array.isArray(data?.stops)) {
          setTransitStops(data.stops);
        }
      } catch {
        // Keep last valid state cleanly on transient network failures
      }
    };

    void loadTransitStops();
    const pollIntervalMs = streamState === 'connected' ? 30000 : 15000;
    const transitPollId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadTransitStops();
    }, pollIntervalMs);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadTransitStops();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      isMounted = false;
      window.clearInterval(transitPollId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [activeStudyArea?.studyAreaId, isTableView, isCustomPreview, streamState]);

  // Apply live WebSocket SPaT pushes immediately without waiting for poll cycle
  useEffect(() => {
    if (!liveSpatUpdates || Object.keys(liveSpatUpdates).length === 0) return;
    setSpatStates((prev) => ({ ...prev, ...liveSpatUpdates }));
  }, [liveSpatUpdates]);

  // Merge live WebSocket TRANSIT_STOP_UPDATED frames into transit stop markers immediately
  useEffect(() => {
    if (!liveTransitUpdates || Object.keys(liveTransitUpdates).length === 0) return;
    setTransitStops((prev) =>
      prev.map((stop) => {
        const update = liveTransitUpdates[stop.stopId];
        if (!update) return stop;
        return {
          ...stop,
          waitingPassengers: update.waitingPassengers,
          crowdDensityPaxM2: update.crowdDensityPaxM2,
          surgeRisk: update.surgeRisk,
          surgeAlertActive: update.surgeAlertActive,
          alertCode: update.alertCode ?? null,
          observedAt: update.observedAt,
          provenance: {
            ...stop.provenance,
            sourceMode: update.sourceMode,
          },
        };
      })
    );
  }, [liveTransitUpdates]);

  // Render Study Area, Assets, and 3D Extrusions when data is ready
  useEffect(() => {
    const currentMap = map.current;
    if (!currentMap) return;

    const onMapLoad = () => {
      if (!currentMap.isStyleLoaded()) {
        currentMap.once('styledata', onMapLoad);
        return;
      }

      // 0. Register directional flow arrow image if not already present
      if (!currentMap.hasImage('flow-arrow')) {
        const arrowImg = createFlowArrowImage();
        if (arrowImg) {
          currentMap.addImage('flow-arrow', arrowImg);
        }
      }

      // 0. Holographic Diorama Inverse Mask (Darkens extraneous geography, spotlighting strictly the 1.8km active Nagar Road twin corridor)
      const CORRIDOR_INVERSE_MASK_GEOJSON = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Corridor Mask' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                // Outer ring spanning the entire globe within valid Web Mercator latitudes (-85 to +85)
                [
                  [-180.0, -85.0],
                  [180.0, -85.0],
                  [180.0, 85.0],
                  [-180.0, 85.0],
                  [-180.0, -85.0]
                ],
                // Inner cutout exposing strictly the active 1.8km Nagar Road corridor
                [
                  [73.909, 18.555],
                  [73.934, 18.555],
                  [73.934, 18.5675],
                  [73.909, 18.5675],
                  [73.909, 18.555]
                ]
              ]
            }
          }
        ]
      };

      const inverseMaskData = isCustomPreview
        ? customAssets.inverseMaskGeoJson
        : CORRIDOR_INVERSE_MASK_GEOJSON;

      if (!currentMap.getSource('corridor-inverse-mask')) {
        currentMap.addSource('corridor-inverse-mask', {
          type: 'geojson',
          data: inverseMaskData as any
        });

        currentMap.addLayer({
          id: 'corridor-perimeter-glow',
          type: 'line',
          source: 'corridor-inverse-mask',
          layout: {
            visibility: 'visible'
          },
          paint: {
            'line-color': '#06B6D4',
            'line-width': 2.5,
            'line-blur': 1.5,
            'line-opacity': 0.95
          }
        });
      } else {
        (currentMap.getSource('corridor-inverse-mask') as MapboxGeoJSONSource).setData(inverseMaskData as any);
        if (currentMap.getLayer('corridor-perimeter-glow')) {
          currentMap.setLayoutProperty('corridor-perimeter-glow', 'visibility', 'visible');
        }
      }

      // 1. Add Study Area Boundary / Imported Topology Source and Layers
      if (studyAreaGeoJson && !currentMap.getSource('study-area')) {
        currentMap.addSource('study-area', {
          type: 'geojson',
          data: studyAreaGeoJson
        });

        currentMap.addLayer({
          id: 'study-area-fill',
          type: 'fill',
          source: 'study-area',
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: {
            'fill-color': '#1F6FEB',
            'fill-opacity': 0.08
          }
        });

        currentMap.addLayer({
          id: 'study-area-line',
          type: 'line',
          source: 'study-area',
          filter: ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'MultiLineString']],
          paint: {
            'line-color': currentTheme === 'light' ? '#006B6F' : '#38BDF8',
            'line-width': 3.5,
            'line-opacity': 0.92
          }
        });

        currentMap.addLayer({
          id: 'study-area-points',
          type: 'circle',
          source: 'study-area',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-radius': 7,
            'circle-color': '#10B981',
            'circle-stroke-color': '#FFFFFF',
            'circle-stroke-width': 2
          }
        });

        currentMap.addLayer({
          id: 'study-area-point-labels',
          type: 'symbol',
          source: 'study-area',
          filter: ['==', ['geometry-type'], 'Point'],
          layout: {
            'text-field': ['coalesce', ['get', 'name'], ['get', 'id'], 'Node'],
            'text-size': 12,
            'text-offset': [0, 1.35],
            'text-anchor': 'top'
          },
          paint: {
            'text-color': currentTheme === 'light' ? '#0F172A' : '#F8FAFC',
            'text-halo-color': currentTheme === 'light' ? '#FFFFFF' : '#09090B',
            'text-halo-width': 1.5
          }
        });
      } else if (studyAreaGeoJson && currentMap.getSource('study-area')) {
        (currentMap.getSource('study-area') as mapboxgl.GeoJSONSource).setData(studyAreaGeoJson);
      }

      const hideRedundantRawLines = isCustomPreview && activeRoadSegments.length > 0;
      const hideRedundantRawPoints = isCustomPreview && activeIntersections.length > 0;
      if (currentMap.getLayer('study-area-line')) {
        currentMap.setLayoutProperty('study-area-line', 'visibility', hideRedundantRawLines ? 'none' : 'visible');
      }
      if (currentMap.getLayer('study-area-points')) {
        currentMap.setLayoutProperty('study-area-points', 'visibility', hideRedundantRawPoints ? 'none' : 'visible');
      }
      if (currentMap.getLayer('study-area-point-labels')) {
        currentMap.setLayoutProperty('study-area-point-labels', 'visibility', hideRedundantRawPoints ? 'none' : 'visible');
      }

      // 1.5 Add Secondary Streets (Contextual urban street grid)
      const secFeatures = (activeCorridorGeoJson?.features || []).filter(
        (f: any) => f.properties?.layer === 'secondary_streets'
      );
      if (!currentMap.getSource('secondary-streets')) {
        currentMap.addSource('secondary-streets', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: secFeatures
          } as any
        });

        currentMap.addLayer({
          id: 'secondary-streets-layer',
          type: 'line',
          source: 'secondary-streets',
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': currentTheme === 'light' ? '#64748B' : '#475569',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, 1.5,
              14, 2.5,
              16, 4.0
            ],
            'line-opacity': 0.68
          }
        });
      } else {
        (currentMap.getSource('secondary-streets') as MapboxGeoJSONSource).setData({
          type: 'FeatureCollection',
          features: secFeatures
        } as any);
        if (currentMap.getLayer('secondary-streets-layer')) {
          currentMap.setLayoutProperty('secondary-streets-layer', 'visibility', 'visible');
        }
      }

      // 2. Add Road Segments (Navigation-Grade Dual-Carriageway Ribbons)
      const segmentsGeoJson = {
        type: 'FeatureCollection',
        features: activeRoadSegments.map(seg => {
          const state = liveStates[seg.id];
          const speed = state?.metrics?.averageSpeedKmh;
          const queueMeters = state?.metrics?.queueLengthMeters;
          const storageMeters = state?.metrics?.approachStorageMeters;
          const spillback = typeof queueMeters === 'number'
            && typeof storageMeters === 'number'
            && queueMeters > storageMeters;
          let color = isCustomPreview
            ? (currentTheme === 'light' ? '#0284C7' : '#38BDF8')
            : '#6E7681';
          if (typeof speed === 'number') {
            if (spillback || speed < 20) color = '#F85149'; // Red: spillback or speed under 20 km/h
            else if (speed < 35) color = '#D29922'; // Amber: Moderate (20-35 km/h)
            else color = '#3FB950'; // Green: Normal (>35 km/h)
          }

          const isSelected = selectedEntity?.id === seg.id;
          const isCompare = compareEntity?.id === seg.id;
          let casingColor = 'transparent';
          if (isSelected) {
            casingColor = '#2F81F7';
          } else if (isCompare) {
            casingColor = '#D29922';
          }

          return {
            type: 'Feature',
            id: seg.id,
            properties: {
              ...seg,
              color,
              speed,
              queueMeters: queueMeters ?? null,
              spillback,
              isSelected,
              isCompare,
              casingColor
            },
            geometry: {
              type: 'LineString',
              coordinates: seg.coordinates
            }
          };
        })
      };

      if (!currentMap.getSource('road-segments')) {
        currentMap.addSource('road-segments', {
          type: 'geojson',
          data: segmentsGeoJson as any
        });

        // Layer 1: Dark asphalt roadway base (Calibrated to 10.5m physical scale, zero median bleed)
        currentMap.addLayer({
          id: 'road-segments-asphalt',
          type: 'line',
          source: 'road-segments',
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': '#161B22',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, 3.5,
              14, 6.5,
              16, 10.5,
              18, 15.5
            ],
            'line-opacity': 0.95
          }
        });

        // Layer 2: Selection & Compare highlight halo casing
        currentMap.addLayer({
          id: 'road-segments-casing',
          type: 'line',
          source: 'road-segments',
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': ['get', 'casingColor'],
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, ['case', ['get', 'isSelected'], 5.5, ['get', 'isCompare'], 5.0, 0],
              14, ['case', ['get', 'isSelected'], 9.5, ['get', 'isCompare'], 9.0, 0],
              16, ['case', ['get', 'isSelected'], 14.5, ['get', 'isCompare'], 14.0, 0],
              18, ['case', ['get', 'isSelected'], 20.0, ['get', 'isCompare'], 19.0, 0]
            ],
            'line-opacity': 0.95
          }
        });

        // Layer 3: Navigation velocity traffic ribbon fill
        currentMap.addLayer({
          id: 'road-segments-fill',
          type: 'line',
          source: 'road-segments',
          layout: {
            'line-cap': 'round',
            'line-join': 'round'
          },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, 2.5,
              14, 4.8,
              16, 8.0,
              18, 12.0
            ],
            'line-opacity': 1.0
          }
        });

        // Layer 4A: Left Dashed Lane Divider (Separating Lane 0 Curbside from Lane 1 Through)
        currentMap.addLayer({
          id: 'road-segments-divider-left',
          type: 'line',
          source: 'road-segments',
          layout: {
            'line-cap': 'butt',
            'line-join': 'round'
          },
          paint: {
            'line-color': 'rgba(255, 255, 255, 0.45)',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, 0.5,
              14, 0.8,
              16, 1.2,
              18, 1.6
            ],
            'line-offset': [
              'interpolate', ['linear'], ['zoom'],
              12, -0.8,
              14, -1.5,
              16, -2.4,
              18, -3.6
            ],
            'line-dasharray': [4, 4]
          }
        });

        // Layer 4B: Right Dashed Lane Divider (Separating Lane 1 Through from Lane 2 Median)
        currentMap.addLayer({
          id: 'road-segments-divider-right',
          type: 'line',
          source: 'road-segments',
          layout: {
            'line-cap': 'butt',
            'line-join': 'round'
          },
          paint: {
            'line-color': 'rgba(255, 255, 255, 0.45)',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              12, 0.5,
              14, 0.8,
              16, 1.2,
              18, 1.6
            ],
            'line-offset': [
              'interpolate', ['linear'], ['zoom'],
              12, 0.8,
              14, 1.5,
              16, 2.4,
              18, 3.6
            ],
            'line-dasharray': [4, 4]
          }
        });

        // Layer 5: Directional chevron flow indicators centered cleanly within the through-lane
        currentMap.addLayer({
          id: 'road-segments-flow-arrows',
          type: 'symbol',
          source: 'road-segments',
          layout: {
            'symbol-placement': 'line',
            'symbol-spacing': 110,
            'icon-image': 'flow-arrow',
            'icon-size': [
              'interpolate', ['linear'], ['zoom'],
              12, 0.35,
              14, 0.5,
              16, 0.7,
              18, 0.85
            ],
            'icon-rotation-alignment': 'map',
            'icon-keep-upright': false,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
          }
        });

        const handleRoadClick = (e: MapboxMapLayerMouseEvent) => {
          if (!e.features || !e.features[0]) return;
          const clickedId = e.features[0].id;
          const found = activeRoadSegmentsRef.current.find(s => s.id === clickedId);
          if (!found) return;

          // If Shift is pressed while another road segment is active, set comparison target
          if (e.originalEvent.shiftKey && onSelectCompareEntity && selectedEntity && 'speedLimitKmh' in selectedEntity && selectedEntity.id !== found.id) {
            onSelectCompareEntity(found);
          } else {
            onSelectEntity(found);
          }
        };

        currentMap.on('click', 'road-segments-fill', handleRoadClick);
        currentMap.on('click', 'road-segments-asphalt', handleRoadClick);

        currentMap.on('mouseenter', 'road-segments-fill', () => {
          currentMap.getCanvas().style.cursor = 'pointer';
        });
        currentMap.on('mouseleave', 'road-segments-fill', () => {
          currentMap.getCanvas().style.cursor = '';
        });
      } else {
        (currentMap.getSource('road-segments') as MapboxGeoJSONSource).setData(segmentsGeoJson as any);
      }

      // 3. Add Intersection Approach Stoplines (Parameterized per Study Area)
      const activeStoplinesData = isCustomPreview
        ? customAssets.stoplinesGeoJson
        : STOPLINES_GEOJSON;

      if (!currentMap.getSource('intersection-stoplines')) {
        currentMap.addSource('intersection-stoplines', {
          type: 'geojson',
          data: activeStoplinesData as any
        });

        currentMap.addLayer({
          id: 'intersection-stoplines-casing',
          type: 'line',
          source: 'intersection-stoplines',
          paint: {
            'line-color': '#0D1117',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              13, 3,
              15, 5,
              17, 7
            ]
          }
        });

        currentMap.addLayer({
          id: 'intersection-stoplines-bar',
          type: 'line',
          source: 'intersection-stoplines',
          layout: {
            'line-cap': 'square'
          },
          paint: {
            'line-color': '#FFFFFF',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              13, 2,
              15, 3.5,
              17, 5
            ],
            'line-opacity': 0.95
          }
        });
      } else {
        (currentMap.getSource('intersection-stoplines') as MapboxGeoJSONSource).setData(
          activeStoplinesData as any
        );
      }

      // 3B. Add Yellow Box Junctions and Zebra Crossings (IRC:35 Navigation Grade)
      const activeJunctionBoxesData = isCustomPreview
        ? customAssets.junctionBoxesGeoJson
        : JUNCTION_BOXES_GEOJSON;

      if (!currentMap.getSource('junction-boxes')) {
        currentMap.addSource('junction-boxes', {
          type: 'geojson',
          data: activeJunctionBoxesData as any
        });

        currentMap.addLayer({
          id: 'junction-boxes-fill',
          type: 'fill',
          source: 'junction-boxes',
          paint: {
            'fill-color': '#F59E0B',
            'fill-opacity': 0.12
          }
        });

        currentMap.addLayer({
          id: 'junction-boxes-outline',
          type: 'line',
          source: 'junction-boxes',
          paint: {
            'line-color': '#F59E0B',
            'line-width': 2.0,
            'line-opacity': 0.85
          }
        });
      } else {
        (currentMap.getSource('junction-boxes') as MapboxGeoJSONSource).setData(activeJunctionBoxesData as any);
      }

      const activeZebraData = isCustomPreview
        ? customAssets.zebraCrossingsGeoJson
        : ZEBRA_CROSSINGS_GEOJSON;

      if (!currentMap.getSource('zebra-crossings')) {
        currentMap.addSource('zebra-crossings', {
          type: 'geojson',
          data: activeZebraData as any
        });

        currentMap.addLayer({
          id: 'zebra-crossings-stripes',
          type: 'line',
          source: 'zebra-crossings',
          paint: {
            'line-color': '#FFFFFF',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              13, 3.5,
              15, 5.5,
              17, 8.5
            ],
            'line-dasharray': [0.8, 0.8],
            'line-opacity': 0.95
          }
        });
      } else {
        (currentMap.getSource('zebra-crossings') as MapboxGeoJSONSource).setData(
          activeZebraData as any
        );
      }

      // 4. Add Verified 2D & 3D Building Layers (Real OSM Footprints Only)
      const bldFeatures = filterVerifiedBuildingFeatures(activeCorridorGeoJson?.features, isCustomPreview);
      const categoryColorMap: Record<string, { fill: string; border: string }> = {
        COMMERCIAL_RETAIL: { fill: '#0284C7', border: '#38BDF8' },
        COMMERCIAL_IT: { fill: '#2563EB', border: '#60A5FA' },
        COMMERCIAL_OFFICE: { fill: '#2563EB', border: '#60A5FA' },
        CORPORATE_HQ: { fill: '#2563EB', border: '#60A5FA' },
        HOSPITALITY_HOTEL: { fill: '#D97706', border: '#FBBF24' },
        RESIDENTIAL_COMPLEX: { fill: '#059669', border: '#34D399' },
        CIVIC_EDUCATION: { fill: '#7C3AED', border: '#A78BFA' },
        HEALTHCARE: { fill: '#DC2626', border: '#F87171' },
        MIXED_USE: { fill: '#0D9488', border: '#2DD4BF' },
        TRANSIT_INFRASTRUCTURE: { fill: '#0891B2', border: '#22D3EE' },
      };

      const buildingsGeoJson = {
        type: 'FeatureCollection',
        features: bldFeatures.map(f => {
          const cat = f.properties?.category || 'COMMERCIAL_RETAIL';
          const colors = categoryColorMap[cat] || { fill: '#0284C7', border: '#38BDF8' };
          return {
            ...f,
            properties: {
              ...f.properties,
              color: colors.fill,
              borderColor: colors.border,
              height: f.properties?.heightMeters || 24,
              base_height: 0
            }
          };
        })
      };

      if (!currentMap.getSource('corridor-buildings-source')) {
        currentMap.addSource('corridor-buildings-source', {
          type: 'geojson',
          data: buildingsGeoJson as any
        });

        // 2D Building Footprint Fill
        currentMap.addLayer({
          id: 'corridor-buildings-2d-fill',
          type: 'fill',
          source: 'corridor-buildings-source',
          layout: {
            visibility: is3DMode ? 'none' : 'visible'
          },
          paint: {
            'fill-color': ['get', 'color'],
            'fill-opacity': 0.58
          }
        });

        // 2D Building Perimeter Outline
        currentMap.addLayer({
          id: 'corridor-buildings-2d-line',
          type: 'line',
          source: 'corridor-buildings-source',
          layout: {
            visibility: is3DMode ? 'none' : 'visible'
          },
          paint: {
            'line-color': ['get', 'borderColor'],
            'line-width': 1.5,
            'line-opacity': 0.9
          }
        });

        // 3D Building Extrusion (active in 3D pitch/isometric view)
        currentMap.addLayer({
          id: 'corridor-buildings-extrusion',
          type: 'fill-extrusion',
          source: 'corridor-buildings-source',
          layout: {
            visibility: is3DMode ? 'visible' : 'none'
          },
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-height': ['get', 'height'],
            'fill-extrusion-base': ['get', 'base_height'],
            'fill-extrusion-opacity': 0.88
          }
        });

        // Interactive Cursor Hover Tooltip for Buildings (2D + 3D)
        const handleBldEnter = (e: MapboxMapLayerMouseEvent) => {
          if (!e.features || !e.features[0]) return;
          const p = e.features[0].properties || {};
          setHoveredBuilding({
            name: p.name || 'Corridor Building',
            category: p.category || 'COMMERCIAL',
            height: p.heightMeters || p.height || 24,
            levels: p.buildingLevels || 6,
            demandKw: p.contractDemandKw,
            areaSqm: p.grossFloorAreaSqm
          });
          setHoverPos({ x: e.point.x, y: e.point.y });
          currentMap.getCanvas().style.cursor = 'pointer';
        };
        const handleBldLeave = () => {
          setHoveredBuilding(null);
          setHoverPos(null);
          currentMap.getCanvas().style.cursor = '';
        };
        currentMap.on('mousemove', 'corridor-buildings-2d-fill', handleBldEnter);
        currentMap.on('mouseleave', 'corridor-buildings-2d-fill', handleBldLeave);
        currentMap.on('mousemove', 'corridor-buildings-extrusion', handleBldEnter);
        currentMap.on('mouseleave', 'corridor-buildings-extrusion', handleBldLeave);

        // Native Mapbox Vector 3D Buildings context layer (Streets basemaps)
        if (currentMap.getSource('composite') && !currentMap.getLayer('mapbox-native-3d-buildings')) {
          currentMap.addLayer(
            {
              id: 'mapbox-native-3d-buildings',
              source: 'composite',
              'source-layer': 'building',
              filter: ['==', 'extrude', 'true'],
              type: 'fill-extrusion',
              minzoom: 14,
              layout: {
                visibility: is3DMode && basemapMode !== 'satellite' ? 'visible' : 'none'
              },
              paint: {
                'fill-extrusion-color': currentTheme === 'light' ? '#CBD5E1' : '#1E293B',
                'fill-extrusion-height': ['coalesce', ['get', 'height'], 12],
                'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
                'fill-extrusion-opacity': 0.55
              }
            },
            'corridor-buildings-extrusion'
          );
        }
      } else {
        (currentMap.getSource('corridor-buildings-source') as MapboxGeoJSONSource).setData(buildingsGeoJson as any);
        if (currentMap.getLayer('corridor-buildings-2d-fill')) {
          currentMap.setLayoutProperty('corridor-buildings-2d-fill', 'visibility', is3DMode ? 'none' : 'visible');
        }
        if (currentMap.getLayer('corridor-buildings-2d-line')) {
          currentMap.setLayoutProperty('corridor-buildings-2d-line', 'visibility', is3DMode ? 'none' : 'visible');
        }
        if (currentMap.getLayer('corridor-buildings-extrusion')) {
          currentMap.setLayoutProperty('corridor-buildings-extrusion', 'visibility', is3DMode ? 'visible' : 'none');
        }
        if (currentMap.getLayer('mapbox-native-3d-buildings')) {
          currentMap.setLayoutProperty(
            'mapbox-native-3d-buildings',
            'visibility',
            is3DMode && basemapMode !== 'satellite' ? 'visible' : 'none'
          );
          currentMap.setPaintProperty(
            'mapbox-native-3d-buildings',
            'fill-extrusion-color',
            currentTheme === 'light' ? '#CBD5E1' : '#1E293B'
          );
        }
      }

      // Keep all parameterized corridor roads, side-streets, stoplines, junction boxes, zebra crossings, and buildings active
      const sharedCorridorLayerIds = [
        'secondary-streets-layer',
        'road-segments-asphalt',
        'road-segments-casing',
        'road-segments-fill',
        'road-segments-divider-left',
        'road-segments-divider-right',
        'road-segments-flow-arrows',
        'intersection-stoplines-casing',
        'intersection-stoplines-bar',
        'zebra-crossings-stripes',
        'junction-boxes-fill',
        'junction-boxes-outline'
      ];
      sharedCorridorLayerIds.forEach((layerId) => {
        if (currentMap.getLayer(layerId)) {
          currentMap.setLayoutProperty(layerId, 'visibility', 'visible');
        }
      });
      if (currentMap.getLayer('corridor-buildings-2d-fill')) {
        currentMap.setLayoutProperty('corridor-buildings-2d-fill', 'visibility', is3DMode ? 'none' : 'visible');
      }
      if (currentMap.getLayer('corridor-buildings-2d-line')) {
        currentMap.setLayoutProperty('corridor-buildings-2d-line', 'visibility', is3DMode ? 'none' : 'visible');
      }
      if (currentMap.getLayer('corridor-buildings-extrusion')) {
        currentMap.setLayoutProperty('corridor-buildings-extrusion', 'visibility', is3DMode ? 'visible' : 'none');
      }

      // 5. Add Signalized Intersection Markers / Animated 3D Signal Heads (TASK-09)
      markersRef.current.forEach(m => m.remove());
      markersRef.current = [];
      const mapboxgl = mapboxRef.current;

      // Sync 3D Extruded Approach Lane Queue Layer
      syncLaneQueueLayer(currentMap, activeRoadSegments, liveStates, showLaneQueues);

      // Sync Transit Stop Crowd Density Overlay & Markers
      if (mapboxgl) {
        syncTransitStopCrowdOverlay(
          currentMap,
          mapboxgl,
          transitMarkersRef.current,
          activeTransitStops,
          showTransitStops
        );
      }

      if (!mapboxgl) {
        signalHeadMarkersRef.current.forEach(({ marker }) => marker.remove());
        signalHeadMarkersRef.current.clear();
        return;
      }

      if (showSignalHeads) {
        syncSignalHeadMarkers(
          currentMap,
          mapboxgl,
          signalHeadMarkersRef.current,
          activeIntersections,
          spatStates,
          selectedEntity?.id,
          true,
          onSelectEntity
        );
      } else {
        signalHeadMarkersRef.current.forEach(({ marker }) => marker.remove());
        signalHeadMarkersRef.current.clear();
        activeIntersections.forEach(ix => {
          const isSelected = selectedEntity?.id === ix.id;
          const el = document.createElement('div');
          el.className = `junction-marker-container ${isSelected ? 'selected' : ''}`;
          el.title = `${ix.name} (${ix.controlType}) - Click to inspect`;

          const pulse = document.createElement('div');
          pulse.className = 'junction-pulse-ring';
          el.appendChild(pulse);

          const beacon = document.createElement('div');
          beacon.className = 'junction-beacon';
          beacon.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="text-cyan-400"><rect width="14" height="20" x="5" y="2" rx="3"/><circle cx="12" cy="7" r="1.5" fill="#EF4444"/><circle cx="12" cy="12" r="1.5" fill="#F59E0B"/><circle cx="12" cy="17" r="1.5" fill="#10B981"/></svg>';
          el.appendChild(beacon);

          const label = document.createElement('div');
          label.className = 'junction-label-pill';
          label.title = `${ix.name} (${ix.controlType}) - Click to inspect`;

          const title = document.createElement('span');
          title.className = 'junction-title';
          const cleanName = ix.name.includes('(') ? ix.name.split('(')[0].trim() : ix.name;
          title.textContent = cleanName;
          title.title = ix.name;
          label.appendChild(title);

          const sub = document.createElement('span');
          sub.className = 'junction-subtitle';
          sub.textContent = `${ix.cycleTimeSec ? ix.cycleTimeSec + 's' : 'Signal'} - ${ix.controlType === 'SIGNALIZED' ? 'Adaptive' : ix.controlType}`;
          label.appendChild(sub);

          el.appendChild(label);

          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onSelectEntity(ix);
          });

          const marker = new mapboxgl.Marker({ element: el })
            .setLngLat(ix.coordinates)
            .addTo(currentMap);
          markersRef.current.push(marker);
        });
      }
    };

    if (!mapLoaded) return;
    onMapLoad();

    return () => {
      currentMap.off('styledata', onMapLoad);
    };
  }, [mapLoaded, styleRevision, studyAreaGeoJson, activeStudyArea, isCustomPreview, customAssets, activeRoadSegments, activeIntersections, activeCorridorGeoJson, activeTransitStops, liveStates, selectedEntity, compareEntity, onSelectEntity, onSelectCompareEntity, is3DMode, basemapMode, currentTheme, showSignalHeads, showLaneQueues, showTransitStops]);

  // Smoothly update SPaT signal head countdown rings & colors in place without rebuilding map layers
  useEffect(() => {
    const currentMap = map.current;
    const mapboxgl = mapboxRef.current;
    if (!currentMap || !mapLoaded || !mapboxgl || isTableView) return;
    syncSignalHeadMarkers(
      currentMap,
      mapboxgl,
      signalHeadMarkersRef.current,
      activeIntersections,
      spatStates,
      selectedEntity?.id,
      showSignalHeads,
      onSelectEntity
    );
  }, [mapLoaded, isTableView, activeIntersections, spatStates, spatTick, selectedEntity?.id, showSignalHeads, onSelectEntity]);

  useEffect(() => {
    const currentMap = map.current;
    if (!currentMap || !mapLoaded) return;

    const hasExternalFocus = Boolean(activeStudyArea || focusCenter);
    const bounds = hasExternalFocus ? computeGeoJsonBounds(studyAreaGeoJson) : null;
    if (typeof currentMap.setMaxBounds === 'function') {
      currentMap.setMaxBounds(
        (hasExternalFocus
          ? null
          : [
              [73.890, 18.535],
              [73.955, 18.585]
            ]) as any
      );
    }
    if (typeof currentMap.setMinZoom === 'function') {
      currentMap.setMinZoom(hasExternalFocus ? 2.0 : 13.0);
    }

    if (hasExternalFocus) {
      wasCustomPreviewRef.current = true;
      if (bounds && typeof currentMap.fitBounds === 'function') {
        currentMap.fitBounds(bounds, { padding: 80, maxZoom: 15.5, pitch: 20, duration: 900 });
      } else if (focusCenter && typeof currentMap.flyTo === 'function') {
        currentMap.flyTo({ center: focusCenter, zoom: 14.5, pitch: 20, bearing: 0, essential: true });
      }
    } else if (wasCustomPreviewRef.current) {
      wasCustomPreviewRef.current = false;
      if (typeof currentMap.flyTo === 'function') {
        currentMap.flyTo({ center: [73.9220, 18.5615], zoom: 15.0, pitch: 36, bearing: -10, essential: true });
      }
    }
  }, [mapLoaded, focusCenter, activeStudyArea, studyAreaGeoJson]);

  const setViewMode = (mode: '2d' | '3d' | 'table') => {
    if (mode === 'table') {
      handleToggleTableView(true);
    } else if (mode === '3d') {
      if (isTableView) handleToggleTableView(false);
      if (!is3DMode) {
        setIs3DMode(true);
        on3DModeChange?.(true);
      }
      if (map.current && typeof map.current.easeTo === 'function') {
        const curZoom = typeof map.current.getZoom === 'function' ? map.current.getZoom() : 15.0;
        map.current.easeTo({
          pitch: 58,
          bearing: -16,
          zoom: Math.max(curZoom, 15.6),
          duration: 750,
          essential: true,
        });
      }
    } else {
      // '2d'
      if (isTableView) handleToggleTableView(false);
      if (is3DMode) {
        setIs3DMode(false);
        on3DModeChange?.(false);
      }
      if (map.current && typeof map.current.easeTo === 'function') {
        map.current.easeTo({
          pitch: 0,
          bearing: 0,
          duration: 600,
          essential: true,
        });
      }
    }
  };

  return (
    <div className="map-view-wrapper" style={{ position: 'relative', width: '100%', height: '100%' }}>
      {activeStudyArea && !isTableView && (
        <div className="study-area-preview-banner" role="status">
          <span className="study-area-preview-badge">
            Imported Topology: {activeStudyArea.studyAreaId}
          </span>
          <span style={{ color: 'var(--color-text-secondary)', fontSize: '11px' }}>
            {activeStudyArea.intersectionsCount} nodes / {activeStudyArea.roadSegmentsCount} links
          </span>
          {onResetStudyArea && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ height: '26px', padding: '2px 10px', fontSize: '11px' }}
              onClick={onResetStudyArea}
            >
              <RotateCcw size={12} />
              <span>Reset to Reference Pilot</span>
            </button>
          )}
        </div>
      )}

      {/* Unified Mapbox 2D / 3D Corridor Canvas */}
      <div
        ref={mapContainer}
        className="maplibre-container"
        style={{
          width: '100%',
          height: '100%',
          display: isTableView ? 'none' : 'block'
        }}
        role="region"
        aria-label={is3DMode ? 'Interactive 3D Corridor Map Canvas' : 'Interactive 2D Corridor Map Canvas'}
      />

      {!mapLoaded && !isTableView && !webglContextLost && (
        <div className="map-canvas-placeholder" aria-live="polite">
          <Map size={22} />
          <span className="map-canvas-placeholder-title">Corridor Digital Twin Canvas</span>
          <span className="map-canvas-placeholder-sub">Initializing vector telemetry layers...</span>
        </div>
      )}

      {mapboxFallbackReason && !isTableView && !webglContextLost && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'absolute',
            top: activeStudyArea ? '52px' : '12px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            borderRadius: '9999px',
            backgroundColor: 'rgba(15, 23, 42, 0.88)',
            border: '1px solid rgba(245, 158, 11, 0.45)',
            color: '#FCD34D',
            fontSize: '11.5px',
            fontWeight: 500,
            boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
            maxWidth: '90vw'
          }}
        >
          <AlertTriangle size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>{mapboxFallbackReason}</span>
        </div>
      )}

      {webglContextLost && !isTableView && (
        <WebGLRecoveryOverlay
          viewLabel={is3DMode ? '3D Corridor Map' : '2D Corridor Map'}
          onRebuild={handleManualMapRebuild}
        />
      )}

      {/* Building Interactive Hover Tooltip Card */}
      {hoveredBuilding && hoverPos && !isTableView && (
        <div
          className="building-hover-card"
          style={{
            position: 'absolute',
            left: Math.min(hoverPos.x + 14, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 300),
            top: Math.max(10, hoverPos.y - 12),
            pointerEvents: 'none',
            zIndex: 40,
            backgroundColor: 'var(--bg-surface)',
            backdropFilter: 'blur(8px)',
            border: '1px solid var(--border-color)',
            borderRadius: '8px',
            padding: '10px 14px',
            boxShadow: 'var(--shadow-lg)',
            maxWidth: '280px',
            color: 'var(--text-main)'
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '13px', marginBottom: '4px', color: 'var(--text-main)' }}>
            {hoveredBuilding.name}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                textTransform: 'uppercase',
                padding: '2px 6px',
                borderRadius: '4px',
                backgroundColor: 'var(--color-primary-subtle)',
                color: 'var(--color-primary)'
              }}
            >
              {hoveredBuilding.category?.replace(/_/g, ' ')}
            </span>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              {hoveredBuilding.height}m ({hoveredBuilding.levels} floors)
            </span>
          </div>
          {hoveredBuilding.demandKw && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--color-warning)', fontWeight: 600 }}>
              <Zap size={11} aria-hidden="true" />
              <span>Sanctioned Demand: {hoveredBuilding.demandKw.toLocaleString()} kW</span>
            </div>
          )}
        </div>
      )}

      {/* Compact Corridor Presentation Bar & Layers Popover (Variant A) */}
      <div
        ref={toolbarRef}
        className={`map-operations-toolbar-anchor ${selectedEntity ? (compareEntity ? 'drawer-comparison-open' : 'drawer-open') : ''}`}
      >
        <div
          className="map-operations-toolbar"
          role="toolbar"
          aria-label="Corridor Map and Presentation Controls"
        >
          {/* Primary View Mode (2D Map / 3D Twin / Table View) */}
          <div className="toolbar-segmented-group" role="radiogroup" aria-label="Corridor View Mode">
            <button
              type="button"
              className={`toolbar-segmented-btn ${!isTableView && !is3DMode ? 'active' : ''}`}
              onClick={() => setViewMode('2d')}
              title="2D Map View"
              role="radio"
              aria-checked={!isTableView && !is3DMode}
            >
              <Map size={12} aria-hidden="true" />
              <span>2D Map</span>
            </button>
            <button
              type="button"
              className={`toolbar-segmented-btn ${!isTableView && is3DMode ? 'active' : ''}`}
              onClick={() => setViewMode('3d')}
              title="3D Digital Twin View"
              role="radio"
              aria-checked={!isTableView && is3DMode}
            >
              <Globe size={12} aria-hidden="true" />
              <span>3D Twin</span>
            </button>
            <button
              type="button"
              className={`toolbar-segmented-btn ${isTableView ? 'active' : ''}`}
              onClick={() => {
                setViewMode('table');
                setIsLayersOpen(false);
              }}
              title="Accessible Table View (WCAG 2.1 AA)"
              role="radio"
              aria-checked={isTableView}
            >
              <TableProperties size={12} aria-hidden="true" />
              <span>Table</span>
            </button>
          </div>

          <div className="toolbar-divider" aria-hidden="true" />

          {/* Unified Basemap & Overlays Popover Trigger */}
          <button
            type="button"
            className={`toolbar-segmented-btn toolbar-layers-trigger ${isLayersOpen ? 'open' : ''}`}
            onClick={() => setIsLayersOpen(prev => !prev)}
            aria-expanded={isLayersOpen}
            aria-haspopup="true"
            title="Basemap style and corridor overlay layers"
          >
            <Layers size={12} aria-hidden="true" />
            <span>Layers</span>
            <span className="toolbar-layers-count" aria-hidden="true">
              {[showSignalHeads, showLaneQueues, showTransitStops].filter(Boolean).length}
            </span>
            <ChevronDown size={11} className={`toolbar-layers-chevron ${isLayersOpen ? 'rotated' : ''}`} aria-hidden="true" />
          </button>
        </div>

        {isLayersOpen && (
          <div
            className="map-layers-popover"
            role="dialog"
            aria-label="Map Basemap and Overlay Layers"
          >
            <div className="map-layers-section">
              <span className="map-layers-heading">Basemap</span>
              <div className="map-basemap-grid" role="radiogroup" aria-label="Basemap Style">
                <button
                  type="button"
                  className={`map-basemap-option ${basemapMode === 'streets' && !isTableView ? 'active' : ''}`}
                  onClick={() => {
                    setBasemapMode('streets');
                    if (isTableView) handleToggleTableView(false);
                  }}
                  role="radio"
                  aria-checked={basemapMode === 'streets' && !isTableView}
                >
                  <Compass size={12} aria-hidden="true" />
                  <span>Streets</span>
                </button>
                <button
                  type="button"
                  className={`map-basemap-option ${basemapMode === 'satellite' && !isTableView ? 'active' : ''}`}
                  onClick={() => {
                    setBasemapMode('satellite');
                    if (isTableView) handleToggleTableView(false);
                  }}
                  role="radio"
                  aria-checked={basemapMode === 'satellite' && !isTableView}
                >
                  <Satellite size={12} aria-hidden="true" />
                  <span>Satellite</span>
                </button>
              </div>
            </div>

            <div className="map-layers-divider" />

            <div className="map-layers-section" role="group" aria-label="Corridor Spatial Overlay Layers">
              <span className="map-layers-heading">Overlays</span>
              <button
                type="button"
                className={`map-overlay-row ${showSignalHeads ? 'active' : ''}`}
                onClick={() => setShowSignalHeads(prev => !prev)}
                aria-pressed={showSignalHeads}
              >
                <span className="map-overlay-label">
                  <Radio size={12} aria-hidden="true" />
                  <span>Signal Heads</span>
                </span>
                <span className={`map-overlay-pill ${showSignalHeads ? 'on' : ''}`}>
                  {showSignalHeads ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                type="button"
                className={`map-overlay-row ${showLaneQueues ? 'active' : ''}`}
                onClick={() => setShowLaneQueues(prev => !prev)}
                aria-pressed={showLaneQueues}
              >
                <span className="map-overlay-label">
                  <Layers size={12} aria-hidden="true" />
                  <span>Lane Queues</span>
                </span>
                <span className={`map-overlay-pill ${showLaneQueues ? 'on' : ''}`}>
                  {showLaneQueues ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                type="button"
                className={`map-overlay-row ${showTransitStops ? 'active' : ''}`}
                onClick={() => setShowTransitStops(prev => !prev)}
                aria-pressed={showTransitStops}
              >
                <span className="map-overlay-label">
                  <Bus size={12} aria-hidden="true" />
                  <span>Transit Stops</span>
                </span>
                <span className={`map-overlay-pill ${showTransitStops ? 'on' : ''}`}>
                  {showTransitStops ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Accessible Synchronized Table View */}
      {isTableView && (
        <div className="accessible-map-table-view" role="region" aria-label="Synchronized Corridor Map Information Table">
          <div className="accessible-table-header">
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <TableProperties size={18} color="var(--color-primary, #2F81F7)" />
                <h2 className="accessible-table-title">Synchronized Corridor Telemetry & Asset Table</h2>
                <span className="provenance-badge badge-live" style={{ fontSize: '11px', height: '22px' }}>WCAG 2.1 AA</span>
              </div>
              <p className="accessible-table-caption">
                Screen-reader and keyboard accessible tabular alternative for spatial corridor map layers. Real-time telemetry, levels of service, and intersection controllers.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleToggleTableView(false)}
                style={{ height: '32px', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Map size={14} />
                <span>Return to Visual Map Canvas</span>
              </button>
            </div>
          </div>

          <h3 style={{ fontSize: '14px', fontWeight: 600, marginTop: '12px', marginBottom: '8px' }}>
            Road Segments ({activeRoadSegments.length})
          </h3>
          <div className="table-responsive">
            <table className="analytics-table" aria-label="Corridor Road Segments Telemetry">
              <thead>
                <tr>
                  <th scope="col">Segment Name & ID</th>
                  <th scope="col">Direction & Lanes</th>
                  <th scope="col">Speed Limit</th>
                  <th scope="col">Current Speed & LOS</th>
                  <th scope="col">15m Forecast</th>
                  <th scope="col">Source Mode</th>
                  <th scope="col">Freshness</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {activeRoadSegments.map(seg => {
                  const state = liveStates[seg.id];
                  const speed = state?.metrics?.averageSpeedKmh;
                  const queueMeters = state?.metrics?.queueLengthMeters;
                  const storageMeters = state?.metrics?.approachStorageMeters;
                  const spillback = typeof queueMeters === 'number'
                    && typeof storageMeters === 'number'
                    && queueMeters > storageMeters;
                  const hasSpeed = typeof speed === 'number';
                  const los = hasSpeed
                    ? (speed >= 42 ? 'A' : speed >= 38 ? 'B' : speed >= 32 ? 'C' : speed >= 25 ? 'D' : speed >= 18 ? 'E' : 'F')
                    : '-';
                  const mode = state?.sourceMode || 'SIMULATION';
                  return (
                    <tr key={seg.id} className={selectedEntity?.id === seg.id ? 'row-selected' : ''}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{seg.name}</div>
                        <code style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{seg.id}</code>
                      </td>
                      <td>
                        <span className="dir-tag">{seg.direction}</span> ({seg.lanes} lanes)
                      </td>
                      <td className="mono-cell">{seg.speedLimitKmh} km/h</td>
                      <td>
                        {hasSpeed ? (
                          <>
                            <span style={{ fontWeight: 700, color: spillback || speed < 20 ? '#EF4444' : speed < 35 ? '#F59E0B' : '#10B981' }}>
                              {speed.toFixed(1)} km/h
                            </span>{' '}
                            <span className={`los-badge los-${los.toLowerCase()}`}>LOS {los}</span>
                          </>
                        ) : (
                          <span className="font-mono text-muted" style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                            Awaiting
                          </span>
                        )}
                        {typeof queueMeters === 'number' && (
                          <div className="font-mono" style={{ fontSize: '12px', marginTop: '2px' }}>
                            {queueMeters.toFixed(0)} m{spillback ? ' spillback' : ''}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="font-mono">
                          {state?.metrics && (state.metrics as any).forecastSpeedKmh != null
                            ? `${(state.metrics as any).forecastSpeedKmh.toFixed(1)} km/h`
                            : '-'}
                        </span>
                      </td>
                      <td>
                        <ProvenanceBadge mode={mode} />
                      </td>
                      <td style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                        {state?.freshnessSeconds ? `${state.freshnessSeconds.toFixed(1)}s ago` : 'Real-time'}
                      </td>
                      <td>
                        <button
                          className="btn-select-sm"
                          onClick={() => {
                            onSelectEntity(seg);
                            handleToggleTableView(false);
                          }}
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <h3 style={{ fontSize: '14px', fontWeight: 600, marginTop: '20px', marginBottom: '8px' }}>
            Intersections & Critical Junctions ({activeIntersections.length})
          </h3>
          <div className="table-responsive">
            <table className="analytics-table" aria-label="Corridor Intersections">
              <thead>
                <tr>
                  <th scope="col">Junction Name & ID</th>
                  <th scope="col">Control Type</th>
                  <th scope="col">Cycle Time</th>
                  <th scope="col">Connected Segments</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {activeIntersections.map(ix => (
                  <tr key={ix.id} className={selectedEntity?.id === ix.id ? 'row-selected' : ''}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{ix.name}</div>
                      <code style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{ix.id}</code>
                    </td>
                    <td>{ix.controlType}</td>
                    <td className="mono-cell">{ix.cycleTimeSec}s</td>
                    <td style={{ fontSize: '12px' }}>
                      {(() => {
                        const rawSegs = ix.connectedSegments as string[] | string | undefined;
                        const rawIds = Array.isArray(rawSegs)
                          ? rawSegs
                          : typeof rawSegs === 'string'
                          ? rawSegs.split(',').map((s: string) => s.trim()).filter(Boolean)
                          : [];
                        if (rawIds.length === 0) return 'Arterial Network Approaches';
                        return rawIds
                          .map((segId: string) => {
                            const short = segId.split(':').pop() || segId;
                            const seg = activeRoadSegments.find((s) => s.id === segId || s.id.endsWith(`:${short}`));
                            return seg ? `${seg.name} (${short})` : short;
                          })
                          .join(', ');
                      })()}
                    </td>
                    <td>
                      <button
                        className="btn-select-sm"
                        onClick={() => {
                          onSelectEntity(ix);
                          handleToggleTableView(false);
                        }}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
