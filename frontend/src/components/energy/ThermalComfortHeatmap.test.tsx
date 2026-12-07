import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThermalComfortHeatmap } from './ThermalComfortHeatmap';
import * as api from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    fetchThermalZones: vi.fn(),
    stepZoneSimulation: vi.fn(),
    simulateZonePrecooling: vi.fn(),
  };
});

describe('ThermalComfortHeatmap', () => {
  beforeEach(() => {
    vi.mocked(api.fetchThermalZones).mockResolvedValue([
      {
        zoneId: 'ZONE-PHOENIX-RETAIL-01',
        buildingId: 'urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01',
        zoneName: 'Retail Concourse (Main)',
        floorNumber: 1,
        floorAreaSqm: 6500,
        thermalCapacitanceCin: 150000,
        thermalCapacitanceCenv: 850000,
        thermalResistanceR1: 0.008,
        thermalResistanceR2: 0.003,
        chillerCoolingCop: 4.2,
        nominalSetpointC: 24.0,
        occupantCount: 410,
        co2Ppm: 680,
        occupancyDensityPaxSqm: 0.063,
        hvacMode: 'DYNAMIC_SETBACK',
        currentTempC: 24.9,
        envelopeTempC: 25.3,
        coolingKwTh: 175.0,
        chillerElectricalKw: 41.7,
        ashrae55Compliant: true,
        sourceMode: 'SIMULATION',
      },
    ]);
  });

  it('renders styled thermal layout classes and switches facilities cleanly', async () => {
    const { container } = render(<ThermalComfortHeatmap sourceMode="SIMULATION" />);

    expect(
      await screen.findByText('Facility Thermal Comfort & Dynamic Setback Heatmap')
    ).toBeInTheDocument();
    expect(container.querySelector('.thermal-card')).toBeInTheDocument();
    expect(container.querySelector('.thermal-body-grid')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Solitaire' }));
    expect(screen.getByText('Solitaire Business Tech Hub')).toBeInTheDocument();
    expect(screen.getByText('Awaiting Instrumented Thermal Zone Telemetry')).toBeInTheDocument();
    expect(screen.queryByText('North Fashion Arcade')).not.toBeInTheDocument();
    expect(screen.queryByText('24.8°C')).not.toBeInTheDocument();
  });

  it('triggers 15m step and renders 24h pre-cooling dialog', async () => {
    vi.mocked(api.stepZoneSimulation).mockResolvedValueOnce({
      zoneId: 'ZONE-PHOENIX-RETAIL-01',
      buildingId: 'urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01',
      zoneName: 'Retail Concourse (Main)',
      floorNumber: 1,
      floorAreaSqm: 6500,
      thermalCapacitanceCin: 150000,
      thermalCapacitanceCenv: 850000,
      thermalResistanceR1: 0.008,
      thermalResistanceR2: 0.003,
      chillerCoolingCop: 4.2,
      nominalSetpointC: 24.0,
      occupantCount: 380,
      co2Ppm: 640,
      occupancyDensityPaxSqm: 0.058,
      hvacMode: 'COMFORT',
      currentTempC: 24.1,
      envelopeTempC: 24.8,
      coolingKwTh: 162.0,
      chillerElectricalKw: 38.6,
      ashrae55Compliant: true,
      sourceMode: 'SIMULATION',
    });

    vi.mocked(api.simulateZonePrecooling).mockResolvedValueOnce({
      zoneId: 'ZONE-PHOENIX-RETAIL-01',
      zoneName: 'Retail Concourse (Main)',
      generatedAt: '2026-11-30T10:00:00Z',
      sourceMode: 'SIMULATION',
      baselineProfile: [],
      precoolingProfile: [
        {
          hour: 2,
          timestamp: '02:00',
          tempAmbientC: 23.0,
          occupantCount: 15,
          occupancyDensityPaxSqm: 0.002,
          hvacMode: 'PRECOOL',
          tempIndoorC: 22.0,
          tempEnvelopeC: 22.4,
          coolingDemandKwTh: 90.0,
          chillerElectricalKw: 21.4,
          electricityTariffInrKwh: 4.5,
          hourlyCostInr: 96.3,
          ashrae55Compliant: true,
        },
      ],
      baselineTotalEnergyKwh: 950,
      precoolingTotalEnergyKwh: 910,
      baselineTotalCostInr: 8200,
      precoolingTotalCostInr: 7050,
      costSavingsInr: 1150,
      costSavingsPct: 14.0,
      peakDemandReductionKw: 48.5,
      peakDemandReductionPct: 19.2,
      ashrae55ViolationsBaseline: 0,
      ashrae55ViolationsPrecooling: 0,
      nonActuationDisclaimer: 'Advisory only',
    });

    render(<ThermalComfortHeatmap sourceMode="SIMULATION" />);
    await screen.findByText('Facility Thermal Comfort & Dynamic Setback Heatmap');

    fireEvent.click(screen.getByRole('button', { name: /Advance \(15m\)/i }));
    await waitFor(() => {
      expect(api.stepZoneSimulation).toHaveBeenCalledWith(
        'ZONE-PHOENIX-RETAIL-01',
        expect.objectContaining({ dtSeconds: 900.0 })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Pre-Cooling \(24h\)/i }));
    expect(
      await screen.findByText('24-Hour Diurnal Pre-Cooling Strategy Simulation')
    ).toBeInTheDocument();
    expect(screen.getByText('48.5 kW')).toBeInTheDocument();
  });

  it('merges backend ThermalState step payload cleanly without dropping baseline 2R-2C fields', async () => {
    vi.mocked(api.stepZoneSimulation).mockResolvedValue({
      zoneId: 'ZONE-PHOENIX-RETAIL-01',
      observedAt: '2026-10-23T12:15:00Z',
      tempIndoorC: 23.7,
      tempEnvelopeC: 24.4,
      coolingDemandKwTh: 192.5,
      chillerElectricalKw: 45.8,
      targetSetpointC: 24.0,
      occupantCount: 430,
      co2Ppm: 710,
      ashrae55Compliant: true,
      sourceMode: 'SIMULATION',
    });

    render(<ThermalComfortHeatmap sourceMode="SIMULATION" />);
    await screen.findByText('Facility Thermal Comfort & Dynamic Setback Heatmap');

    fireEvent.click(screen.getByRole('button', { name: /Advance \(15m\)/i }));

    expect((await screen.findAllByText('23.7°C')).length).toBeGreaterThan(0);
    expect(screen.getByText(/1,?50,000 kJ\/°C/)).toBeInTheDocument();
    expect(screen.getByText('0.008 °C/kW')).toBeInTheDocument();
  });

  it('displays an inline alert when stepping thermal simulation fails', async () => {
    vi.mocked(api.stepZoneSimulation).mockRejectedValue(
      new Error('Failed to step zone thermal simulation (HTTP 500)')
    );

    render(<ThermalComfortHeatmap sourceMode="SIMULATION" />);
    await screen.findByText('Facility Thermal Comfort & Dynamic Setback Heatmap');

    fireEvent.click(screen.getByRole('button', { name: /Advance \(15m\)/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to step zone thermal simulation (HTTP 500)');
  });

  it('does not leak hardcoded Pune facilities when an onboarded non-reference studyAreaId is active', async () => {
    vi.mocked(api.fetchThermalZones).mockResolvedValueOnce([]);

    render(
      <ThermalComfortHeatmap
        sourceMode="SIMULATION"
        studyAreaId="SA-LONDON-CUSTOM"
        timezone="Europe/London"
      />
    );

    await waitFor(() => {
      expect(api.fetchThermalZones).toHaveBeenCalledWith('SA-LONDON-CUSTOM');
    });

    expect(await screen.findByText('No thermal facilities registered')).toBeInTheDocument();
    expect(screen.getByText('Study Area: SA-LONDON-CUSTOM')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Phoenix' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Solitaire' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hyatt' })).not.toBeInTheDocument();
    expect(screen.queryByText(/ZONE-PHOENIX-RETAIL-01/)).not.toBeInTheDocument();
  });
});
