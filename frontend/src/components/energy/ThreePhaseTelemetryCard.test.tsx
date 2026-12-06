import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ThreePhaseTelemetryCard } from './ThreePhaseTelemetryCard';
import { EnergyNodeAsset } from '../../types/twin';

const BASE_SOLAR_NODE: EnergyNodeAsset = {
  nodeId: 'AST-PV-TEST-01',
  name: 'Corridor Solar PV Array',
  nodeType: 'SOLAR_PV',
  nominalVoltageKv: 0.415,
  ratedCapacityKva: 1200,
  ratedCurrentAmps: 1670,
  loadingPct: 45,
  properties: {},
  telemetry: null,
};

describe('ThreePhaseTelemetryCard provenance and non-fabrication', () => {
  it('renders AWAITING TELEMETRY and dashes when telemetry is absent', () => {
    render(
      <ThreePhaseTelemetryCard
        selectedNode={BASE_SOLAR_NODE}
        telemetry={null}
        isLive={true}
      />
    );

    expect(screen.getByText('AWAITING TELEMETRY')).toBeInTheDocument();
    expect(screen.queryByText('LIVE TELEMETRY')).not.toBeInTheDocument();
    expect(screen.getByText('-- kW')).toBeInTheDocument();
    expect(screen.getByText('-- V')).toBeInTheDocument();
    expect(screen.queryByText('720.0 W/m²')).not.toBeInTheDocument();
    expect(screen.queryByText('50.00 Hz')).not.toBeInTheDocument();
  });

  it('displays SIMULATION TELEMETRY badge instead of LIVE TELEMETRY when sourceMode is SIMULATION', () => {
    render(
      <ThreePhaseTelemetryCard
        selectedNode={BASE_SOLAR_NODE}
        telemetry={{
          assetId: 'AST-PV-TEST-01',
          activePowerKw: 540.5,
          reactivePowerKvar: 12.2,
          apparentPowerKva: 540.6,
          powerFactor: 0.999,
          voltageV: 417.4,
          currentA: 748.2,
          frequencyHz: 49.97,
          voltageUnbalancePct: 0.25,
          currentUnbalancePct: 0.65,
          deviceMetrics: {
            irradianceWm2: 712.4,
            inverterEfficiencyPct: 97.8,
          },
          observedAt: '2026-10-23T12:00:00Z',
          sourceMode: 'SIMULATION',
          qualityStatus: 'VALID',
        }}
        isLive={false}
      />
    );

    expect(screen.getByText('SIMULATION TELEMETRY')).toBeInTheDocument();
    expect(screen.queryByText('LIVE TELEMETRY')).not.toBeInTheDocument();
    expect(screen.getByText('712.4 W/m²')).toBeInTheDocument();
    expect(screen.getByText('97.8%')).toBeInTheDocument();
    expect(screen.getByText(/49\.97 Hz/)).toBeInTheDocument();
  });
});
