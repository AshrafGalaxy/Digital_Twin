import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthorizeAdvisoryModal } from './AuthorizeAdvisoryModal';
import * as api from '../../services/api';
import { AdvisoryRecommendation, AuthUser } from '../../types/twin';

vi.mock('../../services/api', () => ({
  authorizeAdvisory: vi.fn(),
  loginMunicipalUser: vi.fn(),
  reviewRecommendation: vi.fn(),
}));

const CURRENT_USER: AuthUser = {
  id: 'usr-traffic-01',
  name: 'Ramesh Kadam',
  email: 'traffic@pmc.gov.in',
  role: 'Traffic Systems Engineer',
  department: 'Transportation Operations Division',
  token: 'mock-jwt-token',
  authenticatedAt: '2026-12-07T10:00:00Z',
};

const BASE_ADVISORY: AdvisoryRecommendation = {
  recommendationId: 'REC-TEST-GOV-01',
  domain: 'TRAFFIC',
  severity: 'WARNING',
  status: 'ACTIVE',
  targetEntityId: 'urn:ngsi-ld:Intersection:PUNE:INT-VN-01',
  title: 'Green Split Extension Advisory',
  description: 'Queue spillback mitigation advisory.',
  triggerRule: 'RULE-WEBSTER',
  evidence: {
    sourceMode: 'SIMULATION',
    metricName: 'averageDelaySec',
    observedOrPredictedValue: 32.0,
    threshold: 38.0,
    unit: 's',
    confidenceScore: 0.92,
    timestamp: '2026-12-07T10:00:00Z',
  },
  suggestedAction: 'Extend phase 1 green split by 10s.',
  safetyChecklist: {
    pedestrianPhaseSafe: true,
    maxWaitThresholdSafe: true,
    emergencyPreemptionClear: true,
    minGreenSatisfied: true,
  },
  humanApprovalRequired: true,
  governanceNotice: 'Advisory only.',
  auditTrail: [],
  createdAt: '2026-12-07T10:00:00Z',
  updatedAt: '2026-12-07T10:00:00Z',
};

describe('AuthorizeAdvisoryModal BUG-85 JWT identity, review routing, and safety gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays read-only authenticated officer identity without fake editable MCC-OPS-4091 inputs', () => {
    render(
      <AuthorizeAdvisoryModal
        advisory={BASE_ADVISORY}
        currentUser={CURRENT_USER}
        onClose={vi.fn()}
        onAuthorized={vi.fn()}
      />
    );

    expect(screen.getByText('Ramesh Kadam')).toBeInTheDocument();
    expect(screen.getByText('usr-traffic-01')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('MCC-OPS-4091')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('MCC-SUP-1088')).not.toBeInTheDocument();
  });

  it('routes DISMISSED decisions through reviewRecommendation without calling authorizeAdvisory', async () => {
    const onReviewed = vi.fn();
    const onAuthorized = vi.fn();
    const onClose = vi.fn();
    vi.mocked(api.reviewRecommendation).mockResolvedValue({
      ...BASE_ADVISORY,
      status: 'DISMISSED',
    });

    render(
      <AuthorizeAdvisoryModal
        advisory={BASE_ADVISORY}
        currentUser={CURRENT_USER}
        onClose={onClose}
        onAuthorized={onAuthorized}
        onReviewed={onReviewed}
      />
    );

    fireEvent.change(screen.getByLabelText(/Governance Action/i), {
      target: { value: 'DISMISSED' },
    });
    fireEvent.change(screen.getByLabelText(/Operational Notes/i), {
      target: { value: 'Roadwork closed approach.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Dismiss Recommendation \(No MDO\)/i }));

    await waitFor(() => {
      expect(api.reviewRecommendation).toHaveBeenCalledWith(
        'REC-TEST-GOV-01',
        'DISMISSED',
        'Ramesh Kadam',
        'Roadwork closed approach.'
      );
    });
    expect(api.authorizeAdvisory).not.toHaveBeenCalled();
    expect(onAuthorized).not.toHaveBeenCalled();
    expect(onReviewed).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables dispatch authorization and warns when statutory safetyChecklist bounds fail', () => {
    const unsafeAdvisory: AdvisoryRecommendation = {
      ...BASE_ADVISORY,
      safetyChecklist: {
        pedestrianPhaseSafe: false,
        maxWaitThresholdSafe: true,
        emergencyPreemptionClear: true,
        minGreenSatisfied: true,
      },
    };

    render(
      <AuthorizeAdvisoryModal
        advisory={unsafeAdvisory}
        currentUser={CURRENT_USER}
        onClose={vi.fn()}
        onAuthorized={vi.fn()}
      />
    );

    expect(screen.getByText(/Statutory safety bounds failed \(pedestrian clearance\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Authorize Dual-Control Dispatch Order/i })).toBeDisabled();
  });
});
