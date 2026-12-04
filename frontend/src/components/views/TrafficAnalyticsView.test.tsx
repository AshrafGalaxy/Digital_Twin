import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { TrafficAnalyticsView } from './TrafficAnalyticsView';
import { RoadSegmentAsset, EntityCurrentState } from '../../types/twin';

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
});
