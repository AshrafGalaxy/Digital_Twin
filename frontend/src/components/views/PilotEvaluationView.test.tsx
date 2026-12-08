import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PilotEvaluationView } from './PilotEvaluationView';
import * as api from '../../services/api';
import { StudyAreaTopology } from '../../types/twin';

vi.mock('../../services/api', () => ({
  fetchEvaluationBenchmarks: vi.fn(),
  fetchExecutiveSummary: vi.fn(),
  fetchExecutiveSummaryMarkdown: vi.fn(),
  fetchCorridorBundle: vi.fn(),
}));

const CUSTOM_STUDY_AREA: StudyAreaTopology = {
  topologyId: 'topo-custom-corridor',
  studyAreaId: 'urn:ngsi-ld:StudyArea:TEST:CUSTOM-CORRIDOR',
  version: '1.0.0',
  centerLatitude: 19.076,
  centerLongitude: 72.877,
  intersectionsCount: 1,
  roadSegmentsCount: 2,
  isVerified: true,
  canPromoteToAdvisory: true,
  verificationLayers: {
    imported_base_map: true,
    verified_network: true,
    connected_devices: false,
    safety_policy: true,
    calibration: false,
  },
  calibrationParams: {},
  networkGeojson: { type: 'FeatureCollection', features: [] },
  timezone: 'UTC',
  status: 'ACTIVE',
  createdAt: '2026-12-07T00:00:00Z',
};

describe('PilotEvaluationView BUG-84 dynamic horizons, asset audit, and error separation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('scopes API calls by activeStudyArea, omits fake 30m/60m placeholder rows, and renders dynamic Tab 3 assets', async () => {
    vi.mocked(api.fetchEvaluationBenchmarks).mockResolvedValue({
      studyAreaId: CUSTOM_STUDY_AREA.studyAreaId,
      splitRatioPct: '80/10/10',
      horizons: {
        '15m': {
          horizonMinutes: 15,
          label: '15-Minute Horizon',
          targetLabel: 'Arterial Speed',
          unit: 'km/h',
          modelMae: 2.34,
          persistenceMae: 3.55,
          skillScore: 0.341,
          improvementPct: 34.1,
          r2Score: 0.86,
        },
      },
      buildingEnergy: {
        status: 'NO_FACILITY_DATA',
        facilityName: 'No instrumented facilities in active corridor',
        modelMae: null,
        persistenceMae: null,
        unit: 'kW',
      },
      conformalCoverage: {
        target90: { empiricalCoveragePct: 90.5, halfWidthKmh: 4.12 },
        target95: { empiricalCoveragePct: 95.1, halfWidthKmh: 5.24 },
      },
      databaseTelemetryEvaluation: {
        traffic15m: { status: 'NO_TELEMETRY', rawObservationCount: 0, usableWindowCount: 0, minimumRequiredWindows: 5 },
        energy60m: { status: 'NO_TELEMETRY', rawObservationCount: 0, usableWindowCount: 0, minimumRequiredWindows: 5 },
      },
    });

    vi.mocked(api.fetchExecutiveSummary).mockResolvedValue({
      reportId: 'REP-CUSTOM-CORRIDOR-20261207',
      studyAreaId: CUSTOM_STUDY_AREA.studyAreaId,
      generatedAt: '2026-12-07T12:00:00Z',
      corridor: {
        studyAreaId: CUSTOM_STUDY_AREA.studyAreaId,
        isReferencePilot: false,
        name: 'Metro Arterial Corridor',
        boundary: 'Custom Junction A <-> Custom Junction B',
        lengthKm: 2.4,
        city: 'MetroCity',
        physicalAssets: {
          signalizedIntersections: 1,
          roadSegments: 2,
          trafficSensors: 0,
          environmentalStations: 0,
          commercialBuildings: 0,
        },
        assets: [
          {
            id: 'urn:ngsi-ld:Intersection:CUSTOM:JCT-A',
            shortId: 'JCT-A',
            entityType: 'Intersection',
            name: 'Custom Junction A (JCT-A)',
            subtitle: '4-phase actuated controller',
            spec: 'Signalized Node',
          },
        ],
      },
      provenanceAudit: {
        sourceModes: { LIVE: 0, REPLAY: 2, SIMULATION: 0, PREDICTED: 1 },
        quarantinedObservationsCount: 2,
      },
      advisoryInterventions: { totalActive: 0, criticalCount: 0, warningCount: 0, advisories: [] },
    });

    vi.mocked(api.fetchExecutiveSummaryMarkdown).mockResolvedValue('# Metro Briefing');

    render(<PilotEvaluationView activeStudyArea={CUSTOM_STUDY_AREA} />);

    await waitFor(() => {
      expect(api.fetchEvaluationBenchmarks).toHaveBeenCalledWith(CUSTOM_STUDY_AREA.studyAreaId);
      expect(api.fetchExecutiveSummary).toHaveBeenCalledWith(CUSTOM_STUDY_AREA.studyAreaId);
      expect(api.fetchExecutiveSummaryMarkdown).toHaveBeenCalledWith(CUSTOM_STUDY_AREA.studyAreaId);
    });

    expect(screen.queryByText('No trained model for this horizon')).not.toBeInTheDocument();
    expect(screen.getByText('15-Minute Horizon')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Corridor Provenance & Asset Audit/i }));
    await waitFor(() => {
      expect(screen.getByText('Custom Junction A (JCT-A)')).toBeInTheDocument();
    });
    expect(screen.getByText('2 QUARANTINED')).toBeInTheDocument();
    expect(screen.queryByText(/Viman Nagar Chowk/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Phoenix Marketcity/i)).not.toBeInTheDocument();
  });

  it('separates executive report fetch failure from nominal no-advisories banner', async () => {
    vi.mocked(api.fetchEvaluationBenchmarks).mockRejectedValue(new Error('Evaluation service offline'));
    vi.mocked(api.fetchExecutiveSummary).mockRejectedValue(new Error('Evaluation service offline'));
    vi.mocked(api.fetchExecutiveSummaryMarkdown).mockRejectedValue(new Error('Evaluation service offline'));

    render(<PilotEvaluationView activeStudyArea={CUSTOM_STUDY_AREA} />);

    await waitFor(() => {
      expect(screen.getByText('Evaluation service offline')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Executive Briefing Document/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/Unable to verify advisory intervention status because the executive briefing failed to load/i)
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/System telemetry within nominal operating parameters/i)).not.toBeInTheDocument();
  });

  it('shows contextual stage progress banner and skeleton states while evaluation benchmarks resolve', async () => {
    let resolveBench!: (value: any) => void;
    vi.mocked(api.fetchEvaluationBenchmarks).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBench = resolve;
        })
    );
    vi.mocked(api.fetchExecutiveSummary).mockResolvedValue({
      reportId: 'REP-FAST',
      corridor: { physicalAssets: {}, assets: [] },
      provenanceAudit: { sourceModes: {} },
      advisoryInterventions: { totalActive: 0, advisories: [] },
    });
    vi.mocked(api.fetchExecutiveSummaryMarkdown).mockResolvedValue('# Fast Report');

    const { container } = render(<PilotEvaluationView activeStudyArea={CUSTOM_STUDY_AREA} />);

    expect(screen.getByTestId('contextual-loading-banner')).toBeInTheDocument();
    expect(screen.getByText(/Computing Model Evaluation & Corridor Report/i)).toBeInTheDocument();
    expect(screen.getByText(/ML Holdout & DB Windows/i)).toBeInTheDocument();
    expect(container.querySelectorAll('tr.dt-skeleton-table-row').length).toBeGreaterThan(0);

    resolveBench({
      studyAreaId: CUSTOM_STUDY_AREA.studyAreaId,
      horizons: {},
      buildingEnergy: { status: 'NO_FACILITY_DATA' },
      databaseTelemetryEvaluation: { traffic15m: { status: 'NO_TELEMETRY' } },
    });

    await waitFor(() => {
      expect(screen.queryByTestId('contextual-loading-banner')).not.toBeInTheDocument();
      expect(container.querySelectorAll('tr.dt-skeleton-table-row')).toHaveLength(0);
    });
  });
});
