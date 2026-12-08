import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Header } from './Header';
import { NotificationProvider } from './common/NotificationContext';

describe('Header stream connection pill', () => {
  const baseProps = {
    currentMode: 'SIMULATION' as const,
    lastUpdated: null,
    activeTab: 'operations' as const,
    onSelectTab: vi.fn(),
  };

  it('renders Stream Active, Connecting..., Reconnecting..., and clickable Backend Offline states', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <Header {...baseProps} wsConnected={false} streamState="connecting" onRetryStream={onRetry} />
    );
    expect(screen.getByText('Connecting...')).toBeInTheDocument();

    rerender(
      <Header {...baseProps} wsConnected={false} streamState="reconnecting" onRetryStream={onRetry} />
    );
    expect(screen.getByText('Reconnecting...')).toBeInTheDocument();

    rerender(
      <Header
        {...baseProps}
        wsConnected={false}
        streamState="disconnected"
        streamRetryCount={3}
        onRetryStream={onRetry}
      />
    );
    const offlineBtn = screen.getByRole('button', { name: /Backend Offline/i });
    expect(offlineBtn).toBeInTheDocument();
    fireEvent.click(offlineBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <Header {...baseProps} wsConnected={true} streamState="connected" onRetryStream={onRetry} />
    );
    expect(screen.getByText('Stream Active')).toBeInTheDocument();
  });

  it('emits toast feedback when toggling visual theme or retrying disconnected stream (ENH-31)', () => {
    const onRetry = vi.fn();
    render(
      <NotificationProvider>
        <Header
          {...baseProps}
          wsConnected={false}
          streamState="disconnected"
          streamRetryCount={3}
          onRetryStream={onRetry}
        />
      </NotificationProvider>
    );

    fireEvent.click(screen.getByLabelText(/Toggle visual theme/i));
    expect(screen.getByText('Light Theme Enabled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Backend Offline/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Reconnecting Telemetry Stream')).toBeInTheDocument();
  });
});
