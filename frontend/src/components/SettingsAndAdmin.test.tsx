import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal, STORAGE_KEY } from './SettingsModal';
import { AdminProvisioningModal } from './admin/AdminProvisioningModal';
import * as api from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchAccessInquiries: vi.fn()
  };
});

describe('SettingsModal & AdminProvisioningModal integration', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('switches workspace theme cleanly and toggles Show Automated Pytest Fixtures', () => {
    const onClose = vi.fn();
    render(<SettingsModal isOpen onClose={onClose} />);

    const lightBtn = screen.getByRole('button', { name: /Light Civic/i });
    fireEvent.click(lightBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    const fixtureSwitch = screen.getByRole('switch', { name: /Show automated pytest fixtures/i });
    expect(fixtureSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(fixtureSwitch);
    expect(fixtureSwitch).toHaveAttribute('aria-checked', 'true');

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    expect(stored.theme).toBe('light');
    expect(stored.showTestFixtures).toBe(true);
  });

  it('hides pytest fixture inquiries by default while preserving genuine inquiries in AdminProvisioningModal', async () => {
    const mockFetch = vi.mocked(api.fetchAccessInquiries);
    mockFetch.mockResolvedValue([
      {
        id: 'INQ-FAKE-1',
        organization: 'Department of Transportation',
        work_email: 'mobility.director@city.gov',
        contact_name: 'Dr. Elena Rostova',
        jurisdiction: 'Municipal Traffic Cell',
        domain: 'TRAFFIC',
        infrastructure_scale: 'Corridor',
        message: 'Pytest fixture inquiry',
        status: 'PENDING',
        created_at: '2026-12-03T10:00:00Z'
      },
      {
        id: 'INQ-REAL-1',
        organization: 'Vishwakarma Institute of Technology Pune.',
        work_email: 'ashraf.ahmed24@vit.edu',
        contact_name: 'Ashraf Ahmed',
        jurisdiction: 'Academic Pilot',
        domain: 'TRAFFIC',
        infrastructure_scale: '1.8km corridor',
        message: 'Genuine inquiry',
        status: 'PENDING',
        created_at: '2026-12-03T12:00:00Z'
      }
    ]);

    render(<AdminProvisioningModal isOpen onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/ashraf\.ahmed24@vit\.edu/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/mobility\.director@city\.gov/i)).not.toBeInTheDocument();
    expect(screen.getByText(/1 test fixtures hidden in Settings/i)).toBeInTheDocument();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ showTestFixtures: true }));
    window.dispatchEvent(
      new CustomEvent('platform-preferences-change', { detail: { showTestFixtures: true } })
    );

    await waitFor(() => {
      expect(screen.getByText(/mobility\.director@city\.gov/i)).toBeInTheDocument();
    });
  });
});
