import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DemandResponseDossierModal } from './DemandResponseDossierModal';
import * as api from '../../services/api';
import { EnergyAdvisoryDossier, EnergyDispatchWorkOrder } from '../../types/twin';

vi.mock('../../services/api', () => ({
  authorizeEnergyAdvisory: vi.fn(),
  fetchEnergyDispatchTicket: vi.fn(),
  fetchGridGatewayStatus: vi.fn().mockRejectedValue(new Error('optional telemetry')),
  fetchBessSchedule: vi.fn().mockRejectedValue(new Error('optional schedule')),
  loginMunicipalUser: vi.fn(),
}));

const BASE_ADVISORY: EnergyAdvisoryDossier = {
  advisoryId: 'ADVISORY-DR-20261023-001',
  facilityId: 'FAC-TEST-01',
  facilityName: 'Municipal Retail Microgrid',
  feederId: 'FDR-02',
  generatedAt: '2026-10-23T11:30:00Z',
  status: 'PENDING_REVIEW',
  recommendedAction: 'Pre-cool chiller loop and schedule BESS peak shaving.',
  projectedSavingsInr: 18450,
  peakReductionKw: 840,
  batteryWearCycles: 0.082,
  avoidedCarbonKg: 620,
  safetyChecks: {
    voltageCompliant: true,
    voltageValueV: 416.2,
    rampRateCompliant: true,
    rampRatePctPerMin: 5.0,
    socBounded: true,
    currentSocPct: 68.5,
    comfortPreserved: true,
    projectedIndoorTempC: 24.2,
  },
  schedule: [
    {
      timeSlot: '17:00 - 18:00 IST',
      bessAction: 'DISCHARGE',
      bessKw: 420,
      hvacSetbackDeltaC: 0.5,
    },
  ],
  governanceNotice: 'Advisory only. Requires dual-control authorization outside platform.',
};

const REAL_TICKET: EnergyDispatchWorkOrder = {
  dispatchOrderId: 'WO-ENERGY-9901',
  advisoryId: 'ADVISORY-DR-20261023-001',
  facilityId: 'FAC-TEST-01',
  facilityName: 'Municipal Retail Microgrid',
  authorizedBy: 'Chief Facility Energy Manager',
  badgeId: 'FAC-ENG-8021',
  shiftId: 'SHIFT-EVENING-B',
  issuedAt: '2026-10-23T11:45:00Z',
  decision: 'AUTHORIZED',
  schedule: BASE_ADVISORY.schedule,
  safetyChecks: BASE_ADVISORY.safetyChecks,
  projectedSavingsInr: 18450,
  peakReductionKw: 840,
  avoidedCarbonKg: 620,
  tamperEvidentHash: 'a1b2c3d4e5f6',
  openAdrPayload: {
    venID: 'VEN-FAC-TEST-01',
    eventID: 'EVT-REAL-9901',
  },
  modbusRegisters: {
    '40001': 1,
    '40002': 420,
  },
  governanceDisclaimer: 'Verified backend dispatch ticket.',
};

describe('DemandResponseDossierModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches backend dispatch ticket for already-authorized advisories instead of synthesizing fallback JSON', async () => {
    vi.mocked(api.fetchEnergyDispatchTicket).mockResolvedValue(REAL_TICKET);

    render(
      <DemandResponseDossierModal
        advisory={{
          ...BASE_ADVISORY,
          status: 'AUTHORIZED',
          dispatchOrderId: 'WO-ENERGY-9901',
        }}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(api.fetchEnergyDispatchTicket).toHaveBeenCalledWith('ADVISORY-DR-20261023-001');
    });

    expect(await screen.findByText(/EVT-REAL-9901/)).toBeInTheDocument();
    expect(screen.queryByText(/BESS-PHOENIX-01/)).not.toBeInTheDocument();
  });

  it('shows retry error state when dispatch ticket fetch fails', async () => {
    vi.mocked(api.fetchEnergyDispatchTicket)
      .mockRejectedValueOnce(new Error('Dispatch ticket store unreachable'))
      .mockResolvedValueOnce(REAL_TICKET);

    render(
      <DemandResponseDossierModal
        advisory={{
          ...BASE_ADVISORY,
          status: 'AUTHORIZED',
          dispatchOrderId: 'WO-ENERGY-9901',
        }}
        onClose={vi.fn()}
      />
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Dispatch ticket store unreachable');
    expect(screen.queryByText(/BESS-PHOENIX-01/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(await screen.findByText(/EVT-REAL-9901/)).toBeInTheDocument();
  });

  it('toggles Dismiss Proposal state and updates submit CTA to Record Advisory Rejection', () => {
    render(
      <DemandResponseDossierModal
        advisory={BASE_ADVISORY}
        onClose={vi.fn()}
      />
    );

    const dismissButton = screen.getByRole('button', { name: /Dismiss Proposal/i });
    expect(dismissButton).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.getByRole('button', { name: /Authorize Municipal Energy Dispatch Ticket/i })
    ).toBeInTheDocument();

    fireEvent.click(dismissButton);

    expect(dismissButton).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: /Record Advisory Rejection/i })
    ).toBeInTheDocument();
  });

  it('hydrates live grid gateway safety and BESS optimizer banners when backend endpoints respond', async () => {
    vi.mocked(api.fetchGridGatewayStatus).mockResolvedValue({
      gatewayOperational: true,
      currentSetpointKw: 420,
      currentControlMode: 2,
      currentControlModeLabel: 'DISCHARGE',
      failsafeActive: false,
      lastHeartbeatTimestamp: '2026-10-23T11:30:00Z',
      lastHeartbeatSender: 'SCADA-RTU-01',
      heartbeatAgeSeconds: 2.4,
      heartbeatTimeoutLimitSeconds: 60.0,
      watchdogCounter: 12,
      nominalVoltageV: 415.0,
      voltageOperatingEnvelopeV: [390.0, 440.0],
      rampRateSlewLimitPctPerMin: 10.0,
      deadbandThresholdKw: 5.0,
      statistics: { approvedCount: 4 },
      governanceNotice: 'Advisory only.',
    });
    vi.mocked(api.fetchBessSchedule).mockResolvedValue({
      recommendationId: 'REC-BESS-20261023-TEST01',
      facilityId: 'FAC-TEST-01',
      generatedAt: '2026-10-23T11:30:00Z',
      targetScheduleDate: '2026-10-23',
      projectedCostSavingsInr: 22100,
      costSavingsPct: 18.4,
      peakShavingReductionKw: 910,
      batteryCycleWearEquivalent: 0.12,
      unmanagedPeakKw: 3260,
      optimizedPeakKw: 2350,
      unmanagedCostInr: 120100,
      optimizedCostInr: 98000,
      hourlySchedule: [],
      governanceNotice: 'Advisory only.',
      provenance: {
        sourceMode: 'PREDICTED',
        solver: 'scipy.optimize.linprog(method=highs)',
      },
    });

    render(
      <DemandResponseDossierModal
        advisory={BASE_ADVISORY}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(api.fetchGridGatewayStatus).toHaveBeenCalledTimes(1);
      expect(api.fetchBessSchedule).toHaveBeenCalledWith('FAC-TEST-01');
    });

    expect(await screen.findByText(/OPERATIONAL \| Mode: DISCHARGE \(WD #12\)/i)).toBeInTheDocument();
    expect(await screen.findByText(/Peak Shave: -910 kW/i)).toBeInTheDocument();
  });
});
