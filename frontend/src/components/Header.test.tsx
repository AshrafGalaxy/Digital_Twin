import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Header } from './Header';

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
});
