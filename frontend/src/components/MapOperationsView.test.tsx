import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MapOperationsView } from './MapOperationsView';

const mapConstructorCalls: any[] = [];

vi.mock('mapbox-gl', () => {
  class MockMap {
    constructor(opts: any) {
      mapConstructorCalls.push(opts);
    }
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

describe('MapOperationsView', () => {
  it('renders map controls and tabular corridor view without inventing telemetry on empty liveStates', () => {
    render(
      <MapOperationsView
        studyAreaGeoJson={null}
        roadSegments={[
          {
            id: 'SEG-TEST-01',
            name: 'Arterial Corridor Link 1',
            direction: 'EB',
            lanes: 3,
            speedLimitKmh: 50,
            coordinates: [[73.91, 18.56], [73.92, 18.56]],
          },
        ]}
        intersections={[
          {
            id: 'INT-TEST-01',
            name: 'Primary Signalized Junction',
            controlType: 'ACTUATED_SIGNAL',
            coordinates: [73.915, 18.56],
            cycleTimeSec: 120,
            connectedSegments: ['SEG-TEST-01'],
          },
        ]}
        liveStates={{}}
        selectedEntity={null}
        compareEntity={null}
        currentTheme="light"
        isTableView={true}
        onSelectEntity={vi.fn()}
      />
    );

    expect(screen.getByRole('radio', { name: /2D Map/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /3D Twin/i })).toBeInTheDocument();
    expect(screen.getByText('Arterial Corridor Link 1')).toBeInTheDocument();
    expect(screen.getByText('Primary Signalized Junction')).toBeInTheDocument();
    expect(screen.getByText('Awaiting')).toBeInTheDocument();
  });

  it('unlocks camera bounds for imported study area preview and supports reset to reference pilot', async () => {
    mapConstructorCalls.length = 0;
    const onResetStudyArea = vi.fn();

    render(
      <MapOperationsView
        studyAreaGeoJson={{
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { id: 'INT-BLR-01', name: 'MG Road Junction' },
              geometry: { type: 'Point', coordinates: [77.5996, 12.9716] },
            },
          ],
        }}
        activeStudyArea={{
          topologyId: 'topo-blr',
          studyAreaId: 'corridor-mg-road',
          version: '1.0.0',
          networkGeojson: { type: 'FeatureCollection', features: [] },
          intersectionsCount: 2,
          roadSegmentsCount: 1,
          isVerified: false,
          canPromoteToAdvisory: false,
          verificationLayers: {},
          calibrationParams: {},
          centerLatitude: 12.9716,
          centerLongitude: 77.5996,
          timezone: 'Asia/Kolkata',
          status: 'UNVERIFIED_IMPORT',
          createdAt: '2026-11-30T10:00:00Z',
        }}
        focusCenter={[77.5996, 12.9716]}
        onResetStudyArea={onResetStudyArea}
        roadSegments={[]}
        intersections={[]}
        liveStates={{}}
        selectedEntity={null}
        compareEntity={null}
        currentTheme="light"
        isTableView={false}
        onSelectEntity={vi.fn()}
      />
    );

    expect(screen.getByText(/Imported Topology: corridor-mg-road/i)).toBeInTheDocument();
    const resetBtn = screen.getByRole('button', { name: /Reset to Reference Pilot/i });
    fireEvent.click(resetBtn);
    expect(onResetStudyArea).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(mapConstructorCalls.length).toBeGreaterThan(0);
    });
    const initOpts = mapConstructorCalls[0];
    expect(initOpts.center).toEqual([77.5996, 12.9716]);
    expect(initOpts.maxBounds).toBeUndefined();
    expect(initOpts.minZoom).toBe(2.0);
  });
});
