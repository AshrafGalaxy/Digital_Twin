import type { Map as MapboxMap, Marker as MapboxMarker } from 'mapbox-gl';
import { IntersectionAsset, SignalColor, SPaTState } from '../../../types/twin';

export type MapboxModuleRef = typeof import('mapbox-gl')['default'];

export interface SignalHeadRenderState {
  intersectionId: string;
  label: string;
  phaseName: string;
  phaseColor: SignalColor;
  remainingSec: number;
  cycleLengthSec: number;
  sourceMode: string;
  hasLiveSpat: boolean;
}

const LAMP_HEX: Record<SignalColor, string> = {
  GREEN: '#10B981',
  YELLOW: '#F59E0B',
  RED: '#EF4444',
  FLASHING_YELLOW: '#F59E0B',
};

const RING_CIRCUMFERENCE = 2 * Math.PI * 11;

function compactPhaseLabel(rawPhaseName: string): string {
  return rawPhaseName
    .replace(/^Major\s+Arterial\s+/i, '')
    .replace(/^Minor\s+Cross\s+/i, '')
    .trim();
}

export function deriveSignalHeadRenderState(
  ix: IntersectionAsset,
  spat: SPaTState | undefined,
  nowMs: number,
  fetchedAtMs: number | undefined
): SignalHeadRenderState {
  const shortName = ix.name.includes('(') ? ix.name.split('(')[0].trim() : ix.name;
  if (!spat) {
    return {
      intersectionId: ix.id,
      label: shortName,
      phaseName: ix.controlType === 'SIGNALIZED' ? 'Adaptive SPaT' : ix.controlType,
      phaseColor: 'GREEN',
      remainingSec: ix.cycleTimeSec || 60,
      cycleLengthSec: ix.cycleTimeSec || 120,
      sourceMode: 'REPLAY',
      hasLiveSpat: false,
    };
  }

  const elapsedSincePollSec =
    fetchedAtMs !== undefined ? Math.max(0, (nowMs - fetchedAtMs) / 1000) : 0;
  const remainingSec = Math.max(
    0,
    Math.ceil(Math.max(0, Number(spat.timeToNextPhaseSec) - elapsedSincePollSec))
  );

  return {
    intersectionId: ix.id,
    label: shortName,
    phaseName: compactPhaseLabel(spat.activePhaseName || `Phase ${spat.activePhase}`),
    phaseColor: spat.phaseColor || 'GREEN',
    remainingSec,
    cycleLengthSec: Math.max(15, Number(spat.cycleLengthSec || ix.cycleTimeSec || 120)),
    sourceMode: spat.sourceMode || 'REPLAY',
    hasLiveSpat: true,
  };
}

/**
 * Updates an existing Signal Head DOM node strictly in place without mutating
 * Mapbox GL's root `.mapboxgl-marker` classList, keeping marker coordinates
 * pinned and preventing layout stretch or countdown flicker.
 */
export function updateSignalHeadDomElement(
  hostEl: HTMLElement,
  state: SignalHeadRenderState,
  isSelected: boolean
): void {
  hostEl.classList.add('signal-head-marker-host');
  hostEl.classList.toggle('is-selected', isSelected);
  hostEl.dataset.phaseColor = state.phaseColor;
  hostEl.dataset.intersectionId = state.intersectionId;
  hostEl.title = `${state.label} | ${state.phaseName} (${state.phaseColor}, ${state.remainingSec}s remaining, ${state.sourceMode})`;

  const rootEl = hostEl.querySelector<HTMLElement>('[data-role="sh-root"]');
  if (rootEl) {
    rootEl.className = `signal-head-anchor-root ${isSelected ? 'selected' : ''}`;
    rootEl.dataset.phase = state.phaseColor;
  }

  const activeColor = LAMP_HEX[state.phaseColor] || '#10B981';
  const progressRatio = Math.max(
    0.04,
    Math.min(1, state.remainingSec / Math.max(1, state.cycleLengthSec))
  );
  const strokeOffset = Number((RING_CIRCUMFERENCE * (1 - progressRatio)).toFixed(2));

  const titleEl = hostEl.querySelector<HTMLElement>('[data-role="sh-title"]');
  const subEl = hostEl.querySelector<HTMLElement>('[data-role="sh-sub"]');
  const dotEl = hostEl.querySelector<HTMLElement>('[data-role="sh-phase-dot"]');
  const countEl = hostEl.querySelector<HTMLElement>('[data-role="sh-count"]');
  const ringEl = hostEl.querySelector<SVGCircleElement>('[data-role="sh-ring"]');
  const pinEl = hostEl.querySelector<HTMLElement>('[data-role="sh-pin"]');
  const lampRed = hostEl.querySelector<SVGCircleElement>('[data-lamp="RED"]');
  const lampYellow = hostEl.querySelector<SVGCircleElement>('[data-lamp="YELLOW"]');
  const lampGreen = hostEl.querySelector<SVGCircleElement>('[data-lamp="GREEN"]');

  if (titleEl) titleEl.textContent = state.label;
  if (subEl) subEl.textContent = state.phaseName;
  if (dotEl) dotEl.style.backgroundColor = activeColor;
  if (pinEl) pinEl.style.borderColor = activeColor;

  if (countEl) {
    countEl.textContent = state.hasLiveSpat ? `${state.remainingSec}s` : '--';
    countEl.style.color = state.hasLiveSpat ? activeColor : 'var(--color-text-muted)';
  }
  if (ringEl) {
    ringEl.setAttribute('stroke', activeColor);
    ringEl.setAttribute('stroke-dasharray', `${RING_CIRCUMFERENCE.toFixed(2)}`);
    ringEl.setAttribute('stroke-dashoffset', `${strokeOffset}`);
  }
  if (lampRed) {
    lampRed.setAttribute('fill', state.phaseColor === 'RED' ? '#EF4444' : '#3F1D20');
    lampRed.setAttribute('opacity', state.phaseColor === 'RED' ? '1' : '0.35');
  }
  if (lampYellow) {
    const isAmber = state.phaseColor === 'YELLOW' || state.phaseColor === 'FLASHING_YELLOW';
    lampYellow.setAttribute('fill', isAmber ? '#F59E0B' : '#3F2E12');
    lampYellow.setAttribute('opacity', isAmber ? '1' : '0.35');
  }
  if (lampGreen) {
    lampGreen.setAttribute('fill', state.phaseColor === 'GREEN' ? '#10B981' : '#12382B');
    lampGreen.setAttribute('opacity', state.phaseColor === 'GREEN' ? '1' : '0.35');
  }
}

export function createSignalHeadDomElement(
  state: SignalHeadRenderState,
  isSelected: boolean,
  onClick: () => void
): HTMLDivElement {
  const hostEl = document.createElement('div');
  hostEl.classList.add('signal-head-marker-host');
  hostEl.innerHTML = `
    <div data-role="sh-root" class="signal-head-anchor-root">
      <div class="signal-head-pole-card">
        <div class="signal-head-lamps" aria-hidden="true">
          <svg width="13" height="32" viewBox="0 0 13 32">
            <rect x="0.75" y="0.75" width="11.5" height="30.5" rx="3.5" fill="#0B1120" stroke="#334155" stroke-width="1"/>
            <circle data-lamp="RED" cx="6.5" cy="7" r="2.9" fill="#EF4444"/>
            <circle data-lamp="YELLOW" cx="6.5" cy="16" r="2.9" fill="#F59E0B"/>
            <circle data-lamp="GREEN" cx="6.5" cy="25" r="2.9" fill="#10B981"/>
          </svg>
        </div>
        <div class="signal-head-ring-wrap">
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
            <circle cx="14" cy="14" r="11" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="2.5"/>
            <circle
              data-role="sh-ring"
              cx="14"
              cy="14"
              r="11"
              fill="none"
              stroke="#10B981"
              stroke-width="2.5"
              stroke-linecap="round"
              transform="rotate(-90 14 14)"
            />
          </svg>
          <span data-role="sh-count" class="signal-head-count-text">--</span>
        </div>
        <div class="signal-head-meta">
          <span data-role="sh-title" class="signal-head-title"></span>
          <div class="signal-head-phase-row">
            <span data-role="sh-phase-dot" class="signal-head-phase-dot"></span>
            <span data-role="sh-sub" class="signal-head-sub"></span>
          </div>
        </div>
      </div>
      <div class="signal-head-mast-stem" aria-hidden="true"></div>
      <div data-role="sh-pin" class="signal-head-beacon-pin" aria-hidden="true"></div>
    </div>
  `;
  hostEl.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onClick();
  });
  updateSignalHeadDomElement(hostEl, state, isSelected);
  return hostEl;
}

export function syncSignalHeadMarkers(
  currentMap: MapboxMap,
  mapboxgl: MapboxModuleRef,
  markerMap: Map<string, { marker: MapboxMarker; el: HTMLDivElement }>,
  intersections: IntersectionAsset[],
  spatStates: Record<string, { data: SPaTState; fetchedAtMs: number }>,
  selectedEntityId: string | undefined,
  visible: boolean,
  onSelect: (ix: IntersectionAsset) => void
): void {
  if (!visible) {
    markerMap.forEach(({ marker }) => marker.remove());
    markerMap.clear();
    return;
  }

  const activeIds = new Set(intersections.map((ix) => ix.id));
  for (const [id, entry] of markerMap.entries()) {
    if (!activeIds.has(id)) {
      entry.marker.remove();
      markerMap.delete(id);
    }
  }

  const nowMs = Date.now();
  intersections.forEach((ix) => {
    const spatEntry = spatStates[ix.id];
    const renderState = deriveSignalHeadRenderState(
      ix,
      spatEntry?.data,
      nowMs,
      spatEntry?.fetchedAtMs
    );
    const isSelected = selectedEntityId === ix.id;

    const existing = markerMap.get(ix.id);
    if (existing) {
      updateSignalHeadDomElement(existing.el, renderState, isSelected);
      existing.marker.setLngLat(ix.coordinates);
    } else {
      const hostEl = createSignalHeadDomElement(renderState, isSelected, () => onSelect(ix));
      const marker = new mapboxgl.Marker({ element: hostEl, anchor: 'bottom' })
        .setLngLat(ix.coordinates)
        .addTo(currentMap);
      markerMap.set(ix.id, { marker, el: hostEl });
    }
  });
}
