import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthPageView } from './AuthPageView';
import * as api from '../../services/api';

vi.mock('../../services/api', () => ({
  loginMunicipalUser: vi.fn(),
}));

describe('AuthPageView login workflow', () => {
  it('submits credentials and invokes onAuthSuccess on valid sign-in without a signup tab', async () => {
    const mockUser = {
      id: 'usr-01',
      name: 'Arjun Deshmukh',
      email: 'arjun.deshmukh@corridor.gov.in',
      role: 'Traffic Systems Engineer' as const,
      department: 'Traffic Engineering',
      token: 'jwt-test-token',
      authenticatedAt: '2026-11-29T07:00:00Z',
    };
    vi.mocked(api.loginMunicipalUser).mockResolvedValueOnce(mockUser);

    const onAuthSuccess = vi.fn();
    const onNavigateProvisioning = vi.fn();
    const { container } = render(
      <AuthPageView
        onAuthSuccess={onAuthSuccess}
        onNavigateHome={vi.fn()}
        onNavigateProvisioning={onNavigateProvisioning}
      />
    );

    expect(screen.queryByRole('button', { name: /Create Account/i })).not.toBeInTheDocument();

    const emailInput = screen.getByLabelText('Email');
    const passwordInput = screen.getByLabelText('Password');
    const submitButton = container.querySelector('button[type="submit"]');
    expect(submitButton).not.toBeNull();

    fireEvent.change(emailInput, { target: { value: 'arjun.deshmukh@corridor.gov.in' } });
    fireEvent.change(passwordInput, { target: { value: 'StrongPass123!' } });
    fireEvent.click(submitButton!);

    await waitFor(() => {
      expect(api.loginMunicipalUser).toHaveBeenCalledWith(
        'arjun.deshmukh@corridor.gov.in',
        'StrongPass123!'
      );
      expect(onAuthSuccess).toHaveBeenCalledWith(mockUser);
    });

    fireEvent.click(screen.getByRole('button', { name: /Request access/i }));
    expect(onNavigateProvisioning).toHaveBeenCalledTimes(1);
  });
});
