import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DesktopViewportGuard, buildDesktopHandoffUrl } from './DesktopViewportGuard';

describe('DesktopViewportGuard strict mobile lockout and desktop handoff', () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 390,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: originalInnerWidth,
    });
    vi.restoreAllMocks();
  });

  it('builds deep-link desktop URLs without leaking auth/landing hashes', () => {
    expect(buildDesktopHandoffUrl('https://twin.example.com/#landing')).toBe('https://twin.example.com/#operations');
    expect(buildDesktopHandoffUrl('https://twin.example.com/#signin')).toBe('https://twin.example.com/#operations');
    expect(buildDesktopHandoffUrl('https://twin.example.com/#traffic')).toBe('https://twin.example.com/#traffic');
  });

  it('strictly blocks console access on phones with no dismiss bypass and provides handoff actions', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const onReturnToLanding = vi.fn();
    render(
      <DesktopViewportGuard
        minWidth={640}
        strictLockout={true}
        onReturnToLanding={onReturnToLanding}
      />
    );

    expect(screen.getByText('Open on Your Desktop')).toBeInTheDocument();
    expect(screen.getByText(/launch the dashboard, the operational console, 3D geospatial maps/i)).toBeInTheDocument();
    expect(screen.queryByText(/Continue with smaller window/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send Link to Desktop/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Email to Self/i })).toHaveAttribute('href', expect.stringContaining('mailto:'));

    fireEvent.click(screen.getByRole('button', { name: /Copy Link/i }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Desktop link copied to clipboard/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Return to Landing Overview/i }));
    expect(onReturnToLanding).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when viewport is desktop width', () => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1280,
    });

    const { container } = render(<DesktopViewportGuard minWidth={640} strictLockout={true} />);
    expect(container.firstChild).toBeNull();
  });
});
