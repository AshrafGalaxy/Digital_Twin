import type { GeoJSONSource as MapboxGeoJSONSource, Map as MapboxMap, Marker as MapboxMarker } from 'mapbox-gl';
import { TransitStopStatus } from '../../../types/twin';

export type MapboxModuleRef = typeof import('mapbox-gl')['default'];

export const TRANSIT_CROWD_SOURCE_ID = 'transit-stop-crowd-source';
export const TRANSIT_CROWD_HALO_LAYER_ID = 'transit-stop-crowd-halo';
export const TRANSIT_CROWD_CORE_LAYER_ID = 'transit-stop-crowd-core';

export interface TransitCrowdVisualSpec {
  level: 'nominal' | 'elevated' | 'surge' | 'unavailable';
  color: string;
  haloColor: string;
  haloRadiusPx: number;
  isSurge: boolean;
  label: string;
}

export function classifyTransitCrowdVisual(
  densityPaxM2: number | null,
  surgeAlertActive?: boolean,
  apcAvailable = true
): TransitCrowdVisualSpec {
  if (!apcAvailable || densityPaxM2 === null || !Number.isFinite(densityPaxM2)) {
    return {
      level: 'unavailable',
      color: '#64748B',
      haloColor: 'rgba(100, 116, 139, 0.22)',
      haloRadiusPx: 12,
      isSurge: false,
      label: 'APC UNAVAILABLE',
    };
  }
  const isSurge = Boolean(surgeAlertActive) || densityPaxM2 > 2.5;
  if (isSurge) {
    return {
      level: 'surge',
      color: '#F59E0B',
      haloColor: 'rgba(244, 63, 94, 0.30)',
      haloRadiusPx: Math.min(30, 16 + Math.round(densityPaxM2 * 3.5)),
      isSurge: true,
      label: 'CROWD SURGE',
    };
  }
  if (densityPaxM2 >= 1.0) {
    return {
      level: 'elevated',
      color: '#F59E0B',
      haloColor: 'rgba(245, 158, 11, 0.24)',
      haloRadiusPx: 16,
      isSurge: false,
      label: 'ELEVATED',
    };
  }
  return {
    level: 'nominal',
    color: '#10B981',
    haloColor: 'rgba(16, 185, 129, 0.20)',
    haloRadiusPx: 13,
    isSurge: false,
    label: 'NOMINAL',
  };
}

export function buildTransitStopsCrowdGeoJson(
  stops: TransitStopStatus[]
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];

  stops.forEach((stop) => {
    if (
      typeof stop.longitude !== 'number' ||
      typeof stop.latitude !== 'number' ||
      (stop.longitude === 0 && stop.latitude === 0)
    ) {
      return;
    }
    const hasApc =
      stop.apcAvailable !== false &&
      typeof stop.crowdDensityPaxM2 === 'number' &&
      Number.isFinite(stop.crowdDensityPaxM2);
    const visual = classifyTransitCrowdVisual(stop.crowdDensityPaxM2, stop.surgeAlertActive, hasApc);
    features.push({
      type: 'Feature',
      id: `stop-${stop.stopId}`,
      properties: {
        stopId: stop.stopId,
        stopName: stop.stopName,
        waitingPassengers: stop.waitingPassengers,
        crowdDensityPaxM2: hasApc && stop.crowdDensityPaxM2 !== null ? Number(stop.crowdDensityPaxM2.toFixed(2)) : null,
        expectedDwellSec: stop.expectedDwellSec ?? null,
        color: visual.color,
        haloColor: visual.haloColor,
        haloRadius: visual.haloRadiusPx,
        isSurge: visual.isSurge,
      },
      geometry: {
        type: 'Point',
        coordinates: [stop.longitude, stop.latitude],
      },
    });
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}

/**
 * Updates inner transit bay badge elements strictly without touching Mapbox GL's
 * root `.mapboxgl-marker` classList so markers remain compact and geospatially locked.
 */
function updateTransitStopMarkerEl(hostEl: HTMLElement, stop: TransitStopStatus): void {
  const hasApc =
    stop.apcAvailable !== false &&
    typeof stop.crowdDensityPaxM2 === 'number' &&
    Number.isFinite(stop.crowdDensityPaxM2) &&
    typeof stop.waitingPassengers === 'number' &&
    Number.isFinite(stop.waitingPassengers);
  const visual = classifyTransitCrowdVisual(stop.crowdDensityPaxM2, stop.surgeAlertActive, hasApc);
  hostEl.classList.add('transit-crowd-host');
  hostEl.dataset.stopId = stop.stopId;
  hostEl.title = hasApc
    ? `${stop.stopName} | ${stop.waitingPassengers} waiting (${stop.crowdDensityPaxM2!.toFixed(2)} pax/m2, ${stop.provenance.sourceMode})`
    : `${stop.stopName} | APC crowd telemetry unavailable (${stop.provenance.sourceMode})`;

  const innerEl = hostEl.querySelector<HTMLElement>('[data-role="tc-root"]');
  if (innerEl) {
    innerEl.className = `transit-crowd-badge ${visual.isSurge ? 'is-surge' : 'is-normal'}`;
    innerEl.dataset.level = visual.level;
  }

  const countSpan = hostEl.querySelector<HTMLElement>('[data-role="tc-pax"]');
  const statusSpan = hostEl.querySelector<HTMLElement>('[data-role="tc-status"]');
  if (countSpan) countSpan.textContent = hasApc ? `${stop.waitingPassengers} pax` : 'APC N/A';
  if (statusSpan) {
    statusSpan.textContent = !hasApc
      ? 'No Feed'
      : visual.isSurge
      ? 'SURGE'
      : `${stop.crowdDensityPaxM2!.toFixed(1)}/m2`;
  }
}

function createTransitStopMarkerEl(stop: TransitStopStatus): HTMLDivElement {
  const hostEl = document.createElement('div');
  hostEl.classList.add('transit-crowd-host');
  hostEl.innerHTML = `
    <div data-role="tc-root" class="transit-crowd-badge">
      <div class="transit-crowd-pill">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M8 6v6"/>
          <path d="M15 6v6"/>
          <path d="M2 12h19.6"/>
          <path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/>
          <circle cx="7" cy="18" r="2"/>
          <path d="M9 18h5"/>
          <circle cx="16" cy="18" r="2"/>
        </svg>
        <span data-role="tc-pax" class="transit-crowd-pax"></span>
        <span data-role="tc-status" class="transit-crowd-status"></span>
      </div>
    </div>
  `;
  updateTransitStopMarkerEl(hostEl, stop);
  return hostEl;
}

export function syncTransitStopCrowdOverlay(
  currentMap: MapboxMap,
  mapboxgl: MapboxModuleRef,
  markerMap: Map<string, { marker: MapboxMarker; el: HTMLDivElement }>,
  stops: TransitStopStatus[],
  visible: boolean
): void {
  const geoJson = buildTransitStopsCrowdGeoJson(stops);

  if (!currentMap.getSource(TRANSIT_CROWD_SOURCE_ID)) {
    currentMap.addSource(TRANSIT_CROWD_SOURCE_ID, {
      type: 'geojson',
      data: geoJson as any,
    });

    currentMap.addLayer({
      id: TRANSIT_CROWD_HALO_LAYER_ID,
      type: 'circle',
      source: TRANSIT_CROWD_SOURCE_ID,
      layout: { visibility: visible ? 'visible' : 'none' },
      paint: {
        'circle-radius': ['get', 'haloRadius'],
        'circle-color': ['get', 'haloColor'],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': ['get', 'color'],
      },
    });

    currentMap.addLayer({
      id: TRANSIT_CROWD_CORE_LAYER_ID,
      type: 'circle',
      source: TRANSIT_CROWD_SOURCE_ID,
      layout: { visibility: visible ? 'visible' : 'none' },
      paint: {
        'circle-radius': 4.5,
        'circle-color': ['get', 'color'],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#0F172A',
      },
    });
  } else {
    (currentMap.getSource(TRANSIT_CROWD_SOURCE_ID) as MapboxGeoJSONSource).setData(geoJson as any);
    if (currentMap.getLayer(TRANSIT_CROWD_HALO_LAYER_ID)) {
      currentMap.setLayoutProperty(
        TRANSIT_CROWD_HALO_LAYER_ID,
        'visibility',
        visible ? 'visible' : 'none'
      );
    }
    if (currentMap.getLayer(TRANSIT_CROWD_CORE_LAYER_ID)) {
      currentMap.setLayoutProperty(
        TRANSIT_CROWD_CORE_LAYER_ID,
        'visibility',
        visible ? 'visible' : 'none'
      );
    }
  }

  if (!visible) {
    markerMap.forEach(({ marker }) => marker.remove());
    markerMap.clear();
    return;
  }

  const validStops = stops.filter(
    (s) =>
      typeof s.longitude === 'number' &&
      typeof s.latitude === 'number' &&
      !(s.longitude === 0 && s.latitude === 0)
  );
  const activeIds = new Set(validStops.map((s) => s.stopId));
  for (const [id, entry] of markerMap.entries()) {
    if (!activeIds.has(id)) {
      entry.marker.remove();
      markerMap.delete(id);
    }
  }

  validStops.forEach((stop) => {
    const coords: [number, number] = [stop.longitude as number, stop.latitude as number];
    const existing = markerMap.get(stop.stopId);
    if (existing) {
      updateTransitStopMarkerEl(existing.el, stop);
      existing.marker.setLngLat(coords);
    } else {
      const hostEl = createTransitStopMarkerEl(stop);
      const marker = new mapboxgl.Marker({ element: hostEl, anchor: 'top', offset: [0, 12] })
        .setLngLat(coords)
        .addTo(currentMap);
      markerMap.set(stop.stopId, { marker, el: hostEl });
    }
  });
}
