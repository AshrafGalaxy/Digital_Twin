import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  buildLaneQueueExtrusionGeoJson,
  gradeQueueColorByVc,
  scaleQueueExtrusionHeight,
} from './LaneQueueLayer';
import {
  createSignalHeadDomElement,
  deriveSignalHeadRenderState,
  updateSignalHeadDomElement,
} from './SignalHeadLayer';
import {
  buildTransitStopsCrowdGeoJson,
  classifyTransitCrowdVisual,
} from './TransitStopCrowdLayer';
import {
  MapOperationsView,
  filterVerifiedBuildingFeatures,
} from '../../MapOperationsView';
import { extractStudyAreaMapEntities } from '../../../utils/studyAreaGeoJson';

vi.mock('mapbox-gl', () => {
  class MockMap {
    on = vi.fn();
    off = vi.fn();
    remove = vi.fn();
    resize = vi.fn();
    addControl = vi.fn();
    getSource = vi.fn(() => null);
    addSource = vi.fn();
    getLayer = vi.fn(() => null);
    addLayer = vi.fn();
    setLayoutProperty = vi.fn();
    setPaintProperty = vi.fn();
    setMaxBounds = vi.fn();
    setMinZoom = vi.fn();
    fitBounds = vi.fn();
    flyTo = vi.fn();
    easeTo = vi.fn();
    getZoom = vi.fn(() => 15.0);
    setStyle = vi.fn();
    isStyleLoaded = vi.fn(() => true);
    getCanvas = vi.fn(() => ({ style: {} }));
    hasImage = vi.fn(() => true);
    addImage = vi.fn();
  }
  class MockMarker {
    setLngLat = vi.fn(() => this);
    addTo = vi.fn(() => this);
    remove = vi.fn();
  }
  class MockNavigationControl {}
  class MockAttributionControl {}
  return {
    default: {
      Map: MockMap,
      Marker: MockMarker,
      NavigationControl: MockNavigationControl,
      AttributionControl: MockAttributionControl,
    },
    Map: MockMap,
    Marker: MockMarker,
    NavigationControl: MockNavigationControl,
    AttributionControl: MockAttributionControl,
  };
});

describe('LaneQueueLayer', () => {
  it('scales extrusion height subtly to vehicle scale and grades curved polylines by V/C and speed', () => {
    expect(scaleQueueExtrusionHeight(80)).toBe(4);
    expect(gradeQueueColorByVc(0.45)).toBe('#06B6D4');
    expect(gradeQueueColorByVc(0.72)).toBe('#F59E0B');
    expect(gradeQueueColorByVc(0.91)).toBe('#F43F5E');

    const geoJson = buildLaneQueueExtrusionGeoJson(
      [
        {
          id: 'SEG-EB-01',
          name: 'Curved Approach Link 1',
          direction: 'EB',
          lanes: 2,
          speedLimitKmh: 50,
          coordinates: [
            [73.91, 18.56],
            [73.915, 18.5612],
            [73.92, 18.56],
          ],
        },
        {
          id: 'SEG-WS-RED',
          name: 'Congested WS Link',
          direction: 'NB',
          lanes: 2,
          speedLimitKmh: 50,
          coordinates: [
            [73.918, 18.558],
            [73.918, 18.5608],
          ],
        },
        {
          id: 'SEG-EMPTY',
          name: 'Unmonitored Link',
          direction: 'WB',
          lanes: 2,
          speedLimitKmh: 50,
          coordinates: [
            [73.92, 18.56],
            [73.91, 18.56],
          ],
        },
      ],
      {
        'SEG-EB-01': {
          entityId: 'SEG-EB-01',
          entityType: 'RoadSegment',
          sourceMode: 'REPLAY',
          observedAt: '2026-12-02T10:00:00Z',
          updatedAt: '2026-12-02T10:00:00Z',
          metrics: {
            queueLengthMeters: 90,
            vehicleFlowPerHour: 3200, // V/C = 3200 / (2 * 1800) = 0.89 >= 0.85
          },
          qualityStatus: 'VALID',
          freshnessSeconds: 5,
        },
        'SEG-WS-RED': {
          entityId: 'SEG-WS-RED',
          entityType: 'RoadSegment',
          sourceMode: 'SIMULATION',
          observedAt: '2026-12-02T10:00:00Z',
          updatedAt: '2026-12-02T10:00:00Z',
          metrics: {
            averageSpeedKmh: 16.5,
            congestionIndex: 49,
            queueLengthMeters: 110,
          },
          qualityStatus: 'VALID',
          freshnessSeconds: 2,
        },
      }
    );

    expect(geoJson.features).toHaveLength(2);
    expect(geoJson.features[0].properties?.height).toBe(4.5);
    expect(geoJson.features[0].properties?.color).toBe('#F43F5E');
    // Congested WebSocket link without flow field must grade Rose rather than Cyan
    expect(geoJson.features[1].properties?.color).toBe('#F43F5E');
    expect(geoJson.features[1].properties?.height).toBe(5.5);
  });
});

describe('SignalHeadLayer', () => {
  it('updates lamp colors and countdown ring in place without node replacement', () => {
    const ix = {
      id: 'INT-VN-01',
      name: 'Corridor Junction 1',
      controlType: 'ACTUATED_SIGNAL',
      coordinates: [73.9168, 18.5583] as [number, number],
      cycleTimeSec: 120,
      connectedSegments: ['SEG-EB-01'],
    };

    const fetchedAtMs = 10_000;
    const state1 = deriveSignalHeadRenderState(
      ix,
      {
        intersectionId: 'INT-VN-01',
        intersectionName: 'Corridor Junction 1',
        activePhase: 0,
        activePhaseName: 'EB Through',
        phaseColor: 'GREEN',
        timeToNextPhaseSec: 25,
        cycleLengthSec: 120,
        elapsedCycleSec: 20,
        controllerMode: 'ADAPTIVE',
        freshnessStatus: 'VALID',
        freshnessSeconds: 1,
        observedAt: '2026-12-02T10:00:00Z',
        sourceMode: 'REPLAY',
      },
      10_000,
      fetchedAtMs
    );

    const el = createSignalHeadDomElement(state1, false, vi.fn());
    // Simulate Mapbox GL Marker adding its positioning classes onto the root host element
    el.classList.add('mapboxgl-marker', 'mapboxgl-marker-anchor-bottom');
    const countNode = el.querySelector('[data-role="sh-count"]');
    expect(countNode?.textContent).toBe('25s');
    expect(el.dataset.phaseColor).toBe('GREEN');
    expect(el.classList.contains('mapboxgl-marker')).toBe(true);

    const state2 = deriveSignalHeadRenderState(
      ix,
      {
        intersectionId: 'INT-VN-01',
        intersectionName: 'Corridor Junction 1',
        activePhase: 1,
        activePhaseName: 'All-Red Transition',
        phaseColor: 'RED',
        timeToNextPhaseSec: 12,
        cycleLengthSec: 120,
        elapsedCycleSec: 45,
        controllerMode: 'ADAPTIVE',
        freshnessStatus: 'VALID',
        freshnessSeconds: 1,
        observedAt: '2026-12-02T10:00:05Z',
        sourceMode: 'REPLAY',
      },
      13_000,
      10_000
    );

    updateSignalHeadDomElement(el, state2, true);
    expect(el.querySelector('[data-role="sh-count"]')).toBe(countNode);
    expect(countNode?.textContent).toBe('9s');
    expect(el.dataset.phaseColor).toBe('RED');
    // Must never strip Mapbox GL positioning classes during 1Hz countdown ticks
    expect(el.classList.contains('mapboxgl-marker')).toBe(true);
    expect(el.classList.contains('mapboxgl-marker-anchor-bottom')).toBe(true);
    expect(el.querySelector('[data-role="sh-root"]')?.getAttribute('data-phase')).toBe('RED');
  });
});

describe('TransitStopCrowdLayer', () => {
  it('grades crowd density halos and surge states cleanly', () => {
    expect(classifyTransitCrowdVisual(0.6, false).color).toBe('#10B981');
    expect(classifyTransitCrowdVisual(1.5, false).color).toBe('#F59E0B');
    const surge = classifyTransitCrowdVisual(2.7, true);
    expect(surge.isSurge).toBe(true);
    expect(surge.label).toBe('CROWD SURGE');

    const geoJson = buildTransitStopsCrowdGeoJson([
      {
        stopId: 'STOP-VN-01',
        stopName: 'Corridor Bus Bay',
        observedAt: '2026-12-02T10:00:00Z',
        waitingPassengers: 125,
        alightingEstimate: 10,
        platformAreaM2: 45.0,
        crowdDensityPaxM2: 2.78,
        surgeRisk: 'CRITICAL',
        surgeAlertActive: true,
        latitude: 18.5608,
        longitude: 73.9178,
        routes: ['BUS-158'],
        provenance: { sourceMode: 'REPLAY', qualityStatus: 'VALID' },
        advisoryNotice: 'Advisory only',
      },
    ]);
    expect(geoJson.features).toHaveLength(1);
    expect(geoJson.features[0].properties?.isSurge).toBe(true);
  });
});

describe('MapOperationsView Layer Toggles', () => {
  it('keeps the top bar compact and toggles Signal Heads, Lane Queues, and Transit Stops inside Layers popover', () => {
    render(
      <MapOperationsView
        studyAreaGeoJson={null}
        roadSegments={[]}
        intersections={[]}
        liveStates={{}}
        currentTheme="dark"
        onSelectEntity={vi.fn()}
      />
    );

    const layersTrigger = screen.getByRole('button', { name: /Layers/i });
    expect(layersTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /Signal Heads/i })).not.toBeInTheDocument();

    fireEvent.click(layersTrigger);
    expect(layersTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('radio', { name: /Streets/i })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /Satellite/i })).toHaveAttribute('aria-checked', 'false');

    const signalBtn = screen.getByRole('button', { name: /Signal Heads/i });
    const queueBtn = screen.getByRole('button', { name: /Lane Queues/i });
    const transitBtn = screen.getByRole('button', { name: /Transit Stops/i });

    expect(signalBtn).toHaveAttribute('aria-pressed', 'true');
    expect(queueBtn).toHaveAttribute('aria-pressed', 'true');
    expect(transitBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(signalBtn);
    fireEvent.click(queueBtn);
    fireEvent.click(transitBtn);

    expect(signalBtn).toHaveAttribute('aria-pressed', 'false');
    expect(queueBtn).toHaveAttribute('aria-pressed', 'false');
    expect(transitBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('switches to Mapbox 3D mode cleanly without preset view buttons or telemetry pill', () => {
    render(
      <MapOperationsView
        studyAreaGeoJson={null}
        roadSegments={[]}
        intersections={[]}
        liveStates={{}}
        sourceMode="SIMULATION"
        currentTheme="dark"
        onSelectEntity={vi.fn()}
      />
    );

    const btn3d = screen.getByRole('radio', { name: /3D Twin/i });
    fireEvent.click(btn3d);

    expect(btn3d).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/3D Corridor Telemetry: SIMULATION Kinematics/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Full Corridor/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Westbound Chowk/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Commercial Zone/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Eastbound Chowk/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Top-Down/i)).not.toBeInTheDocument();
  });

  it('filters out rough 4-corner synthetic bounding boxes while keeping real multi-vertex OSM footprints', () => {
    const filtered = filterVerifiedBuildingFeatures([
      {
        id: 'BLD-REAL-OSM',
        properties: { layer: 'buildings', name: 'Phoenix Marketcity Mall' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[0, 0], [1, 0], [1, 1], [0.8, 1.2], [0.4, 1.1], [0.1, 0.9], [0, 0]]],
        },
      },
      {
        id: 'BLD-CUSTOM-MULTIPOLYGON',
        properties: { layer: 'buildings', name: 'Multi-wing Complex' },
        geometry: {
          type: 'MultiPolygon',
          coordinates: [[[[0, 0], [1, 0], [1, 1], [0.6, 1.1], [0, 1], [0, 0]]]],
        },
      },
      {
        id: 'BLD-SYNTHETIC-BBOX',
        properties: { layer: 'buildings', name: 'b1' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        },
      },
    ]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('BLD-REAL-OSM');

    const customMulti = filterVerifiedBuildingFeatures(
      [
        {
          id: 'BLD-CUSTOM-MULTIPOLYGON',
          properties: { layer: 'buildings', name: 'Multi-wing Complex' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]],
          },
        },
      ],
      true
    );
    expect(customMulti).toHaveLength(1);
  });

  it('extracts MultiPolygon buildings, parameterized stoplines/zebras, and avoids fake 0 APC counts', () => {
    const assets = extractStudyAreaMapEntities({
      topologyId: 'topo-1',
      studyAreaId: 'urn:ngsi-ld:StudyArea:TEST:CITY',
      version: '1.0',
      intersectionsCount: 1,
      roadSegmentsCount: 1,
      isVerified: true,
      canPromoteToAdvisory: true,
      centerLatitude: 19.07,
      centerLongitude: 72.82,
      timezone: 'UTC',
      status: 'ACTIVE',
      verificationLayers: {},
      calibrationParams: {},
      createdAt: '2026-12-07T00:00:00Z',
      networkGeojson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'INT-CITY-1',
            properties: { layer: 'intersections', controlType: 'SIGNALIZED', name: 'Center Signal' },
            geometry: { type: 'Point', coordinates: [72.82, 19.07] },
          },
          {
            type: 'Feature',
            id: 'STOP-CITY-1',
            properties: { layer: 'transit_stops', name: 'Central Bus Bay' },
            geometry: { type: 'Point', coordinates: [72.821, 19.071] },
          },
          {
            type: 'Feature',
            id: 'BLD-MP-1',
            properties: { layer: 'buildings', name: 'Civic Center' },
            geometry: {
              type: 'MultiPolygon',
              coordinates: [[[[72.822, 19.072], [72.823, 19.072], [72.823, 19.073], [72.822, 19.073], [72.822, 19.072]]]],
            },
          },
        ],
      },
    });

    expect(assets.corridorGeoJson.features).toHaveLength(1);
    expect(assets.corridorGeoJson.features[0].geometry.type).toBe('MultiPolygon');
    expect(assets.stoplinesGeoJson.features.length).toBeGreaterThanOrEqual(3);
    expect(assets.zebraCrossingsGeoJson.features.length).toBeGreaterThanOrEqual(3);
    expect(assets.transitStops).toHaveLength(1);
    expect(assets.transitStops[0].apcAvailable).toBe(false);
    expect(assets.transitStops[0].waitingPassengers).toBeNull();
    expect(assets.transitStops[0].crowdDensityPaxM2).toBeNull();
  });
});
