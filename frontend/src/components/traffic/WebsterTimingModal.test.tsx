import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { WebsterTimingModal, aggregateDistinctPhases } from './WebsterTimingModal';
import { WebsterTimingPlan } from '../../types/twin';

const mockFetchOptimalTiming = vi.fn();

vi.mock('../../services/api', () => ({
  fetchIntersectionOptimalTiming: (...args: unknown[]) => mockFetchOptimalTiming(...args),
}));

const SHARED_PHASE_PLAN: WebsterTimingPlan = {
  recommendationId: 'REC-OPT-VN-01',
  intersectionId: 'urn:ngsi-ld:Intersection:PUNE:INT-VN-01',
  generatedAt: '2026-12-04T10:00:00Z',
  targetCycleSec: 90,
  baselineCycleSec: 90,
  totalLostTimeSec: 8,
  phaseCount: 2,
  criticalFlowRatioY: 0.4685,
  phases: [
    {
      phaseId: 1,
      approachId: 'APP-SEG-EB',
      description: 'Arterial EB Approach',
      greenSec: 50,
      baselineGreenSec: 47,
      splitRatio: 0.556,
      flowRatioY: 0.2685,
      saturationX: 0.483,
      delaySecVeh: 16.4,
      pedClearanceSec: 12,
    },
    {
      phaseId: 1,
      approachId: 'APP-SEG-WB',
      description: 'Arterial WB Approach',
      greenSec: 50,
      baselineGreenSec: 47,
      splitRatio: 0.556,
      flowRatioY: 0.2556,
      saturationX: 0.46,
      delaySecVeh: 15.8,
      pedClearanceSec: 12,
    },
    {
      phaseId: 2,
      approachId: 'APP-SEG-NB',
      description: 'Side-Street NB Approach',
      greenSec: 32,
      baselineGreenSec: 35,
      splitRatio: 0.356,
      flowRatioY: 0.2,
      saturationX: 0.562,
      delaySecVeh: 24.9,
      pedClearanceSec: 12,
    },
  ],
  baselineDelaySecVeh: 19.2,
  optimalDelaySecVeh: 18.7,
  estimatedDelayReductionSec: 0.5,
  estimatedDelayReductionPct: 2.6,
  safetyValidation: {
    maxSaturation: 0.562,
    saturationCapSatisfied: true,
    pedestrianInvariantVerified: true,
    minGreenSatisfied: true,
    cycleBounded: true,
    oversaturatedRegime: false,
  },
  provenance: {
    sourceMode: 'PREDICTED',
    optimizerVersion: 'webster-constrained-v2.1',
    formula: 'webster-d1-plus-arrival-overflow',
  },
  status: 'REQUIRES_HUMAN_APPROVAL',
};

describe('WebsterTimingModal BUG-72 shared phase visualization', () => {
  beforeEach(() => {
    mockFetchOptimalTiming.mockReset();
    mockFetchOptimalTiming.mockResolvedValue(SHARED_PHASE_PLAN);
  });

  it('aggregates distinct signal phases accurately without exceeding 100% of targetCycleSec', () => {
    const distinct = aggregateDistinctPhases(SHARED_PHASE_PLAN.phases);
    expect(distinct).toHaveLength(2);
    expect(distinct[0].greenSec).toBe(50);
    expect(distinct[1].greenSec).toBe(32);
    const greenSumPct = distinct.reduce((acc, p) => acc + (p.greenSec / SHARED_PHASE_PLAN.targetCycleSec) * 100, 0);
    expect(greenSumPct).toBeCloseTo((82 / 90) * 100, 2);
    expect(greenSumPct).toBeLessThanOrEqual(100);
  });

  it('renders distinct phase count, bounded split bars, and baselineGreenSec column', async () => {
    render(
      <WebsterTimingModal
        isOpen={true}
        intersectionId="urn:ngsi-ld:Intersection:PUNE:INT-VN-01"
        intersectionName="Arterial Junction 01"
        onClose={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Lost Time: 8s across 2 phases/i)).toBeInTheDocument();
    });

    const p1Bar = screen.getByTestId('phase-split-segment-1');
    const p2Bar = screen.getByTestId('phase-split-segment-2');
    const lostBar = screen.getByTestId('phase-split-lost');
    const p1Width = parseFloat(p1Bar.style.width);
    const p2Width = parseFloat(p2Bar.style.width);
    const lostWidth = parseFloat(lostBar.style.width);

    expect(p1Width + p2Width).toBeCloseTo((82 / 90) * 100, 1);
    expect(p1Width + p2Width + lostWidth).toBeCloseTo(100, 1);
    expect(screen.getAllByText('47s')).toHaveLength(2);
    expect(screen.getByText('35s')).toBeInTheDocument();
  });

  it('displays structured KPI and table skeletons while Webster optimization computes', async () => {
    let resolveTiming!: (plan: WebsterTimingPlan) => void;
    mockFetchOptimalTiming.mockImplementation(
      () => new Promise<WebsterTimingPlan>((resolve) => { resolveTiming = resolve; })
    );

    const { container } = render(
      <WebsterTimingModal
        isOpen={true}
        intersectionId="urn:ngsi-ld:Intersection:PUNE:INT-VN-01"
        intersectionName="Arterial Junction 01"
        onClose={() => {}}
      />
    );

    expect(container.querySelectorAll('.quick-metrics-row-four .metric-box').length).toBe(4);
    expect(container.querySelectorAll('.quick-metrics-row-four .dt-skeleton-line').length).toBe(8);
    expect(container.querySelectorAll('tr.dt-skeleton-table-row').length).toBe(3);

    resolveTiming(SHARED_PHASE_PLAN);
    await waitFor(() => {
      expect(container.querySelectorAll('.quick-metrics-row-four .dt-skeleton-line')).toHaveLength(0);
      expect(container.querySelectorAll('tr.dt-skeleton-table-row')).toHaveLength(0);
    });
  });
});
