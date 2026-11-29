import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MapOperationsView } from './MapOperationsView';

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
  return {
    default: {
      Map: MockMap,
      Marker: MockMarker,
      NavigationControl: MockNavigationControl,
    },
    Map: MockMap,
    Marker: MockMarker,
    NavigationControl: MockNavigationControl,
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
});
