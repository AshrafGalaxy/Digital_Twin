import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdvisoryRecommendation } from '../../types/twin';
import { AdvisoryDossierModal } from './AdvisoryDossierModal';

const sampleAdvisory: AdvisoryRecommendation = {
  recommendationId: 'REC-SCEN-TEST01',
  domain: 'TRAFFIC',
  severity: 'WARNING',
  status: 'ACTIVE',
  targetEntityId: 'urn:ngsi-ld:Intersection:PUNE:INT-VN-01',
  title: 'Simulated Arterial Dynamic Green Extension Proposed',
  description: 'RUN-A1B2C3D4 (SCEN-INT-01, Seed 42) simulated a -14.2% delay reduction.',
  triggerRule: 'RULE-SIMULATION-SCEN-INT-01',
  evidence: {
    sourceMode: 'SIMULATION',
    metricName: 'averageDelaySec',
    observedOrPredictedValue: 32.5,
    threshold: 38.0,
    unit: 'seconds',
    confidenceScore: 0.95,
    timestamp: '2026-12-03T15:00:00Z'
  },
  suggestedAction:
    'Review proposed timing parameters (+15s green extension) in Scenario Studio before municipal dispatch.',
  safetyChecklist: {
    pedestrianPhaseSafe: true,
    maxWaitThresholdSafe: true,
    emergencyPreemptionClear: true,
    minGreenSatisfied: true
  },
  humanApprovalRequired: true,
  governanceNotice: 'Advisory only.',
  auditTrail: [
    {
      timestamp: '2026-12-03T15:00:00Z',
      previousStatus: 'ACTIVE',
      newStatus: 'ACTIVE',
      reviewer: 'Municipal Analyst',
      notes: 'Proposed advisory synthesized from RUN-A1B2C3D4 (SCEN-INT-01).'
    }
  ],
  createdAt: '2026-12-03T15:00:00Z',
  updatedAt: '2026-12-03T15:00:00Z'
};

describe('AdvisoryDossierModal', () => {
  it('displays full evidence, safety checks, audit trail, and triggers authorize callback', () => {
    const onRequestAuthorize = vi.fn();
    const onClose = vi.fn();

    render(
      <AdvisoryDossierModal
        advisory={sampleAdvisory}
        onClose={onClose}
        onRequestAuthorize={onRequestAuthorize}
      />
    );

    expect(
      screen.getByRole('dialog', { name: /Simulated Arterial Dynamic Green Extension Proposed/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/Traceable Telemetry Evidence/i)).toBeInTheDocument();
    expect(screen.getByText(/Statutory Safety Constraint Checklist/i)).toBeInTheDocument();
    expect(screen.getByText(/Chronological Audit History/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Authorize \/ Dispatch Order/i }));
    expect(onRequestAuthorize).toHaveBeenCalledWith(sampleAdvisory);
  });
});
