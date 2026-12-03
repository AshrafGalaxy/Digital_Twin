import React, { useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Printer,
  Copy,
  Check,
  X,
  FileCheck,
  Hash,
  UserCheck,
  Users
} from 'lucide-react';
import {
  AdvisoryRecommendation,
  AuthorizeAdvisoryPayload,
  DispatchWorkOrder,
  RecommendationStatus
} from '../../types/twin';
import { authorizeAdvisory, loginMunicipalUser } from '../../services/api';
import { formatScenarioUrnText, parseSuggestedAction } from '../../utils/advisoryFormatting';
import { CaveatNoticePill } from '../common/CaveatNoticePill';

interface AuthorizeAdvisoryModalProps {
  advisory: AdvisoryRecommendation;
  initialReviewerName?: string;
  onClose: () => void;
  onAuthorized: (workOrder: DispatchWorkOrder) => void;
}

export const AuthorizeAdvisoryModal: React.FC<AuthorizeAdvisoryModalProps> = ({
  advisory,
  initialReviewerName = 'Traffic Operations Engineer',
  onClose,
  onAuthorized
}) => {
  // Dual-control credentials: Primary Initiating Officer
  const [primaryOfficerName, setPrimaryOfficerName] = useState<string>(initialReviewerName);
  const [primaryBadgeId, setPrimaryBadgeId] = useState<string>('MCC-OPS-4091');
  const [primaryDepartment, setPrimaryDepartment] = useState<string>('Transportation Operations Division');

  // Dual-control credentials: Concurring Secondary Supervisor
  const [concurringOfficerName, setConcurringOfficerName] = useState<string>('Municipal Traffic Supervisor');
  const [concurringBadgeId, setConcurringBadgeId] = useState<string>('MCC-SUP-1088');
  const [concurringDepartment, setConcurringDepartment] = useState<string>('Municipal Traffic Management Cell');
  const [concurringUsername, setConcurringUsername] = useState<string>('');
  const [concurringPassword, setConcurringPassword] = useState<string>('');

  const [shiftId, setShiftId] = useState<string>('SHIFT-EVENING-B');
  const [decision, setDecision] = useState<RecommendationStatus>('ACKNOWLEDGED');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedOrder, setIssuedOrder] = useState<DispatchWorkOrder | null>(null);
  const [copiedHash, setCopiedHash] = useState<boolean>(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!primaryOfficerName.trim() || !primaryBadgeId.trim()) {
      setError('Primary Initiating Officer name and badge ID are mandatory.');
      return;
    }
    if (!concurringOfficerName.trim() || !concurringBadgeId.trim()) {
      setError('Concurring Secondary Supervisor name and badge ID are mandatory for dual-control authorization.');
      return;
    }

    if (primaryBadgeId.trim().toLowerCase() === concurringBadgeId.trim().toLowerCase()) {
      setError('Dual-control invariant violation: Initiating officer and concurring supervisor cannot share identical badge identifiers.');
      return;
    }

    if (primaryOfficerName.trim().toLowerCase() === concurringOfficerName.trim().toLowerCase()) {
      setError('Dual-control invariant violation: Initiating officer and concurring supervisor cannot be identical individuals.');
      return;
    }
    if (!concurringUsername.trim() || !concurringPassword) {
      setError('The concurring officer must sign in with a different municipal account.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const concurringSession = await loginMunicipalUser(concurringUsername.trim(), concurringPassword);
      if (!concurringSession.token) {
        setError('The concurring officer session did not return a token.');
        return;
      }
      const payload: AuthorizeAdvisoryPayload = {
        primaryOfficer: {
          officerName: primaryOfficerName.trim(),
          badgeId: primaryBadgeId.trim(),
          department: primaryDepartment.trim() || 'Transportation Operations Division'
        },
        concurringOfficer: {
          officerName: concurringOfficerName.trim(),
          badgeId: concurringBadgeId.trim(),
          department: concurringDepartment.trim() || 'Municipal Traffic Management Cell'
        },
        concurringToken: concurringSession.token,
        badgeId: primaryBadgeId.trim(),
        reviewer: primaryOfficerName.trim(),
        shiftId: shiftId.trim(),
        decision,
        notes: notes.trim() || undefined
      };
      const order = await authorizeAdvisory(advisory.recommendationId, payload);
      setIssuedOrder(order);
      onAuthorized(order);
    } catch (err: any) {
      console.error('Authorization dispatch error', err);
      setError(err?.message || 'Failed to authorize advisory and generate municipal dispatch order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyHash = () => {
    if (!issuedOrder) return;
    navigator.clipboard.writeText(issuedOrder.tamperEvidentHash);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2000);
  };

  const handleDownloadJson = () => {
    if (!issuedOrder) return;
    const blob = new Blob([JSON.stringify(issuedOrder, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${issuedOrder.dispatchOrderId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    window.print();
  };

  const parsedAction = parseSuggestedAction(advisory.suggestedAction);
  const shortTargetEntity = formatScenarioUrnText(advisory.targetEntityId) || 'N/A';

  return (
    <div className="modal-backdrop">
      <div className="authorize-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="authorize-modal-heading">
        {/* Modal Header */}
        <div className="authorize-modal-header">
          <div className="authorize-modal-title-group">
            <div className="authorize-modal-icon-badge" aria-hidden="true">
              <ShieldCheck size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2
                id="authorize-modal-heading"
                style={{ fontSize: '15px', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}
              >
                {issuedOrder ? 'Municipal Dispatch Order Issued' : 'Dual-Control Operator Authorization Workflow'}
              </h2>
              <span style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono)' }}>
                {advisory.recommendationId} | {shortTargetEntity}
              </span>
            </div>
          </div>
          <div className="authorize-modal-header-actions">
            <CaveatNoticePill
              label="Governance Policy"
              title="Mandatory Non-Actuation Governance"
              message="The platform is strictly read-only decision support. Authorizing generates an immutable dispatch work order requiring dual-officer verification and a cryptographic SHA-256 hash. No physical actuator signal is emitted; field implementation requires offline authorization outside the platform."
            />
            <button
              type="button"
              className="authorize-modal-close-btn"
              onClick={onClose}
              aria-label="Close dialog"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {!issuedOrder ? (
          /* Authorization Form */
          <form onSubmit={handleSubmit} className="authorize-modal-form">
            <div className="authorize-modal-body">
              {/* Action Proposal Review Card (placed upfront so operators see scope first) */}
              <div className="authorize-scope-card">
                <span className="authorize-scope-heading">Work Order Scope Summary</span>
                <p style={{ fontSize: '12.5px', color: 'var(--color-text)', margin: 0, lineHeight: 1.45 }}>
                  {parsedAction.summaryText}
                </p>
                {parsedAction.params.length > 0 && (
                  <div className="action-param-chips">
                    {parsedAction.params.map((p) => (
                      <span key={p.label} className="action-param-chip">
                        <span className="action-param-chip-label">{p.label}:</span>{' '}
                        <span className="action-param-chip-val">{p.value}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {error && (
                <div className="provisioning-error-banner" role="alert" style={{ marginBottom: 0 }}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {/* Officer 1: Primary Initiating Officer */}
              <div className="authorize-section-card">
                <div className="authorize-section-header">
                  <span className="authorize-section-title">
                    <UserCheck size={14} color="var(--color-primary)" />
                    1. Primary Initiating Officer (Reviewer)
                  </span>
                </div>
                <div className="form-grid-2col">
                  <div className="form-field-wrap">
                    <label htmlFor="auth-primary-name" className="form-label">
                      Officer Name <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-primary-name"
                      type="text"
                      required
                      className="form-text-input no-icon"
                      value={primaryOfficerName}
                      onChange={(e) => setPrimaryOfficerName(e.target.value)}
                      placeholder="e.g. A. Sharma"
                    />
                  </div>
                  <div className="form-field-wrap">
                    <label htmlFor="auth-primary-badge" className="form-label">
                      Dispatcher Badge ID <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-primary-badge"
                      type="text"
                      required
                      className="form-text-input no-icon mono-input"
                      value={primaryBadgeId}
                      onChange={(e) => setPrimaryBadgeId(e.target.value)}
                      placeholder="e.g. MCC-OPS-4091"
                    />
                  </div>
                </div>
                <div className="form-field-wrap">
                  <label htmlFor="auth-primary-dept" className="form-label">
                    Department / Division
                  </label>
                  <input
                    id="auth-primary-dept"
                    type="text"
                    className="form-text-input no-icon"
                    value={primaryDepartment}
                    onChange={(e) => setPrimaryDepartment(e.target.value)}
                    placeholder="e.g. Transportation Operations Division"
                  />
                </div>
              </div>

              {/* Officer 2: Concurring Secondary Supervisor */}
              <div className="authorize-section-card">
                <div className="authorize-section-header">
                  <span className="authorize-section-title">
                    <ShieldCheck size={14} color="var(--color-success)" />
                    2. Concurring Secondary Supervisor (Approver)
                  </span>
                </div>
                <div className="form-grid-2col">
                  <div className="form-field-wrap">
                    <label htmlFor="auth-concurring-name" className="form-label">
                      Supervisor Name <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-concurring-name"
                      type="text"
                      required
                      className="form-text-input no-icon"
                      value={concurringOfficerName}
                      onChange={(e) => setConcurringOfficerName(e.target.value)}
                      placeholder="e.g. M. Kulkarni"
                    />
                  </div>
                  <div className="form-field-wrap">
                    <label htmlFor="auth-concurring-badge" className="form-label">
                      Supervisor Badge ID <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-concurring-badge"
                      type="text"
                      required
                      className="form-text-input no-icon mono-input"
                      value={concurringBadgeId}
                      onChange={(e) => setConcurringBadgeId(e.target.value)}
                      placeholder="e.g. MCC-SUP-1088"
                    />
                  </div>
                </div>
                <div className="form-field-wrap">
                  <label htmlFor="auth-concurring-dept" className="form-label">
                    Department / Division
                  </label>
                  <input
                    id="auth-concurring-dept"
                    type="text"
                    className="form-text-input no-icon"
                    value={concurringDepartment}
                    onChange={(e) => setConcurringDepartment(e.target.value)}
                    placeholder="e.g. Municipal Traffic Management Cell"
                  />
                </div>
                <p className="authorize-subnote">
                  The signed-in officer is the primary approver. The concurring officer must authenticate with a separate municipal account.
                </p>
                <div className="form-grid-2col">
                  <div className="form-field-wrap">
                    <label htmlFor="auth-concurring-username" className="form-label">
                      Concurring Account <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-concurring-username"
                      type="text"
                      required
                      autoComplete="username"
                      className="form-text-input no-icon"
                      value={concurringUsername}
                      onChange={(e) => setConcurringUsername(e.target.value)}
                      placeholder="Supervisor username"
                    />
                  </div>
                  <div className="form-field-wrap">
                    <label htmlFor="auth-concurring-password" className="form-label">
                      Concurring Password <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-concurring-password"
                      type="password"
                      required
                      autoComplete="current-password"
                      className="form-text-input no-icon"
                      value={concurringPassword}
                      onChange={(e) => setConcurringPassword(e.target.value)}
                      placeholder="Supervisor password"
                    />
                  </div>
                </div>
              </div>

              {/* 3. Dispatch Decision & Operational Justification */}
              <div className="authorize-section-card">
                <div className="authorize-section-header">
                  <span className="authorize-section-title">
                    <Users size={14} color="var(--color-primary)" />
                    3. Dispatch Decision &amp; Operational Justification
                  </span>
                </div>
                <div className="form-grid-2col">
                  <div className="form-field-wrap">
                    <label htmlFor="auth-shift-id" className="form-label">
                      Operating Shift ID <span className="req-star">*</span>
                    </label>
                    <input
                      id="auth-shift-id"
                      type="text"
                      required
                      className="form-text-input no-icon mono-input"
                      value={shiftId}
                      onChange={(e) => setShiftId(e.target.value)}
                      placeholder="e.g. SHIFT-EVENING-B"
                    />
                  </div>
                  <div className="form-field-wrap">
                    <label htmlFor="auth-decision-select" className="form-label">
                      Authorization Decision <span className="req-star">*</span>
                    </label>
                    <div className="form-select-container">
                      <select
                        id="auth-decision-select"
                        className="form-select-input"
                        value={decision}
                        onChange={(e) => setDecision(e.target.value as RecommendationStatus)}
                      >
                        <option value="ACKNOWLEDGED">ACKNOWLEDGED (Authorize Dispatch Order)</option>
                        <option value="UNDER_REVIEW">UNDER REVIEW (Pending Field Observation)</option>
                        <option value="DISMISSED">DISMISSED (Reject / Operationally Infeasible)</option>
                      </select>
                      <ChevronDown size={15} className="select-chevron-icon" aria-hidden="true" />
                    </div>
                  </div>
                </div>
                <div className="form-field-wrap">
                  <label htmlFor="auth-operational-notes" className="form-label">
                    Operational Notes &amp; Field Verification Justification
                  </label>
                  <textarea
                    id="auth-operational-notes"
                    className="form-textarea-input"
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Document observations regarding queued demand, safety compliance, or field coordination..."
                  />
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="authorize-modal-footer">
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                style={{ height: '34px' }}
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="eval-action-btn eval-action-primary"
                style={{ height: '34px' }}
                disabled={submitting || !primaryBadgeId.trim() || !concurringBadgeId.trim()}
              >
                <FileCheck size={14} />
                <span>{submitting ? 'Generating Cryptographic Order...' : 'Authorize Dual-Control Dispatch Order'}</span>
              </button>
            </div>
          </form>
        ) : (
          /* Issued Dispatch Order Ticket */
          <>
            <div className="authorize-modal-body">
              <div style={{
                background: 'var(--color-success-subtle)',
                border: '1px solid rgba(34, 197, 94, 0.35)',
                borderRadius: 'var(--radius-md, 8px)',
                padding: '14px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px'
              }}>
                <CheckCircle2 size={22} color="var(--color-success)" style={{ flexShrink: 0 }} />
                <div>
                  <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--color-success)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Dual-Control Municipal Work Order Issued &amp; Authenticated
                  </span>
                  <div style={{ fontSize: '17px', fontWeight: 800, fontFamily: 'var(--font-mono)', color: 'var(--color-text)', marginTop: '2px' }}>
                    {issuedOrder.dispatchOrderId}
                  </div>
                </div>
              </div>

              {/* SHA-256 Tamper-Evident Hash Box */}
              <div className="authorize-section-card" style={{ padding: '12px 14px', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Hash size={13} color="var(--color-primary)" />
                    <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                      Cryptographic SHA-256 Audit Hash
                    </span>
                  </div>
                  <button
                    type="button"
                    className="analytics-action-btn analytics-action-btn-neutral"
                    onClick={handleCopyHash}
                    style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                  >
                    {copiedHash ? <Check size={11} color="var(--color-success)" /> : <Copy size={11} />}
                    <span>{copiedHash ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  color: 'var(--color-primary)',
                  wordBreak: 'break-all',
                  background: 'var(--color-primary-subtle)',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)'
                }}>
                  {issuedOrder.tamperEvidentHash}
                </div>
              </div>

              {/* Dispatch Details Grid */}
              <div className="authorize-section-card" style={{ gap: '10px' }}>
                <div className="form-grid-2col" style={{ gap: '10px', fontSize: '12px' }}>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Target Asset</span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
                      {formatScenarioUrnText(issuedOrder.targetEntityId)}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Authorized Officers</span>
                    <span style={{ color: 'var(--color-text)' }}>{issuedOrder.authorizedBy}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Officer Badge Numbers</span>
                    <span style={{ color: 'var(--color-text)', fontFamily: 'var(--font-mono)' }}>{issuedOrder.badgeId}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Duty Shift</span>
                    <span style={{ color: 'var(--color-text)', fontFamily: 'var(--font-mono)' }}>{issuedOrder.shiftId}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Decision Status</span>
                    <span style={{ color: 'var(--color-text)', fontWeight: 600 }}>{issuedOrder.decision}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>Issued At</span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
                      {new Date(issuedOrder.issuedAt).toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Ticket Footer */}
            <div className="authorize-modal-footer" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="eval-action-btn eval-action-neutral"
                  style={{ height: '34px' }}
                  onClick={handleDownloadJson}
                >
                  <Download size={13} />
                  <span>Download Ticket (JSON)</span>
                </button>
                <button
                  type="button"
                  className="eval-action-btn eval-action-neutral"
                  style={{ height: '34px' }}
                  onClick={handlePrint}
                >
                  <Printer size={13} />
                  <span>Print Work Order</span>
                </button>
              </div>
              <button
                type="button"
                className="eval-action-btn eval-action-primary"
                style={{ height: '34px' }}
                onClick={onClose}
              >
                Close &amp; Return
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
