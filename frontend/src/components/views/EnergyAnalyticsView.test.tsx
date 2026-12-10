import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EnergyAnalyticsView } from './EnergyAnalyticsView';
import * as api from '../../services/api';
import { BuildingAsset } from '../../types/twin';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    fetchEnergyTopology: vi.fn(),
    fetchLiveEnergyTelemetry: vi.fn(),
    fetchMicrogridSummary: vi.fn(),
    fetchFeederThermalMargins: vi.fn(),
    fetchEnergyAdvisories: vi.fn(),
    fetchThermalZones: vi.fn(),
    fetchEnergyForecast: vi.fn(),
    fetchMultiHorizonLoadForecast: vi.fn(),
    fetchSolarArrays: vi.fn(),
  };
});

const SAMPLE_BUILDING: BuildingAsset = {
  id: 'urn:ngsi-ld:Building:TEST:BLD-01',
  name: 'Corridor Commercial Complex',
  category: 'COMMERCIAL_RETAIL',
  grossFloorAreaSqMeters: 50000,
  electricalConnection: {
    substation: '22kV Test Feeder',
    sanctionedLoadKVA: 4000,
    contractDemandKW: 3200,
  },
  baselineMetrics: {
    averageDaytimeDemandKW: 2100,
    peakEveningDemandKW: 2800,
    nightBaseDemandKW: 650,
    powerFactor: 0.97,
  },
  provenanceNotice: 'Registered facility metadata',
};

describe('EnergyAnalyticsView non-fabrication and honest telemetry state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchEnergyTopology).mockResolvedValue({
      studyAreaId: 'SA-TEST',
      totalNodes: 0,
      generatedAt: '2026-10-23T12:00:00Z',
      substation: null,
    });
    vi.mocked(api.fetchLiveEnergyTelemetry).mockResolvedValue([]);
    vi.mocked(api.fetchMicrogridSummary).mockResolvedValue({
      gridImportKw: 1850,
      solarGenerationKw: 420,
      bessPowerKw: -120,
      bessStateOfChargePct: 68,
      evChargingLoadKw: 180,
      buildingLoadKw: 1490,
      netPowerFactor: 0.985,
      frequencyHz: null,
      evActivePlugs: null,
      evTotalPlugs: null,
      solarIrradianceWm2: null,
      renewableSelfConsumptionPct: 100,
      carbonOffsetKgPerHour: 344.4,
      sourceMode: 'SIMULATION',
      qualityStatus: 'VALID',
      observedAt: '2026-10-23T12:00:00Z',
    });
    vi.mocked(api.fetchFeederThermalMargins).mockResolvedValue([]);
    vi.mocked(api.fetchEnergyAdvisories).mockResolvedValue([]);
    vi.mocked(api.fetchThermalZones).mockResolvedValue([]);
    vi.mocked(api.fetchEnergyForecast).mockResolvedValue({
      entityId: SAMPLE_BUILDING.id,
      entityType: 'Building',
      predictedValue: 2050,
      unit: 'kW',
      confidenceLower: 1900,
      confidenceUpper: 2200,
      modelVersion: 'energy-xgb-test',
      generatedAt: '2026-10-23T12:00:00Z',
      sourceMode: 'PREDICTED',
      topFeatures: [],
    });
    vi.mocked(api.fetchMultiHorizonLoadForecast).mockResolvedValue({
      buildingId: SAMPLE_BUILDING.id,
      forecastGeneratedAt: '2026-10-23T12:00:00Z',
      capacityKw: 3200,
      horizons: [],
      topFeatures: [],
      provenance: {
        sourceMode: 'PREDICTED',
        qualityStatus: 'VALID',
        modelVersion: 'xgb-v2',
      },
      advisoryNotice: 'Advisory only',
    });
    vi.mocked(api.fetchSolarArrays).mockResolvedValue([]);
  });

  it('does not fabricate frequency 50.02 Hz, plug count guesses, or clock-hour currentKw when telemetry is missing', async () => {
    render(
      <EnergyAnalyticsView
        sourceMode="SIMULATION"
        energyEntities={[SAMPLE_BUILDING]}
        liveStates={{}}
      />
    );

    expect(
      await screen.findByText('Plug telemetry awaiting sensor update')
    ).toBeInTheDocument();
    expect(screen.queryByText('50.02 Hz')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load Forecast' }));

    expect(await screen.findByText('Corridor Commercial Complex (50,000 m² GFA)')).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting telemetry').length).toBeGreaterThanOrEqual(2);

    await waitFor(() => {
      expect(api.fetchEnergyForecast).toHaveBeenCalledWith(SAMPLE_BUILDING.id, undefined);
    });
  });

  it('scopes all energy API calls by activeStudyArea and hides Pune fallback facilities for non-reference corridors', async () => {
    vi.mocked(api.fetchEnergyTopology).mockResolvedValue({
      studyAreaId: 'SA-LONDON-CUSTOM',
      totalNodes: 0,
      generatedAt: '2026-10-23T12:00:00Z',
      substation: null,
    });
    vi.mocked(api.fetchMicrogridSummary).mockResolvedValue({
      gridImportKw: 0,
      solarGenerationKw: 0,
      bessPowerKw: 0,
      bessStateOfChargePct: 0,
      evChargingLoadKw: 0,
      buildingLoadKw: 0,
      netPowerFactor: 0,
      frequencyHz: null,
      evActivePlugs: null,
      evTotalPlugs: null,
      solarIrradianceWm2: null,
      renewableSelfConsumptionPct: 0,
      carbonOffsetKgPerHour: 0,
      sourceMode: 'SIMULATION',
      qualityStatus: 'DEGRADED',
      observedAt: '2026-10-23T12:00:00Z',
    });

    render(
      <EnergyAnalyticsView
        sourceMode="SIMULATION"
        energyEntities={[]}
        activeStudyArea={{
          topologyId: 'topo-london',
          studyAreaId: 'SA-LONDON-CUSTOM',
          version: '1.0.0',
          networkGeojson: { type: 'FeatureCollection', features: [] },
          intersectionsCount: 2,
          roadSegmentsCount: 4,
          isVerified: true,
          canPromoteToAdvisory: true,
          verificationLayers: {},
          calibrationParams: {},
          centerLatitude: 51.5074,
          centerLongitude: -0.1278,
          timezone: 'Europe/London',
          status: 'ACTIVE',
          createdAt: '2026-10-23T12:00:00Z',
        }}
        liveStates={{}}
      />
    );

    await waitFor(() => {
      expect(api.fetchEnergyTopology).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
      expect(api.fetchLiveEnergyTelemetry).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
      expect(api.fetchMicrogridSummary).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
      expect(api.fetchFeederThermalMargins).toHaveBeenCalledWith(undefined, 'SA-LONDON-CUSTOM');
    });

    expect(
      await screen.findByText(/No electrical distribution nodes are registered for study area/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Building Comfort' }));
    await waitFor(() => {
      expect(api.fetchThermalZones).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
    });
    expect(screen.queryByRole('button', { name: 'Phoenix' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Solitaire' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load Forecast' }));
    await waitFor(() => {
      expect(api.fetchSolarArrays).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
    });
    expect(screen.getByText(/No registered building facilities available in active energy context/i)).toBeInTheDocument();
  });

  it('renders the simplified Plain-Language Bar controls and Details caveat pill without source badge or layout toggle', async () => {
    render(
      <EnergyAnalyticsView
        sourceMode="SIMULATION"
        energyEntities={[SAMPLE_BUILDING]}
        liveStates={{}}
      />
    );

    expect(await screen.findByText('Energy & Grid')).toBeInTheDocument();
    expect(screen.queryByText(/Source:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Layout:/i })).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Network Map' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Building Comfort' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load Forecast' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Diagram' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tree' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Demand Response' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: /Sim Clock/i })).toBeInTheDocument();

    const detailsBtn = screen.getByRole('button', { name: 'Details' });
    fireEvent.click(detailsBtn);
    expect(await screen.findByRole('dialog', { name: 'Model, Protocol & Advisory Details' })).toBeInTheDocument();

    expect(screen.getByText('Total Corridor Load')).toBeInTheDocument();
    expect(screen.getByText('Supply Mix')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Power Balance' })).not.toBeInTheDocument();
  });
});
