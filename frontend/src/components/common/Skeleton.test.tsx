import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  SkeletonBlock,
  SkeletonCard,
  SkeletonKpiGrid,
  SkeletonTableRows,
} from './Skeleton';
import { ViewLoadingFallback } from './ViewLoadingFallback';

describe('Skeleton primitives and ViewLoadingFallback', () => {
  it('renders SkeletonBlock with accessible aria-hidden decoration and custom sizing', () => {
    const { container } = render(
      <SkeletonBlock width="140px" height="18px" radius="8px" className="custom-skel" />
    );
    const el = container.querySelector('.dt-skeleton-line.custom-skel') as HTMLElement;
    expect(el).not.toBeNull();
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.style.width).toBe('140px');
    expect(el.style.height).toBe('18px');
    expect(el.style.borderRadius).toBe('8px');
  });

  it('renders SkeletonCard and SkeletonKpiGrid with configured card and line counts', () => {
    const { container } = render(
      <div>
        <SkeletonKpiGrid count={3} />
        <SkeletonCard rows={4} showHeader showFooter compact />
      </div>
    );
    const grid = container.querySelector('.eval-kpi-grid');
    expect(grid).not.toBeNull();
    expect(grid?.querySelectorAll('.dt-skeleton-card')).toHaveLength(3);

    const compactCard = container.querySelector('.dt-skeleton-card--compact');
    expect(compactCard).not.toBeNull();
    expect(compactCard?.querySelector('.dt-skeleton-card-header')).not.toBeNull();
    expect(compactCard?.querySelector('.dt-skeleton-card-footer')).not.toBeNull();
    // 1 primary KPI line + 4 body rows = 5 body lines
    expect(compactCard?.querySelectorAll('.dt-skeleton-card-body .dt-skeleton-line')).toHaveLength(5);
  });

  it('renders SkeletonTableRows matching exact row and column geometry', () => {
    const { container } = render(
      <table>
        <tbody>
          <SkeletonTableRows rows={3} columns={4} columnWidths={['20%', '30%', '25%', '25%']} />
        </tbody>
      </table>
    );
    const rows = container.querySelectorAll('tr.dt-skeleton-table-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelectorAll('td')).toHaveLength(4);
    const firstCellBar = rows[0].querySelector('td .dt-skeleton-line') as HTMLElement;
    expect(firstCellBar.style.width).toBe('20%');
  });

  it('renders ViewLoadingFallback with accessible loading announcement and skeleton layout', () => {
    const { container } = render(<ViewLoadingFallback label="System Health" />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Loading System Health...')).toBeInTheDocument();
    expect(screen.getByText('Initializing module chunk')).toBeInTheDocument();
    expect(container.querySelectorAll('.dt-skeleton-card').length).toBeGreaterThanOrEqual(6);
  });
});
