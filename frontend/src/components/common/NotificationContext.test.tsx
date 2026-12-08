import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { NotificationProvider, useNotify } from './NotificationContext';

const TriggerHarness: React.FC = () => {
  const notify = useNotify();
  return (
    <div>
      <button
        type="button"
        onClick={() => notify.success('Signed In', 'Engineer session active.')}
      >
        Trigger Success
      </button>
      <button
        type="button"
        onClick={() => {
          notify.loading('Evaluating Benchmarks', 'Scoring holdout splits...', { id: 'job-1' });
        }}
      >
        Start Job
      </button>
      <button
        type="button"
        onClick={() => {
          notify.success('Benchmarks Ready', 'Updated MAE metrics.', { id: 'job-1' });
        }}
      >
        Complete Job
      </button>
      <button
        type="button"
        onClick={() => {
          notify.error('Request Failed', 'Backend unreachable', {
            id: 'err-1',
            action: { label: 'Retry', onClick: () => notify.info('Retrying', 'Re-running query') },
          });
        }}
      >
        Trigger Error
      </button>
    </div>
  );
};

describe('NotificationProvider & ToastViewport (ENH-30)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders bottom-right toast viewport and auto-dismisses success notifications', () => {
    vi.useFakeTimers();
    render(
      <NotificationProvider>
        <TriggerHarness />
      </NotificationProvider>
    );

    const viewport = screen.getByTestId('notification-viewport');
    expect(viewport).toHaveClass('dt-toast-viewport');

    fireEvent.click(screen.getByText('Trigger Success'));
    expect(screen.getByText('Signed In')).toBeInTheDocument();
    expect(screen.getByText('Engineer session active.')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4600);
    });
    expect(screen.queryByText('Signed In')).not.toBeInTheDocument();
  });

  it('transitions loading notification to success in-place using the same ID', () => {
    render(
      <NotificationProvider>
        <TriggerHarness />
      </NotificationProvider>
    );

    fireEvent.click(screen.getByText('Start Job'));
    expect(screen.getAllByTestId('toast-loading')).toHaveLength(1);
    expect(screen.getByText('Evaluating Benchmarks')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Complete Job'));
    expect(screen.queryByTestId('toast-loading')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('toast-success')).toHaveLength(1);
    expect(screen.getByText('Benchmarks Ready')).toBeInTheDocument();
  });

  it('keeps persistent error notifications until dismissed or action clicked', () => {
    vi.useFakeTimers();
    render(
      <NotificationProvider>
        <TriggerHarness />
      </NotificationProvider>
    );

    fireEvent.click(screen.getByText('Trigger Error'));
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText('Request Failed')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Retry'));
    expect(screen.queryByText('Request Failed')).not.toBeInTheDocument();
    expect(screen.getByText('Retrying')).toBeInTheDocument();
  });

  it('applies dark toast surface override when setSurfaceTheme("dark") is active', () => {
    const ThemeHarness: React.FC = () => {
      const notify = useNotify();
      return (
        <button
          type="button"
          onClick={() => {
            notify.setSurfaceTheme('dark');
            notify.info('Signed Out', 'Returned to Landing Overview.');
          }}
        >
          Trigger Dark Surface Toast
        </button>
      );
    };

    document.documentElement.setAttribute('data-theme', 'light');
    render(
      <NotificationProvider>
        <ThemeHarness />
      </NotificationProvider>
    );

    fireEvent.click(screen.getByText('Trigger Dark Surface Toast'));
    const viewport = screen.getByTestId('notification-viewport');
    expect(viewport.getAttribute('data-surface-theme')).toBe('dark');
    expect(screen.getByText('Signed Out')).toBeInTheDocument();
    document.documentElement.removeAttribute('data-theme');
  });
});
