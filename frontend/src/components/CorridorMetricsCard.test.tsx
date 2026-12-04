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
});
