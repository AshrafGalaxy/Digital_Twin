import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StudyAreaOnboardingPanel } from './StudyAreaOnboardingPanel';
import * as api from '../../services/api';

vi.mock('../../services/api', () => ({
  fetchStudyAreas: vi.fn(),
  onboardStudyArea: vi.fn(),
  verifyStudyAreaLayers: vi.fn(),
  fetchStudyAreaTopology: vi.fn(),
}));

describe('StudyAreaOnboardingPanel', () => {
  beforeEach(() => {
    vi.mocked(api.fetchStudyAreas).mockResolvedValue({
      count: 1,
      studyAreas: [
        {
          id: 'corridor-demo-1',
          name: 'MG Road Corridor',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
          primaryHighway: 'MG Road',
          corridorLengthKm: 1.1,
          activeTopologyVersion: '1.0.0',
          crs: 'EPSG:4326',
          intersectionsCount: 2,
          roadSegmentsCount: 1,
          isVerified: false,
          canPromoteToAdvisory: false,
          verificationLayers: {
            imported_base_map: true,
            verified_network: false,
            connected_devices: false,
            safety_policy: true,
            calibration: false,
          },
          centerLatitude: 12.9716,
          centerLongitude: 77.5996,
          timezone: 'Asia/Kolkata',
          status: 'UNVERIFIED_IMPORT',
          createdAt: '2026-11-30T10:00:00Z',
        },
      ],
    });
  });

  it('lists onboarded study areas and previews topology on map', async () => {
    const mockTopology = {
      topologyId: 'topo-1',
      studyAreaId: 'corridor-demo-1',
      version: '1.0.0',
      networkGeojson: { type: 'FeatureCollection', features: [] },
      intersectionsCount: 2,
      roadSegmentsCount: 1,
      isVerified: false,
      canPromoteToAdvisory: false,
      verificationLayers: {},
      calibrationParams: {},
      centerLatitude: 12.9716,
      centerLongitude: 77.5996,
      timezone: 'Asia/Kolkata',
      status: 'UNVERIFIED_IMPORT',
      createdAt: '2026-11-30T10:00:00Z',
    };
    vi.mocked(api.fetchStudyAreaTopology).mockResolvedValueOnce({ topology: mockTopology });
    const onActivateStudyArea = vi.fn();

    render(<StudyAreaOnboardingPanel onActivateStudyArea={onActivateStudyArea} />);

    expect(await screen.findByText('MG Road Corridor')).toBeInTheDocument();
    expect(screen.getByText('UNVERIFIED_IMPORT')).toBeInTheDocument();
    expect(screen.getByText('Blocked (Unverified)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Preview on Map/i }));

    await waitFor(() => {
      expect(api.fetchStudyAreaTopology).toHaveBeenCalledWith('corridor-demo-1');
      expect(onActivateStudyArea).toHaveBeenCalledWith(mockTopology);
    });
  });

  it('loads sample network and submits onboarding request', async () => {
    vi.mocked(api.onboardStudyArea).mockResolvedValueOnce({
      studyArea: {
        id: 'corridor-sample-1234',
        name: 'Sample Civic Corridor',
        city: 'Bengaluru',
        state: 'Karnataka',
        country: 'India',
        corridorLengthKm: 1.08,
        activeTopologyVersion: '1.0.0',
        crs: 'EPSG:4326',
        intersectionsCount: 2,
        roadSegmentsCount: 1,
        isVerified: false,
        canPromoteToAdvisory: false,
        verificationLayers: {},
        timezone: 'Asia/Kolkata',
        status: 'UNVERIFIED_IMPORT',
        createdAt: '2026-11-30T10:00:00Z',
      },
    });

    render(<StudyAreaOnboardingPanel />);
    await screen.findByText('MG Road Corridor');

    fireEvent.click(screen.getByRole('button', { name: /Onboard Study Area/i }));
    fireEvent.click(screen.getByRole('button', { name: /Load Sample Network/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit Study Area Import/i }));

    await waitFor(() => {
      expect(api.onboardStudyArea).toHaveBeenCalledTimes(1);
    });
  });
});
