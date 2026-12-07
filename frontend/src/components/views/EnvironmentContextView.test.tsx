import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EnvironmentContextView } from './EnvironmentContextView';
import * as api from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    fetchEnvironmentStations: vi.fn(),
    fetchCurrentEnvironment: vi.fn(),
    evaluateEnvironmentAnomaly: vi.fn(),
  };
});

describe('EnvironmentContextView authentic station, fallback, and Isolation Forest wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchEnvironmentStations).mockResolvedValue([
      {
        id: 'ST-TOKYO-01',
        name: 'Shinjuku Regional Atmospheric Station',
        type: 'OPENMETEO_GRID_REFERENCE',
        agency: 'Open-Meteo Coordinate Feed',
        coordinates: [139.6917, 35.6895],
        distanceKm: 0,
        direction: 'ON_CORRIDOR',
        status: 'ONLINE',
        studyAreaId: 'SA-TOKYO',
      },
    ]);
    vi.mocked(api.fetchCurrentEnvironment).mockResolvedValue({
      stationId: 'ST-TOKYO-01',
      stationName: 'Shinjuku Regional Atmospheric Station',
      temperatureC: 24.5,
      humidityPct: 58,
      apparentTempC: null,
      surfacePressureHpa: null,
      windSpeedKmh: 11.2,
      windDir: 'ENE (65°)',
      pm25: 132.0,
      pm10: 190.0,
      no2: 45.0,
      aqi: 308,
      aqiCategory: 'Very Poor',
      determiningPollutant: 'PM2.5',
      sourceMode: 'SIMULATION',
      sourceId: 'diurnal-atmospheric-model:study-area:SA-TOKYO',
      observedAt: '2026-12-07T10:00:00Z',
      anomalyEvaluation: {
        sensorId: 'ST-TOKYO-01',
        sourceMode: 'CALIBRATED',
        isSyntheticBaseline: false,
        baselineSource: 'EMPIRICAL_OBSERVATIONS',
        inputQualityStatus: 'VALID',
        hasImputedFeatures: false,
        imputedFeatures: [],
        isAnomaly: true,
        severity: 'CRITICAL',
        zScore: 5.42,
        isolationScore: -0.612,
        reasons: ['Severe particulate surge: PM2.5=132.0 ug/m3'],
        baselineStats: { pm25Mean: 41.2, pm25Std: 16.75 },
        modelVersion: 'ANOMALY-ISO-V1',
        contaminationRatio: 0.03,
      },
    });
  });

  it('loads dynamic stations via fetchEnvironmentStations, renders backend Isolation Forest stats, omits 948 hPa / temp+1.2 fallbacks, and marks fallback honestly', async () => {
    render(
      <EnvironmentContextView
        sourceMode="SIMULATION"
        activeStudyArea={{
          topologyId: 'topo-tokyo',
          studyAreaId: 'SA-TOKYO',
          version: '1.0.0',
          networkGeojson: { type: 'FeatureCollection', features: [] },
          intersectionsCount: 1,
          roadSegmentsCount: 1,
          isVerified: true,
          canPromoteToAdvisory: true,
          verificationLayers: {},
          calibrationParams: {},
          centerLatitude: 35.6895,
          centerLongitude: 139.6917,
          timezone: 'Asia/Tokyo',
          status: 'ACTIVE',
          createdAt: '2026-12-07T10:00:00Z',
        }}
      />
    );

    await waitFor(() => {
      expect(api.fetchEnvironmentStations).toHaveBeenCalledWith('SA-TOKYO');
      expect(api.fetchCurrentEnvironment).toHaveBeenCalledWith('ST-TOKYO-01', 'SA-TOKYO', false);
    });

    // Authentic empty optional sensors (never temp+1.2 or 948 hPa)
    expect(await screen.findByText('Apparent temp: Not reported')).toBeInTheDocument();
    expect(screen.getByText('Surface Pressure: Not reported')).toBeInTheDocument();
    expect(screen.queryByText(/948 hPa/)).not.toBeInTheDocument();

    // Honest diurnal model badge instead of misleading OPEN-METEO / CAAQMS live badge
    expect(screen.getByText('DIURNAL MODEL FALLBACK')).toBeInTheDocument();
    expect(screen.queryByText('OPEN-METEO / CAAQMS')).not.toBeInTheDocument();

    // Backend Isolation Forest diagnostics rendered instead of hardcoded (pm25-45)/12 client math
    expect(screen.getByText('CALIBRATED (EMPIRICAL)')).toBeInTheDocument();
    expect(screen.getByText(/Z = 5.42 \| Score = -0.612/)).toBeInTheDocument();
    expect(screen.getByText('41.2 µg/m³ (σ=16.8)')).toBeInTheDocument();
    expect(screen.getByText('Outlier (CRITICAL)')).toBeInTheDocument();

    // Refresh bypasses cache via forceRefresh = true
    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));
    await waitFor(() => {
      expect(api.fetchCurrentEnvironment).toHaveBeenCalledWith('ST-TOKYO-01', 'SA-TOKYO', true);
    });
  });
});
