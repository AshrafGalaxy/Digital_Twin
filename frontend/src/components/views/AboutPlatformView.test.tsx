import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AboutPlatformView } from './AboutPlatformView';

describe('AboutPlatformView', () => {
  it('navigates across guide sections, renders KaTeX equations without source paths, and jumps to allowed views', () => {
    const onNavigateTab = vi.fn();
    const { container } = render(
      <AboutPlatformView userRole="Municipal Analyst" onNavigateTab={onNavigateTab} />
    );

    expect(screen.getByText(/End-to-End Platform Architecture \(6 Stages\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/WHITE-BOX SPEC/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Equations & Physics/i }));
    expect(screen.getByText(/Optimal Cycle Length \(C₀\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Kirchhoff Active Power Conservation/i)).toBeInTheDocument();
    expect(screen.queryByText(/\.py/i)).not.toBeInTheDocument();
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(8);

    fireEvent.click(screen.getByRole('tab', { name: /Models & Numbers/i }));
    expect(screen.getByText(/Conformal Uncertainty Interval/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Page-by-Page Guide/i }));
    expect(screen.getByText(/Layers Popover \(Basemap & Overlays\)/i)).toBeInTheDocument();
    const openButtons = screen.getAllByRole('button', { name: /^Open$/i });
    expect(openButtons.length).toBeGreaterThanOrEqual(8);
    fireEvent.click(openButtons[0]);
    expect(onNavigateTab).toHaveBeenCalledWith('operations');
  });
});
