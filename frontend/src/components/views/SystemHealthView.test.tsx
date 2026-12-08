import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SystemHealthView } from './SystemHealthView';
import * as api from '../../services/api';
import { StudyAreaTopology } from '../../types/twin';

vi.mock('../../services/api', () => ({
  getWsStreamUrl: () => 'ws://localhost:8000/ws/telemetry',
  fetchSystemHealth: vi.fn(),
  fetchDatasetManifests: vi.fn(),
  fetchDatasetManifest: vi.fn(),
  fetchQuarantineQueue: vi.fn(),
  fetchTrafficRollups: vi.fn(),
  fetchStreamerStatus: vi.fn(),
  fetchFeatureDrift: vi.fn().mockResolvedValue({
    overallStatus: 'STABLE',
    maxPsi: 0.04,
    driftedFeaturesCount: 0,
    warningFeaturesCount: 0,
    driftedFeatures: [],
    warningFeatures: [],
    perFeatureMetrics: {},
  }),
  fetchShmStructures: vi.fn().mockResolvedValue([]),
  controlStreamer: vi.fn(),
}));

vi.mock('../studyArea/StudyAreaOnboardingPanel', () => ({
  StudyAreaOnboardingPanel: () => <div data-testid="mock-onboarding-panel" />,
}));

const CUSTOM_AREA: StudyAreaTopology = {
  topologyId: 'topo-custom-health',
  studyAreaId: 'urn:ngsi-ld:StudyArea:TEST:HEALTH-AREA',
  version: '1.0.0',
  networkGeojson: { type: 'FeatureCollection', features: [] },
  intersectionsCount: 1,
  roadSegmentsCount: 2,
  isVerified: true,
  canPromoteToAdvisory: true,
  verificationLayers: {},
  calibrationParams: {},
  centerLatitude: 19.0,
  centerLongitude: 72.8,
  timezone: 'UTC',
  status: 'ACTIVE',
  createdAt: '2026-12-07T00:00:00Z',
};

describe('SystemHealthView BUG-86 dynamic metrics, real rollups, and error propagation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchFeatureDrift).mockResolvedValue({
      overallStatus: 'STABLE',
      maxPsi: 0.04,
      driftedFeaturesCount: 0,
      warningFeaturesCount: 0,
      driftedFeatures: [],
      warningFeatures: [],
      perFeatureMetrics: {},
    });
    vi.mocked(api.fetchShmStructures).mockResolvedValue([]);
  });

  it('scopes health by activeStudyArea and renders dynamic tables, rollups, and live feed counts', async () => {
    vi.mocked(api.fetchSystemHealth).mockResolvedValue({
      status: 'HEALTHY',
      version: '1.0.0',
      subsystems: {
        database: true,
        databaseBackend: 'postgresql',
        databaseTablesCount: 45,
        mlTrafficModel: true,
        mlEnergyModel: true,
        trainedHorizonsSummary: '15m Speed / 60m Load',
        simulationEngine: true,
        scenarioTemplatesCount: 3,
        activeAdvisoriesCount: 0,
        quarantinedEventsCount: 0,
        telemetryStreamerActive: true,
        telemetryStreamerPaused: false,
        telemetryStreamerTicks: 12,
        mqttBrokerHost: '127.0.0.1:1883',
        mqttBrokerConnected: false,
        schemaCompliancePct: 100,
        activeRoadSegmentsCount: 0,
        activeSensorsCount: 0,
        activeLiveFeedsCount: 3,
      },
    });
    vi.mocked(api.fetchDatasetManifests).mockResolvedValue({
      catalogVersion: '1.1.0',
      updatedAt: '2026-12-07T14:00:00Z',
      studyArea: CUSTOM_AREA.studyAreaId,
      totalDatasets: 1,
      datasets: [
        {
          id: 'D-01',
          manifestId: 'D-01-OSM',
          name: 'OpenStreetMap Geometry',
          localityClassification: 'PILOT_LOCAL',
          sourceMode: 'REPLAY',
          license: 'ODbL 1.0',
          intendedUse: 'Network topology',
        },
      ],
    });
    vi.mocked(api.fetchQuarantineQueue).mockResolvedValue({
      totalQuarantined: 0,
      reasonsBreakdown: {},
      dataHonestyStatus: 'CLEAN',
      records: [],
    });
    vi.mocked(api.fetchTrafficRollups).mockResolvedValue({
      totalRecords: 18,
      hoursAgo: 12,
      rollups: [],
    });
    vi.mocked(api.fetchStreamerStatus).mockResolvedValue({
      isRunning: true,
      isPaused: false,
      ticksCount: 12,
      intervalSec: 5,
      sourceMode: 'SIMULATION',
    });

    render(
      <SystemHealthView
        wsConnected={true}
        streamState="connected"
        sourceMode="SIMULATION"
        lastUpdated="2026-12-07T14:00:00Z"
        activeStudyArea={CUSTOM_AREA}
      />
    );

    await waitFor(() => {
      expect(api.fetchSystemHealth).toHaveBeenCalledWith(CUSTOM_AREA.studyAreaId);
    });
    expect(screen.getByText(/45 schema tables/i)).toBeInTheDocument();
    expect(screen.getByText('18 rollup windows')).toBeInTheDocument();
    expect(screen.getByText('3 Active')).toBeInTheDocument();
    expect(screen.getByText('0 Sensors / 0 Segments')).toBeInTheDocument();
    expect(screen.getByText('15m Speed / 60m Load')).toBeInTheDocument();
    expect(screen.queryByText('15m Traffic / 60m Energy')).not.toBeInTheDocument();
  });

  it('surfaces HTTP 401/403 errors from catalog, rollups, and streamer actions cleanly', async () => {
    vi.mocked(api.fetchSystemHealth).mockResolvedValue({
      status: 'HEALTHY',
      version: '1.0.0',
      subsystems: {
        database: true,
        databaseTablesCount: 45,
        mlTrafficModel: true,
        mlEnergyModel: true,
        simulationEngine: true,
        activeRoadSegmentsCount: 10,
        activeSensorsCount: 4,
      },
    });
    vi.mocked(api.fetchDatasetManifests).mockRejectedValue(
      new Error('HTTP 403: Operational clearance required for catalog access.')
    );
    vi.mocked(api.fetchQuarantineQueue).mockResolvedValue({
      totalQuarantined: 0,
      reasonsBreakdown: {},
      dataHonestyStatus: 'CLEAN',
      records: [],
    });
    vi.mocked(api.fetchTrafficRollups).mockRejectedValue(
      new Error('HTTP 401: Rollup query unauthorized.')
    );
    vi.mocked(api.fetchStreamerStatus).mockResolvedValue({
      isRunning: true,
      isPaused: false,
      ticksCount: 5,
      intervalSec: 5,
      sourceMode: 'SIMULATION',
    });
    vi.mocked(api.controlStreamer).mockRejectedValue(
      new Error('HTTP 401: Authentication required to control telemetry streamer.')
    );

    render(
      <SystemHealthView
        wsConnected={true}
        streamState="connected"
        sourceMode="SIMULATION"
        lastUpdated="2026-12-07T14:00:00Z"
        activeStudyArea={CUSTOM_AREA}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('HTTP 403: Operational clearance required for catalog access.')
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Dataset governance catalog unavailable due to an API error.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tick Now' }));
    await waitFor(() => {
      expect(
        screen.getByText('HTTP 401: Authentication required to control telemetry streamer.')
      ).toBeInTheDocument();
    });
  });

  it('shows initial KPI and table skeletons while health and catalog requests are pending and transitions cleanly', async () => {
    let resolveHealth!: (value: any) => void;
    let resolveCatalog!: (value: any) => void;
    vi.mocked(api.fetchSystemHealth).mockImplementation(
      () => new Promise((resolve) => { resolveHealth = resolve; })
    );
    vi.mocked(api.fetchDatasetManifests).mockImplementation(
      () => new Promise((resolve) => { resolveCatalog = resolve; })
    );
    vi.mocked(api.fetchQuarantineQueue).mockResolvedValue({
      totalQuarantined: 0,
      reasonsBreakdown: {},
      dataHonestyStatus: 'CLEAN',
      records: [],
    });
    vi.mocked(api.fetchTrafficRollups).mockResolvedValue({ totalRecords: 0, hoursAgo: 12, rollups: [] });
    vi.mocked(api.fetchStreamerStatus).mockResolvedValue({
      isRunning: true,
      isPaused: false,
      ticksCount: 1,
      intervalSec: 5,
      sourceMode: 'SIMULATION',
    });

    const { container } = render(
      <SystemHealthView
        wsConnected={true}
        streamState="connected"
        sourceMode="SIMULATION"
        lastUpdated="2026-12-07T14:00:00Z"
        activeStudyArea={CUSTOM_AREA}
      />
    );

    expect(container.querySelectorAll('.eval-kpi-grid .dt-skeleton-line').length).toBeGreaterThanOrEqual(4);
    expect(container.querySelectorAll('table.analytics-table .dt-skeleton-line').length).toBeGreaterThanOrEqual(6);
    expect(container.querySelectorAll('tr.dt-skeleton-table-row').length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('Degraded / Offline')).not.toBeInTheDocument();
    expect(screen.getByText('Schema Compliance (NGSI-LD)')).toBeInTheDocument();

    resolveHealth({
      status: 'HEALTHY',
      version: '1.0.0',
      subsystems: {
        database: true,
        databaseTablesCount: 45,
        mlTrafficModel: true,
        mlEnergyModel: true,
        simulationEngine: true,
      },
    });
    resolveCatalog({
      catalogVersion: '1.1.0',
      updatedAt: '2026-12-07T14:00:00Z',
      studyArea: CUSTOM_AREA.studyAreaId,
      totalDatasets: 0,
      datasets: [],
    });

    await waitFor(() => {
      expect(container.querySelectorAll('.eval-kpi-grid .dt-skeleton-line')).toHaveLength(0);
      expect(container.querySelectorAll('tr.dt-skeleton-table-row')).toHaveLength(0);
    });
    expect(screen.getByText('No dataset manifests returned by catalog service.')).toBeInTheDocument();
  });
});
