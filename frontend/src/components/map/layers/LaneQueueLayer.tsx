import type { GeoJSONSource as MapboxGeoJSONSource, Map as MapboxMap } from 'mapbox-gl';
import { EntityCurrentState, RoadSegmentAsset } from '../../../types/twin';

export const LANE_QUEUE_SOURCE_ID = 'lane-queue-extrusion-source';
export const LANE_QUEUE_GLOW_LAYER_ID = 'lane-queue-glow';
export const LANE_QUEUE_EXTRUSION_LAYER_ID = 'lane-queue-extrusion';
export const LANE_QUEUE_OUTLINE_LAYER_ID = 'lane-queue-outline';

export function gradeQueueColorByVc(vcRatio: number): string {
  if (vcRatio >= 0.85) return '#F43F5E'; // Rose: Severe Queue Spillback Risk
  if (vcRatio >= 0.60) return '#F59E0B'; // Amber: Dense Platoon
  return '#06B6D4'; // Cyan: Free Flow
}

/**
 * Scales extruded 3D lane queue prism height subtly to vehicle/curb scale (1.8m to 8.0m)
 * rather than tall multi-story walls so road geometry, markings, and buildings stay clear.
 */
export function scaleQueueExtrusionHeight(queueMeters: number): number {
  return Math.min(8.0, Math.max(1.8, Number((queueMeters * 0.05).toFixed(2))));
}

function approxMetersBetween(a: [number, number], b: [number, number]): number {
  const latMidRad = ((a[1] + b[1]) * 0.5 * Math.PI) / 180;
  const dx = (b[0] - a[0]) * 111320 * Math.cos(latMidRad);
  const dy = (b[1] - a[1]) * 110540;
  return Math.hypot(dx, dy);
}

/**
 * Slices a downstream window [startDistM, endDistM] backwards from the last vertex
 * of a multi-vertex road polyline so the queue ribbon follows road curvature cleanly.
 */
export function sliceTailPolylineWindow(
  coords: [number, number][],
  queueMeters: number,
  stoplinePullbackM: number = 10
): [number, number][] | null {
  if (!coords || coords.length < 2) return null;

  let totalLenM = 0;
  const segLens: number[] = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const segM = approxMetersBetween(coords[i], coords[i + 1]);
    segLens.push(segM);
    totalLenM += segM;
  }
  if (totalLenM < 8) return null;

  const endBackM = Math.min(stoplinePullbackM, totalLenM * 0.12);
  const clampedQueueM = Math.min(totalLenM - endBackM - 2, Math.max(12, queueMeters));
  const startBackM = endBackM + clampedQueueM;

  // Collect points walking backwards from downstream vertex coords[coords.length - 1]
  const reversedPoints: [number, number][] = [];
  let accumBack = 0;

  for (let i = coords.length - 1; i > 0; i--) {
    const pHead = coords[i];
    const pTail = coords[i - 1];
    const segM = segLens[i - 1];
    const segStartBack = accumBack;
    const segEndBack = accumBack + segM;

    if (segM > 0.01) {
      if (segStartBack <= endBackM && endBackM <= segEndBack) {
        const t = (endBackM - segStartBack) / segM;
        reversedPoints.push([
          pHead[0] + (pTail[0] - pHead[0]) * t,
          pHead[1] + (pTail[1] - pHead[1]) * t,
        ]);
      }

      if (pTail && segEndBack > endBackM && segEndBack < startBackM) {
        reversedPoints.push([pTail[0], pTail[1]]);
      }

      if (segStartBack <= startBackM && startBackM <= segEndBack) {
        const t = (startBackM - segStartBack) / segM;
        reversedPoints.push([
          pHead[0] + (pTail[0] - pHead[0]) * t,
          pHead[1] + (pTail[1] - pHead[1]) * t,
        ]);
        break;
      }
    }
    accumBack = segEndBack;
  }

  if (reversedPoints.length < 2) return null;
  return reversedPoints.reverse();
}

function buildCurvedRibbonPolygon(
  tailPolyline: [number, number][],
  halfWidthDeg: number = 0.000022
): number[][][] | null {
  if (tailPolyline.length < 2) return null;

  const leftEdge: [number, number][] = [];
  const rightEdge: [number, number][] = [];

  for (let i = 0; i < tailPolyline.length; i++) {
    const prev = tailPolyline[Math.max(0, i - 1)];
    const next = tailPolyline[Math.min(tailPolyline.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const segLen = Math.hypot(dx, dy) || 1e-6;
    const nx = -dy / segLen;
    const ny = dx / segLen;
    // Slight LHD lane-side offset without drifting off carriageway
    const shift = halfWidthDeg * 0.35;
    const cur = tailPolyline[i];
    leftEdge.push([cur[0] + nx * (shift + halfWidthDeg), cur[1] + ny * (shift + halfWidthDeg)]);
    rightEdge.push([cur[0] + nx * (shift - halfWidthDeg), cur[1] + ny * (shift - halfWidthDeg)]);
  }

  const ring: number[][] = [
    ...leftEdge,
    ...rightEdge.reverse(),
    leftEdge[0],
  ];
  return [ring];
}

export function deriveSeverityRatio(
  seg: RoadSegmentAsset,
  metrics: EntityCurrentState['metrics'] | undefined
): number {
  if (!metrics) return 0.4;
  if (typeof metrics.vehicleFlowPerHour === 'number' && Number.isFinite(metrics.vehicleFlowPerHour)) {
    const capacity = Math.max(600, (seg.lanes || 2) * 1800);
    return metrics.vehicleFlowPerHour / capacity;
  }

  const rawCi = metrics.congestionIndex;
  const normalizedCi =
    typeof rawCi === 'number' && Number.isFinite(rawCi)
      ? rawCi > 1
        ? rawCi / 100
        : rawCi
      : null;

  const avgSpeed = metrics.averageSpeedKmh;
  if (typeof avgSpeed === 'number' && Number.isFinite(avgSpeed)) {
    const speedSeverity = avgSpeed < 20 ? 0.9 : avgSpeed < 35 ? 0.72 : 0.42;
    return normalizedCi !== null ? Math.max(speedSeverity, normalizedCi) : speedSeverity;
  }

  return normalizedCi !== null ? normalizedCi : 0.4;
}

export function buildLaneQueueExtrusionGeoJson(
  roadSegments: RoadSegmentAsset[],
  liveStates: Record<string, EntityCurrentState>
): GeoJSON.FeatureCollection<GeoJSON.Polygon> {
  const features: GeoJSON.Feature<GeoJSON.Polygon>[] = [];

  roadSegments.forEach((seg) => {
    const metrics = liveStates[seg.id]?.metrics;
    const qMeters = metrics?.queueLengthMeters;
    if (typeof qMeters !== 'number' || !Number.isFinite(qMeters) || qMeters <= 0) {
      return;
    }

    const derivedVc = deriveSeverityRatio(seg, metrics);
    const tail = sliceTailPolylineWindow(seg.coordinates, qMeters);
    if (!tail) return;
    const ring = buildCurvedRibbonPolygon(tail);
    if (!ring) return;

    features.push({
      type: 'Feature',
      id: `queue-${seg.id}`,
      properties: {
        segmentId: seg.id,
        name: seg.name,
        queueMeters: Number(qMeters.toFixed(1)),
        vcRatio: Number(derivedVc.toFixed(2)),
        height: scaleQueueExtrusionHeight(qMeters),
        base_height: 0.25,
        color: gradeQueueColorByVc(derivedVc),
      },
      geometry: {
        type: 'Polygon',
        coordinates: ring,
      },
    });
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}

export function syncLaneQueueLayer(
  currentMap: MapboxMap,
  roadSegments: RoadSegmentAsset[],
  liveStates: Record<string, EntityCurrentState>,
  visible: boolean
): void {
  const geoJson = buildLaneQueueExtrusionGeoJson(roadSegments, liveStates);

  if (!currentMap.getSource(LANE_QUEUE_SOURCE_ID)) {
    currentMap.addSource(LANE_QUEUE_SOURCE_ID, {
      type: 'geojson',
      data: geoJson as any,
    });

    const beforeLayer = currentMap.getLayer('intersection-stoplines-casing')
      ? 'intersection-stoplines-casing'
      : undefined;

    currentMap.addLayer(
      {
        id: LANE_QUEUE_GLOW_LAYER_ID,
        type: 'fill',
        source: LANE_QUEUE_SOURCE_ID,
        layout: {
          visibility: visible ? 'visible' : 'none',
        },
        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': 0.24,
        },
      },
      beforeLayer
    );

    currentMap.addLayer(
      {
        id: LANE_QUEUE_OUTLINE_LAYER_ID,
        type: 'line',
        source: LANE_QUEUE_SOURCE_ID,
        layout: {
          visibility: visible ? 'visible' : 'none',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 1.5,
          'line-opacity': 0.88,
        },
      },
      beforeLayer
    );

    currentMap.addLayer(
      {
        id: LANE_QUEUE_EXTRUSION_LAYER_ID,
        type: 'fill-extrusion',
        source: LANE_QUEUE_SOURCE_ID,
        layout: {
          visibility: visible ? 'visible' : 'none',
        },
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': ['get', 'base_height'],
          'fill-extrusion-opacity': 0.65,
        },
      },
      beforeLayer
    );
  } else {
    (currentMap.getSource(LANE_QUEUE_SOURCE_ID) as MapboxGeoJSONSource).setData(geoJson as any);
    const vis = visible ? 'visible' : 'none';
    [LANE_QUEUE_GLOW_LAYER_ID, LANE_QUEUE_OUTLINE_LAYER_ID, LANE_QUEUE_EXTRUSION_LAYER_ID].forEach(
      (layerId) => {
        if (currentMap.getLayer(layerId)) {
          currentMap.setLayoutProperty(layerId, 'visibility', vis);
        }
      }
    );
  }
}
