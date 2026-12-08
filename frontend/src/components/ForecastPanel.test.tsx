import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForecastPanel } from './ForecastPanel';
import * as api from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchTrafficForecast: vi.fn(),
    fetchEnergyForecast: vi.fn(),
  };
});

describe('ForecastPanel multi-horizon speed selector (ENH-10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defaults to 15m and re-fetches 30m and 60m arterial speed forecasts when selected', async () => {
    vi.mocked(api.fetchTrafficForecast).mockImplementation(async (segId, _cur, horizon = 15) => ({
      entityId: segId,
      targetMetric: 'averageSpeedKmh',
      sourceMode: 'PREDICTED',
      generatedAt: '2026-12-07T14:00:00Z',
      targetTimestamp: '2026-12-07T14:30:00Z',
      horizonMinutes: horizon,
      predictedValue: horizon === 15 ? 29.4 : horizon === 30 ? 31.2 : 34.0,
      confidenceLower: 24.0,
      confidenceUpper: 38.0,
      unit: 'km/h',
      modelVersion: horizon === 15 ? 'traffic-xgb-v1' : `traffic-xgb-v1-${horizon}m`,
      inputQualityStatus: 'VALID',
      baselineComparison: {
        persistenceValue: 28.0,
        modelTestMae: 2.9,
        persistenceMae: 4.3,
        accuracyGainPct: 32.5,
      },
      localityNotice: 'Calibrated simulation series.',
    }));

    render(
      <ForecastPanel
        entityType="RoadSegment"
        entityId="urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
        currentValue={28.0}
      />
    );

    await waitFor(() => {
      expect(api.fetchTrafficForecast).toHaveBeenCalledWith(
        'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
        28.0,
        15
      );
    });
    expect(screen.getByText('15-Min Speed Forecast')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '30m' }));
    await waitFor(() => {
      expect(api.fetchTrafficForecast).toHaveBeenCalledWith(
        'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
        28.0,
        30
      );
    });
    expect(screen.getByText('30-Min Speed Forecast')).toBeInTheDocument();
    expect(screen.getByText('traffic-xgb-v1-30m')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '60m' }));
    await waitFor(() => {
      expect(api.fetchTrafficForecast).toHaveBeenCalledWith(
        'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
        28.0,
        60
      );
    });
    expect(screen.getByText('60-Min Speed Forecast')).toBeInTheDocument();
    expect(screen.getByText('traffic-xgb-v1-60m')).toBeInTheDocument();
  });

  it('displays predictive inference skeleton while initial forecast resolves', async () => {
    let resolveForecast!: (val: any) => void;
    vi.mocked(api.fetchTrafficForecast).mockImplementation(
      () => new Promise((resolve) => { resolveForecast = resolve; })
    );

    const { container } = render(
      <ForecastPanel
        entityType="RoadSegment"
        entityId="urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01"
        currentValue={28.0}
      />
    );

    expect(container.querySelector('.forecast-container.forecast-panel-loading')).not.toBeNull();
    expect(container.querySelectorAll('.forecast-hero-card .dt-skeleton-line').length).toBeGreaterThanOrEqual(3);

    await waitFor(() => {
      expect(api.fetchTrafficForecast).toHaveBeenCalled();
    });

    resolveForecast({
      entityId: 'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01',
      targetMetric: 'averageSpeedKmh',
      sourceMode: 'PREDICTED',
      generatedAt: '2026-12-07T14:00:00Z',
      targetTimestamp: '2026-12-07T14:15:00Z',
      horizonMinutes: 15,
      predictedValue: 29.4,
      confidenceLower: 24.0,
      confidenceUpper: 35.0,
      unit: 'km/h',
      modelVersion: 'traffic-xgb-v1',
      inputQualityStatus: 'VALID',
      localityNotice: 'Calibrated simulation series.',
    });

    await waitFor(() => {
      expect(container.querySelectorAll('.dt-skeleton-line')).toHaveLength(0);
    });
    expect(screen.getByText('15-Min Speed Forecast')).toBeInTheDocument();
  });
});
