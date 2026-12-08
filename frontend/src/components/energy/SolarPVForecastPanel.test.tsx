import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { SolarPVForecastPanel } from './SolarPVForecastPanel';
import * as api from '../../services/api';

vi.mock('../../services/api', () => ({
  fetchSolarArrays: vi.fn(),
  fetchSolarPVForecast: vi.fn(),
  evaluateSolarPerformance: vi.fn(),
}));

describe('SolarPVForecastPanel authentic PR evaluation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchSolarArrays).mockResolvedValue([
      {
        arrayId: 'AST-PV-01',
        facilityId: 'FAC-01',
        inverterId: 'INV-01',
        collectorAreaSqm: 6500,
        nominalEfficiency: 0.185,
        thermalDeratingCoeff: 0.004,
        tiltDegrees: 18,
        azimuthDegrees: 180,
        ratedPeakPowerKw: 1200,
      },
    ]);
    vi.mocked(api.fetchSolarPVForecast).mockResolvedValue({
      arrayId: 'AST-PV-01',
      facilityId: 'FAC-01',
      inverterId: 'INV-01',
      forecastGeneratedAt: '2026-10-23T06:00:00Z',
      sourceMode: 'SIMULATION',
      qualityStatus: 'VALID',
      ratedPeakPowerKw: 1200,
      collectorAreaSqm: 6500,
      nominalEfficiency: 0.185,
      thermalDeratingCoeff: 0.004,
      peakExpectedPowerKw: 980,
      dailyExpectedEnergyKwh: 5200,
      advisoryNotice: 'Advisory only',
      horizons: [],
      curve24h: [
        {
          horizonMinutes: 60,
          targetTimestamp: '2026-10-23T12:00:00Z',
          localHour: 12,
          ghiWPerSqm: 820,
          poaIrradianceWPerSqm: 845,
          ambientTemperatureC: 31,
          cellTemperatureC: 54,
          thermalDeratingFactor: 0.884,
          thermalDeratingLossPct: 11.6,
          expectedPowerKw: 865,
          isDaylight: true,
        },
      ],
    });
  });

  it('does not render PR Stress slider or call evaluateSolarPerformance without observed PV telemetry', async () => {
    render(<SolarPVForecastPanel activeFacilityId="FAC-01" liveTelemetryMap={{}} />);

    expect(
      await screen.findByText(/Awaiting observed inverter active power and irradiance sensor sample/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/PR Stress/i)).not.toBeInTheDocument();
    expect(api.evaluateSolarPerformance).not.toHaveBeenCalled();
  });

  it('calls evaluateSolarPerformance using authentic live PV telemetry when present', async () => {
    vi.mocked(api.evaluateSolarPerformance).mockResolvedValue({
      arrayId: 'AST-PV-01',
      facilityId: 'FAC-01',
      inverterId: 'INV-01',
      evaluatedAt: '2026-10-23T12:00:00Z',
      measuredPowerKw: 790,
      expectedPhysicalPowerKw: 865,
      ghiWPerSqm: 810,
      ambientTemperatureC: 31,
      windSpeedMs: 2.5,
      cellTemperatureC: 54,
      thermalDeratingFactor: 0.884,
      thermalDeratingLossPct: 11.6,
      performanceRatio: 0.913,
      diagnosticStatus: 'NOMINAL',
      advisoryAction: 'Array performing within nominal tolerance.',
      sourceMode: 'SIMULATION',
      nonActuationDisclaimer: 'Advisory only',
    });

    render(
      <SolarPVForecastPanel
        activeFacilityId="FAC-01"
        liveTelemetryMap={{
          'AST-PV-01': {
            assetId: 'AST-PV-01',
            nodeType: 'SOLAR_PV',
            activePowerKw: 790,
            reactivePowerKvar: 0,
            apparentPowerKva: 790,
            powerFactor: 1.0,
            voltageV: 415,
            currentA: 1100,
            frequencyHz: 50.0,
            voltageUnbalancePct: 0.2,
            currentUnbalancePct: 0.5,
            deviceMetrics: { irradianceWm2: 810 },
            observedAt: '2026-10-23T12:00:00Z',
            sourceMode: 'SIMULATION',
            qualityStatus: 'VALID',
          },
        }}
      />
    );

    await waitFor(() => {
      expect(api.evaluateSolarPerformance).toHaveBeenCalledWith(
        'AST-PV-01',
        expect.objectContaining({
          measuredKw: 790,
          ghiWPerSqm: 810,
        })
      );
    });
    expect(await screen.findByText('91.3%')).toBeInTheDocument();
  });

  it('renders structured solar curve skeleton cards while initial irradiance forecast resolves', async () => {
    let resolveForecast!: (val: any) => void;
    vi.mocked(api.fetchSolarPVForecast).mockImplementation(
      () => new Promise((resolve) => { resolveForecast = resolve; })
    );

    const { container } = render(<SolarPVForecastPanel activeFacilityId="FAC-01" liveTelemetryMap={{}} />);

    await waitFor(() => {
      expect(api.fetchSolarPVForecast).toHaveBeenCalled();
    });
    expect(container.querySelectorAll('.dt-skeleton-line').length).toBeGreaterThanOrEqual(3);

    resolveForecast({
      arrayId: 'AST-PV-01',
      facilityId: 'FAC-01',
      inverterId: 'INV-01',
      forecastGeneratedAt: '2026-10-23T06:00:00Z',
      sourceMode: 'SIMULATION',
      qualityStatus: 'VALID',
      ratedPeakPowerKw: 1200,
      collectorAreaSqm: 6500,
      nominalEfficiency: 0.185,
      thermalDeratingCoeff: 0.004,
      peakExpectedPowerKw: 980,
      dailyExpectedEnergyKwh: 5200,
      advisoryNotice: 'Advisory only',
      horizons: [],
      curve24h: [
        {
          horizonMinutes: 60,
          targetTimestamp: '2026-10-23T12:00:00Z',
          localHour: 12,
          ghiWPerSqm: 820,
          poaIrradianceWPerSqm: 845,
          ambientTemperatureC: 31,
          cellTemperatureC: 54,
          thermalDeratingFactor: 0.884,
          thermalDeratingLossPct: 11.6,
          expectedPowerKw: 865,
          isDaylight: true,
        },
      ],
    });

    await waitFor(() => {
      expect(container.querySelectorAll('.dt-skeleton-line')).toHaveLength(0);
    });
  });
});
