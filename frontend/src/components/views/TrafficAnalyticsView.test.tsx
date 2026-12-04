import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { TrafficAnalyticsView } from './TrafficAnalyticsView';
import { RoadSegmentAsset, EntityCurrentState, StudyAreaTopology } from '../../types/twin';
import * as api from '../../services/api';

vi.mock('../../services/api', () => ({
  fetchIntersections: vi.fn().mockResolvedValue([
    { id: 'urn:ngsi-ld:Intersection:PUNE:INT-VN-01', name: 'Viman Nagar Chowk' },
  ]),
  fetchIntersectionSPaT: vi.fn().mockResolvedValue(null),
  fetchCorridorLOS: vi.fn().mockResolvedValue(null),
  fetchTrafficForecast: vi.fn().mockResolvedValue(null),
  fetchIntersectionOptimalTiming: vi.fn().mockResolvedValue(null),
}));

const SAMPLE_SEGMENTS: RoadSegmentAsset[] = [
  {
    id: 'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
    name: 'Nagar Road EB Approach',
    direction: 'EB',
    lanes: 3,
    speedLimitKmh: 50,
    freeFlowSpeedKmh: 45,
    capacityVehPerHour: 3600,
    coordinates: [[73.91, 18.55], [73.92, 18.56]],
  },
  {
    id: 'urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01',
    name: 'Viman Nagar Northbound',
    direction: 'NB',
    lanes: 2,
    speedLimitKmh: 40,
    freeFlowSpeedKmh: 35,
    capacityVehPerHour: 1800,
    coordinates: [[73.918, 18.558], [73.918, 18.562]],
  },
];

describe('TrafficAnalyticsView BUG-70 telemetry honesty and dual-criteria grading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders N/A and -- placeholders in KPI cards and rankings table when telemetry is missing', () => {
    render(
      <TrafficAnalyticsView
        roadSegments={SAMPLE_SEGMENTS}
        liveStates={{}}
        sourceMode="REPLAY"
      />
    );

    const table = screen.getByRole('table');
    expect(within(table).queryByText('50.0')).not.toBeInTheDocument();
    expect(within(table).queryByText('40.0')).not.toBeInTheDocument();
    expect(within(table).queryByText(/^k$/)).not.toBeInTheDocument();
    expect(within(table).getAllByText('N/A').length).toBeGreaterThanOrEqual(2);
    expect(within(table).getAllByText('--').length).toBeGreaterThanOrEqual(8);
  });

  it('applies ratio-based speed colors, veh/km density unit, and dual-criteria worse-grade LOS fallback', () => {
    const liveStates: Record<string, EntityCurrentState> = {
      'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01': {
        entityId: 'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
        entityType: 'RoadSegment',
        sourceMode: 'REPLAY',
        observedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        qualityStatus: 'VALID',
        freshnessSeconds: 5,
        metrics: {
          // High speed (44 km/h on 45 free-flow => speed grade A), but high V/C (3420 / 3600 = 0.95 => LOS E)
          averageSpeedKmh: 44.0,
          vehicleFlowPerHour: 3420,
        },
      },
      'urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01': {
        entityId: 'urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01',
        entityType: 'RoadSegment',
        sourceMode: 'REPLAY',
        observedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        qualityStatus: 'VALID',
        freshnessSeconds: 5,
        metrics: {
          // 32 km/h on 35 km/h free-flow collector (91.4% of free flow => healthy green, V/C 800/1800 = 0.44 => B)
          averageSpeedKmh: 32.0,
          vehicleFlowPerHour: 800,
        },
      },
    };

    render(
      <TrafficAnalyticsView
        roadSegments={SAMPLE_SEGMENTS}
        liveStates={liveStates}
        sourceMode="REPLAY"
      />
    );

    const table = screen.getByRole('table');
    expect(within(table).getAllByText('veh/km').length).toBe(2);
    expect(within(table).queryByText(/^k$/)).not.toBeInTheDocument();

    // High V/C on EB-01 forces dual-criteria worse grade E even though speed is near free flow
    expect(screen.getByText('LOS E')).toBeInTheDocument();
    expect(within(table).getByText('E')).toBeInTheDocument();

    // 32 km/h on 35 km/h free-flow collector uses success color instead of legacy < 35 warning threshold
    const collectorSpeed = within(table).getByText('32.0');
    expect(collectorSpeed).toHaveStyle({ color: 'var(--color-success)' });
    expect(within(table).getByText('B')).toBeInTheDocument();
  });

  it('dynamically switches intersection and segment selectors when non-Pune assets or activeStudyArea change', async () => {
    vi.mocked(api.fetchIntersections).mockResolvedValueOnce([
      {
        id: 'urn:ngsi-ld:Intersection:CUSTOM:J-WEST-01',
        name: 'Westgate Junction',
        controlType: 'SIGNALIZED',
        coordinates: [72.83, 19.06],
        cycleTimeSec: 120,
        phases: 3,
        connectedSegments: [],
      },
    ]);

    const { rerender } = render(
      <TrafficAnalyticsView
        roadSegments={SAMPLE_SEGMENTS}
        liveStates={{}}
        sourceMode="REPLAY"
      />
    );

    await waitFor(() => {
      const ixSelect = screen.getByLabelText('Selected Intersection Controller') as HTMLSelectElement;
      expect(ixSelect.value).toBe('urn:ngsi-ld:Intersection:CUSTOM:J-WEST-01');
      expect(api.fetchIntersectionSPaT).toHaveBeenCalledWith('urn:ngsi-ld:Intersection:CUSTOM:J-WEST-01');
    });

    const onboardedArea: StudyAreaTopology = {
      topologyId: 'TOPO-RING-01',
      studyAreaId: 'urn:ngsi-ld:StudyArea:TEST:RING-CORR',
      version: '1.0.0',
      centerLongitude: 72.85,
      centerLatitude: 19.07,
      timezone: 'Asia/Kolkata',
      status: 'VERIFIED',
      isVerified: true,
      canPromoteToAdvisory: true,
      verificationLayers: { network: true },
      calibrationParams: {},
      intersectionsCount: 1,
      roadSegmentsCount: 1,
      createdAt: '2026-12-04T00:00:00Z',
      networkGeojson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'urn:ngsi-ld:Intersection:MUM:J-RING-01',
            geometry: { type: 'Point', coordinates: [72.85, 19.07] },
            properties: {
              id: 'urn:ngsi-ld:Intersection:MUM:J-RING-01',
              entityType: 'Intersection',
              layer: 'intersections',
              name: 'Ring Circle Junction',
              cycleTimeSec: 100,
              phasesCount: 4,
            },
          },
          {
            type: 'Feature',
            id: 'urn:ngsi-ld:RoadSegment:MUM:SEG-RING-01',
            geometry: {
              type: 'LineString',
              coordinates: [[72.845, 19.07], [72.855, 19.07]],
            },
            properties: {
              id: 'urn:ngsi-ld:RoadSegment:MUM:SEG-RING-01',
              entityType: 'RoadSegment',
              layer: 'road_segments',
              name: 'Inner Ring Eastbound',
              direction: 'EB',
              lanes: 3,
              speedLimitKmh: 60,
              freeFlowSpeedKmh: 55,
              capacityVehPerHour: 4200,
            },
          },
        ],
      },
    };

    rerender(
      <TrafficAnalyticsView
        roadSegments={SAMPLE_SEGMENTS}
        activeStudyArea={onboardedArea}
        liveStates={{}}
        sourceMode="SIMULATION"
      />
    );

    await waitFor(() => {
      const segSelect = screen.getByLabelText('Selected Road Segment') as HTMLSelectElement;
      const ixSelect = screen.getByLabelText('Selected Intersection Controller') as HTMLSelectElement;
      expect(segSelect.value).toBe('urn:ngsi-ld:RoadSegment:MUM:SEG-RING-01');
      expect(ixSelect.value).toBe('urn:ngsi-ld:Intersection:MUM:J-RING-01');
      expect(api.fetchCorridorLOS).toHaveBeenCalledWith(
        'INDO_HCM',
        'SIMULATION',
        'urn:ngsi-ld:StudyArea:TEST:RING-CORR'
      );
      expect(api.fetchIntersectionSPaT).toHaveBeenCalledWith('urn:ngsi-ld:Intersection:MUM:J-RING-01');
    });

    const table = screen.getByRole('table');
    expect(within(table).getByText('Inner Ring Eastbound')).toBeInTheDocument();
    expect(within(table).queryByText('Nagar Road EB Approach')).not.toBeInTheDocument();
  });
});
