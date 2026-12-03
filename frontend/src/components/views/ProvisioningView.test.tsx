import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProvisioningView } from './ProvisioningView';
import * as api from '../../services/api';

vi.mock('../../services/api', () => ({
  submitAccessInquiry: vi.fn(),
}));

describe('ProvisioningView unified request access flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks personal email domains and submits valid agency requests inline', async () => {
    vi.mocked(api.submitAccessInquiry).mockResolvedValueOnce({
      inquiry_id: 'INQ-2026-ABC123',
      status: 'received',
      received_at: '2026-12-02T16:40:00Z',
      message: 'Inquiry recorded successfully.',
    });

    const onNavigateHome = vi.fn();
    const onNavigateAuth = vi.fn();

    const { container } = render(
      <ProvisioningView
        onNavigateHome={onNavigateHome}
        onNavigateAuth={onNavigateAuth}
      />
    );

    expect(container.querySelector('header')).toBeNull();
    expect(screen.queryByRole('button', { name: /Admin Console/i })).not.toBeInTheDocument();
    expect(screen.getByText('Digital Twin')).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/Full Name & Role/i);
    const emailInput = screen.getByLabelText(/Official Work Email/i);
    const orgInput = screen.getByLabelText(/Agency or Organization/i);
    const scopeInput = screen.getByLabelText(/Corridor or Sector Scope/i);
    const submitBtn = screen.getByRole('button', { name: /Submit Request/i });

    // Restricted personal webmail triggers inline domain guard and disables submit
    fireEvent.change(emailInput, { target: { value: 'user@gmail.com' } });
    expect(screen.getByText(/Official agency or institutional domain required/i)).toBeInTheDocument();
    expect(submitBtn).toBeDisabled();

    // Valid institutional submission
    fireEvent.change(nameInput, { target: { value: 'Dr. Sarah Chen' } });
    fireEvent.change(emailInput, { target: { value: 's.chen@agency.gov' } });
    fireEvent.change(orgInput, { target: { value: 'Department of Transportation' } });
    fireEvent.change(scopeInput, { target: { value: 'Central Arterial Sector' } });

    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.submitAccessInquiry).toHaveBeenCalledWith({
        organization: 'Department of Transportation',
        work_email: 's.chen@agency.gov',
        contact_name: 'Dr. Sarah Chen',
        jurisdiction: 'Municipal Corporation / City Council: Central Arterial Sector',
        domain: 'Intelligent Traffic Mobility & Adaptive Control',
        infrastructure_scale: '1-10 Intersections / Corridors (Pilot Sandbox)',
        message: '',
      });
      expect(screen.getByText('INQ-2026-ABC123')).toBeInTheDocument();
      expect(screen.getByText(/Provisioning Request Recorded/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Go to Sign In/i }));
    expect(onNavigateAuth).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Back to Overview/i }));
    expect(onNavigateHome).toHaveBeenCalledTimes(1);
  });
});
