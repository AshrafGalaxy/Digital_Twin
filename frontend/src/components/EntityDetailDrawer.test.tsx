import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { EntityDetailDrawer } from './EntityDetailDrawer';
import * as api from '../services/api';
import { RoadSegmentAsset } from '../types/twin';

vi.mock('../services/api', () => ({
  fetchSegmentComparison: vi.fn(),
}));

vi.mock('./ForecastPanel', () => ({
  ForecastPanel: () => <div data-testid="mock-forecast-panel" />,
}));

const SEG_A: RoadSegmentAsset = {
  id: 'urn:ngsi-ld:RoadSegment:TEST:SEG-A',
  name: 'Corridor Segment A',
  direction: 'EASTBOUND',
  lanes: 3,
  speedLimitKmh: 50,
  freeFlowSpeedKmh: 50,
  capacityVehPerHour: 3200,
  coordinates: [
    [72.8, 19.0],
    [72.81, 19.0],
  ],
};

const SEG_B: RoadSegmentAsset = {
  id: 'urn:ngsi-ld:RoadSegment:TEST:SEG-B',
  name: 'Corridor Segment B',
  direction: 'WESTBOUND',
  lanes: 3,
  speedLimitKmh: 50,
  freeFlowSpeedKmh: 50,
  capacityVehPerHour: 3200,
  coordinates: [
    [72.81, 19.0],
    [72.8, 19.0],
  ],
};

describe('EntityDetailDrawer BUG-85 honest provenance, canonical LOS, and scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays UNAVAILABLE instead of SIMULATION when liveState is absent and omits Divided Arterial', () => {
    render(
      <EntityDetailDrawer
        entity={SEG_A}
        availableSegments={[SEG_A, SEG_B]}
        liveStates={{}}
        studyAreaId="urn:ngsi-ld:StudyArea:TEST:AREA"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('UNAVAILABLE')).toBeInTheDocument();
    expect(screen.queryByText('SIMULATION')).not.toBeInTheDocument();
    expect(screen.getByText('3 lanes')).toBeInTheDocument();
    expect(screen.queryByText(/Divided Arterial/i)).not.toBeInTheDocument();
  });

  it('forwards studyAreaId to fetchSegmentComparison and renders canonical LOS', async () => {
    vi.mocked(api.fetchSegmentComparison).mockResolvedValue({
      segmentA: {
        id: SEG_A.id,
        name: SEG_A.name,
        direction: 'EASTBOUND',
        speedLimitKmh: 50,
        averageSpeedKmh: 22.5,
        congestionIndex: 0.55,
        vehicleFlowPerHour: 2950,
        queueLengthMeters: 85,
        levelOfService: 'E',
        sourceMode: 'REPLAY',
      },
      segmentB: {
        id: SEG_B.id,
        name: SEG_B.name,
        direction: 'WESTBOUND',
        speedLimitKmh: 50,
        averageSpeedKmh: 42.0,
        congestionIndex: 0.16,
        vehicleFlowPerHour: 1100,
        queueLengthMeters: 15,
        levelOfService: 'B',
        sourceMode: 'REPLAY',
      },
      deltas: {
        speedDeltaKmh: -19.5,
        queueDeltaMeters: 70,
        congestionIndexDelta: 0.39,
        flowDeltaPerHour: 1850,
      },
      directionalImbalance: {
        dominantCongestionDirection: 'EASTBOUND',
        severity: 'CRITICAL',
        summary: 'Directional bottleneck on EASTBOUND',
      },
    });

    render(
      <EntityDetailDrawer
        entity={SEG_A}
        compareEntity={SEG_B}
        availableSegments={[SEG_A, SEG_B]}
        liveStates={{}}
        studyAreaId="urn:ngsi-ld:StudyArea:TEST:AREA"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(api.fetchSegmentComparison).toHaveBeenCalledWith(
        SEG_A.id,
        SEG_B.id,
        'urn:ngsi-ld:StudyArea:TEST:AREA'
      );
    });
    expect(screen.getByText('LOS E')).toBeInTheDocument();
    expect(screen.getByText('LOS B')).toBeInTheDocument();
  });
});
