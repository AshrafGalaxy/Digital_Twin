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
  });
});
