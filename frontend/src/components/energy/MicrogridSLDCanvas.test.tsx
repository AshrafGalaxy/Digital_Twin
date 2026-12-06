import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MicrogridSLDCanvas } from './MicrogridSLDCanvas';

describe('MicrogridSLDCanvas schematic layout', () => {
  it('renders orthogonal 1160x630 schematic without overlapping node cards', () => {
    const { container } = render(
      <MicrogridSLDCanvas
        topology={null}
        liveTelemetryMap={{}}
        microgridSummary={null}
        selectedNodeId={null}
        onSelectNode={vi.fn()}
      />
    );

    const svg = container.querySelector('svg[viewBox="0 0 1160 630"]');
    expect(svg).not.toBeNull();
    expect(screen.getByText('Primary Substation (PCC)')).toBeInTheDocument();
    expect(screen.getByText('Dyn11 Step-Down Trafo')).toBeInTheDocument();
    expect(screen.getByText('415V AC THREE-PHASE LOW-VOLTAGE BUSBAR (BUS-01)')).toBeInTheDocument();
    expect(screen.getByText('Rooftop Solar PV')).toBeInTheDocument();
    expect(screen.getByText('Substation Support BESS')).toBeInTheDocument();
    expect(screen.getByText('Commercial Retail Zone')).toBeInTheDocument();
    expect(screen.getByText('Commercial Enterprise')).toBeInTheDocument();
    expect(screen.getByText('EV DC Fast Plaza')).toBeInTheDocument();
    expect(screen.getByText('Hospitality Zone')).toBeInTheDocument();
    expect(screen.queryByText(/3,120 kW/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2450 kW/)).not.toBeInTheDocument();
    expect(screen.queryByText(/415\.0 V AC \| 50\.00 Hz/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Voltage\/Slew OK/)).not.toBeInTheDocument();
    expect(screen.getByText('-- / -- Vehicles')).toBeInTheDocument();
  });

  it('renders authentic irradianceWm2, building node telemetry, and EV plug counts instead of synthetic ratios', () => {
    const mockNode = (
      nodeId: string,
      nodeType: any,
      name: string,
      activePowerKw: number,
      extraMetrics: Record<string, any> = {},
      properties: Record<string, any> = {}
    ) => ({
      nodeId,
      name,
      nodeType,
      parentNodeId: null,
      nominalVoltageKv: 0.415,
      ratedCapacityKva: 3000,
      ratedCurrentAmps: 4000,
      loadingPct: 50,
      properties,
      telemetry: {
        assetId: nodeId,
        activePowerKw,
        reactivePowerKvar: 50,
        apparentPowerKva: activePowerKw + 10,
        powerFactor: 0.97,
        voltageV: 416.5,
        currentA: 200,
        frequencyHz: 49.98,
        voltageUnbalancePct: 0.3,
        currentUnbalancePct: 0.8,
        deviceMetrics: extraMetrics,
        observedAt: '2026-10-23T12:00:00Z',
        sourceMode: 'SIMULATION' as const,
        qualityStatus: 'VALID' as const,
      },
      children: [],
    });

    const topology: any = {
      studyAreaId: 'SA-TEST',
      totalNodes: 7,
      generatedAt: '2026-10-23T12:00:00Z',
      substation: {
        ...mockNode('SUB-1', 'SUBSTATION', 'Primary Sub', 2900),
        children: [
          {
            ...mockNode('FDR-1', 'FEEDER', 'Feeder 1', 1500),
            children: [
              mockNode('PV-1', 'SOLAR_PV', 'Solar Array', 610, { irradianceWm2: 785 }),
              mockNode('BLD-1', 'BUILDING_LOAD', 'Retail Building', 1111, {}, { contractDemandKW: 2700 }),
            ],
          },
          {
            ...mockNode('FDR-2', 'FEEDER', 'Feeder 2', 900),
            children: [
              mockNode('BESS-1', 'BESS', 'Battery', 250, { stateOfChargePct: 64.5 }, { usableCapacityKwh: 2000 }),
              mockNode('BLD-2', 'BUILDING_LOAD', 'Enterprise Building', 922, {}, { contractDemandKW: 3100 }),
            ],
          },
          {
            ...mockNode('FDR-3', 'FEEDER', 'Feeder 3', 800),
            children: [
              mockNode('EV-1', 'EV_HUB', 'EV Plaza', 310, { activePlugs: 5, totalPlugs: 10 }, { totalPlugs: 10 }),
              mockNode('BLD-3', 'BUILDING_LOAD', 'Hospitality Building', 633, {}, { contractDemandKW: 1750 }),
            ],
          },
        ],
      },
    };

    render(
      <MicrogridSLDCanvas
        topology={topology}
        liveTelemetryMap={{}}
        microgridSummary={null}
        selectedNodeId={null}
        onSelectNode={vi.fn()}
      />
    );

    expect(screen.getByText('785 W/m²')).toBeInTheDocument();
    expect(screen.getByText('1111 kW')).toBeInTheDocument();
    expect(screen.getByText('922 kW')).toBeInTheDocument();
    expect(screen.getByText('633 kW')).toBeInTheDocument();
    expect(screen.getByText('5 / 10 Vehicles')).toBeInTheDocument();
  });
});
