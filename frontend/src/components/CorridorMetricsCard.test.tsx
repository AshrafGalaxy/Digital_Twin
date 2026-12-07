import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CorridorMetricsCard } from './CorridorMetricsCard';

describe('CorridorMetricsCard empty telemetry state', () => {
  it('renders Awaiting placeholders and never invents stand-in speed or power values', () => {
    render(
      <CorridorMetricsCard
        averageSpeed={null}
        congestionIndex={null}
        energyDemandKw={null}
        activeSensors={0}
        sourceMode="SIMULATION"
      />
    );

    expect(screen.getByText('AWAITING')).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting').length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/km\/h/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+(\.\d+)?\s*kW/i)).not.toBeInTheDocument();
  });

  it('renders OFFLINE state and Offline placeholders when streamState is disconnected', () => {
    render(
      <CorridorMetricsCard
        averageSpeed={null}
        congestionIndex={null}
        energyDemandKw={null}
        activeSensors={0}
        sourceMode="SIMULATION"
        streamState="disconnected"
      />
    );

    expect(screen.getByText('OFFLINE')).toBeInTheDocument();
    expect(screen.getAllByText('Offline').length).toBeGreaterThanOrEqual(3);
  });

  it('labels PREDICTED, STALE, and INVALID provenance basis accurately without defaulting to Replay Telemetry', () => {
    const { rerender } = render(
      <CorridorMetricsCard
        averageSpeed={32.4}
        congestionIndex={0.35}
        energyDemandKw={2150}
        activeSensors={8}
        sourceMode="PREDICTED"
      />
    );
    expect(screen.getByText(/Basis: ML Statistical Forecast/i)).toBeInTheDocument();
    expect(screen.getByText('Forecast Basis')).toBeInTheDocument();

    rerender(
      <CorridorMetricsCard
        averageSpeed={28.0}
        congestionIndex={0.44}
        energyDemandKw={1980}
        activeSensors={4}
        sourceMode="STALE"
      />
    );
    expect(screen.getByText(/Basis: Stale Observation/i)).toBeInTheDocument();
    expect(screen.getByText('Stale Sensors')).toBeInTheDocument();

    rerender(
      <CorridorMetricsCard
        averageSpeed={null}
        congestionIndex={null}
        energyDemandKw={null}
        activeSensors={2}
        sourceMode="INVALID"
      />
    );
    expect(screen.getByText(/Basis: Invalid \/ Quarantined/i)).toBeInTheDocument();
    expect(screen.getByText('Quarantined Nodes')).toBeInTheDocument();
  });
});
