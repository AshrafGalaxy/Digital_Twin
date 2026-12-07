import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ScenarioStudioView } from './ScenarioStudioView';
import * as api from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    fetchScenarioTemplates: vi.fn(),
    fetchRecentScenarioRuns: vi.fn(),
    runScenario: vi.fn(),
    proposeAdvisoryFromScenarioRun: vi.fn(),
  };
});

describe('ScenarioStudioView BUG-83 parameter wiring, engine honesty, and guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchScenarioTemplates).mockResolvedValue([
      {
        id: 'SCEN-BASE-01',
        name: 'Peak Fixed-Time Baseline (SA-BERLIN)',
        description: 'Baseline run',
        category: 'MOBILITY_SIGNAL',
        parametersSchema: {},
        defaultParameters: { demandMultiplier: 1.0, randomSeed: 42 },
      },
      {
        id: 'SCEN-TSP-01',
        name: 'Multimodal Transit Signal Priority (SA-BERLIN)',
        description: 'TSP priority',
        category: 'MOBILITY_TRANSIT',
        parametersSchema: {},
        defaultParameters: { maxGreenExtensionSec: 12, greenExtensionSec: 12, demandMultiplier: 1.0, randomSeed: 42 },
      },
    ]);
    vi.mocked(api.fetchRecentScenarioRuns).mockResolvedValue([]);
  });

  it('sends maxGreenExtensionSec & studyAreaId for SCEN-TSP-01, labels kinematic fallback honestly, and avoids saved on added delay', async () => {
    vi.mocked(api.runScenario).mockResolvedValueOnce({
      runId: 'urn:ngsi-ld:ScenarioRun:SA-BERLIN:ABCD1234',
      templateId: 'SCEN-TSP-01',
      studyAreaId: 'SA-BERLIN',
      name: 'Multimodal Transit Signal Priority',
      status: 'COMPLETED',
      sourceMode: 'SIMULATION',
      engineUsed: 'CALIBRATED_KINEMATIC_FALLBACK',
      governanceNotice: 'SIMULATION ONLY',
      randomSeed: 42,
      networkVersion: 'corridor_sa-berlin_v1.0',
      demandVersion: 'evening_peak_v1.0',
      executedAt: '2026-12-07T12:00:00Z',
      parameters: { maxGreenExtensionSec: 12, greenExtensionSec: 12, demandMultiplier: 1.0, randomSeed: 42 },
      baseline: {
        templateId: 'SCEN-BASE-01',
        kpis: {
          average_travel_time_sec: 140,
          average_delay_sec: 46,
          p95_queue_length_meters: 190,
          throughput_veh_per_hour: 1850,
          bus_average_delay_sec: 40,
          total_person_delay_hours: 18.0,
          transit_punctuality_score: 0.72,
        },
      },
      intervention: {
        templateId: 'SCEN-TSP-01',
        kpis: {
          average_travel_time_sec: 132,
          average_delay_sec: 38,
          p95_queue_length_meters: 165,
          throughput_veh_per_hour: 1980,
          bus_average_delay_sec: 45.4,
          total_person_delay_hours: 19.2,
          transit_punctuality_score: 0.85,
        },
      },
      deltas: {
        travel_time_delta_pct: -5.7,
        travel_time_saved_sec: 8.0,
        delay_delta_pct: -17.4,
        delay_saved_sec: 8.0,
        queue_length_delta_pct: -13.2,
        queue_reduced_meters: 25.0,
        throughput_delta_pct: 7.0,
        additional_throughput_vph: 130.0,
        bus_delay_delta_pct: 13.5,
        bus_delay_saved_sec: -5.4,
        person_delay_delta_pct: 6.7,
        person_delay_saved_hours: -1.2,
        overall_verdict: 'NEUTRAL_OR_MARGINAL',
      },
    });

    render(
      <ScenarioStudioView
        activeStudyArea={{
          topologyId: 'topo-berlin',
          studyAreaId: 'SA-BERLIN',
          version: '1.0.0',
          networkGeojson: { type: 'FeatureCollection', features: [] },
          intersectionsCount: 2,
          roadSegmentsCount: 4,
          isVerified: true,
          canPromoteToAdvisory: true,
          verificationLayers: {},
          calibrationParams: {},
          centerLatitude: 52.52,
          centerLongitude: 13.405,
          timezone: 'Europe/Berlin',
          status: 'ACTIVE',
          createdAt: '2026-12-07T12:00:00Z',
        }}
      />
    );

    await waitFor(() => {
      expect(api.fetchScenarioTemplates).toHaveBeenCalledWith('SA-BERLIN');
      expect(api.fetchRecentScenarioRuns).toHaveBeenCalledWith('SA-BERLIN');
    });

    const selectEl = screen.getByLabelText('Approved Intervention Template');
    fireEvent.change(selectEl, { target: { value: 'SCEN-TSP-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Execute Simulation/i }));

    await waitFor(() => {
      expect(api.runScenario).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'SCEN-TSP-01',
          studyAreaId: 'SA-BERLIN',
          maxGreenExtensionSec: 12,
        })
      );
    });

    expect(await screen.findByText('CALIBRATED KINEMATIC MODEL')).toBeInTheDocument();
    expect(screen.queryByText('SUMO / TRACI PHYSICS')).not.toBeInTheDocument();
    expect(screen.getByText(/\+13\.5% \(\+5\.4s added\)/)).toBeInTheDocument();
    expect(screen.getByText(/\+6\.7% \(\+1\.2h added\)/)).toBeInTheDocument();
    expect(screen.queryByText(/5\.4s saved/)).not.toBeInTheDocument();
  });

  it('blocks proposing operational advisories from SCEN-BASE-01 baseline runs', async () => {
    vi.mocked(api.runScenario).mockResolvedValueOnce({
      runId: 'urn:ngsi-ld:ScenarioRun:SA-BERLIN:BASE9999',
      templateId: 'SCEN-BASE-01',
      studyAreaId: 'SA-BERLIN',
      name: 'Peak Fixed-Time Baseline',
      status: 'COMPLETED',
      sourceMode: 'SIMULATION',
      engineUsed: 'CALIBRATED_KINEMATIC_FALLBACK',
      governanceNotice: 'SIMULATION ONLY',
      randomSeed: 42,
      networkVersion: 'corridor_sa-berlin_v1.0',
      demandVersion: 'evening_peak_v1.0',
      executedAt: '2026-12-07T12:00:00Z',
      parameters: { demandMultiplier: 1.0, randomSeed: 42 },
      baseline: {
        templateId: 'SCEN-BASE-01',
        kpis: { average_travel_time_sec: 140, average_delay_sec: 46, p95_queue_length_meters: 190, throughput_veh_per_hour: 1850 },
      },
      intervention: {
        templateId: 'SCEN-BASE-01',
        kpis: { average_travel_time_sec: 140, average_delay_sec: 46, p95_queue_length_meters: 190, throughput_veh_per_hour: 1850 },
      },
      deltas: { travel_time_saved_sec: 0, delay_saved_sec: 0, queue_reduced_meters: 0, additional_throughput_vph: 0, overall_verdict: 'NEUTRAL_OR_MARGINAL' },
    });

    render(<ScenarioStudioView />);
    await waitFor(() => expect(api.fetchScenarioTemplates).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Approved Intervention Template'), { target: { value: 'SCEN-BASE-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Execute Simulation/i }));

    expect(
      await screen.findByText(/Baseline reference runs \(SCEN-BASE-01\) have zero intervention deltas/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Propose Advisory Intervention/i })).not.toBeInTheDocument();
  });
});
