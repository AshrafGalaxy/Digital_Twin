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
  AuthUser,
  AuthorizeAdvisoryPayload,
  DispatchWorkOrder,
  RecommendationStatus,
  SafetyConstraintChecklist
} from '../../types/twin';
import {
  authorizeAdvisory,
  loginMunicipalUser,
  reviewRecommendation
} from '../../services/api';
import { formatScenarioUrnText, parseSuggestedAction } from '../../utils/advisoryFormatting';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { useNotify } from '../common/NotificationContext';

interface AuthorizeAdvisoryModalProps {
  advisory: AdvisoryRecommendation;
  currentUser?: AuthUser | null;
  initialReviewerName?: string;
  onClose: () => void;
  onAuthorized: (workOrder: DispatchWorkOrder) => void;
  onReviewed?: (updatedAdvisory: AdvisoryRecommendation) => void;
}

function getSafetyChecklistFailure(checklist?: SafetyConstraintChecklist | null): string | null {
  if (!checklist) {
    return 'Statutory safety checklist is missing. Run signal/safety evaluation before dispatch authorization.';
  }
  const failed: string[] = [];
  if (!checklist.pedestrianPhaseSafe) failed.push('pedestrian clearance');
  if (!checklist.minGreenSatisfied) failed.push('minimum green');
  if (!checklist.maxWaitThresholdSafe) failed.push('saturation wait threshold');
  if (!checklist.emergencyPreemptionClear) failed.push('emergency preemption');
  if (failed.length === 0) return null;
  return `Statutory safety bounds failed (${failed.join(', ')}). Dispatch authorization blocked.`;
}

export const AuthorizeAdvisoryModal: React.FC<AuthorizeAdvisoryModalProps> = ({
  advisory,
  currentUser,
  initialReviewerName = 'Session Officer',
  onClose,
  onAuthorized,
  onReviewed
}) => {
  const notify = useNotify();
  const authenticatedPrimaryName = currentUser?.name?.trim() || initialReviewerName;
  const authenticatedPrimarySubject = currentUser?.id?.trim() || 'UNAUTHENTICATED-SESSION';
  const authenticatedPrimaryDepartment =
    currentUser?.department?.trim() || 'Transportation Operations Division';
  const authenticatedPrimaryRole = currentUser?.role || 'Session Officer';

  // Concurring officer authentication credentials (verified dynamically server-side)
  const [concurringUsername, setConcurringUsername] = useState<string>('');
  const [concurringPassword, setConcurringPassword] = useState<string>('');

  const [shiftId, setShiftId] = useState<string>('SHIFT-EVENING-B');
  const [decision, setDecision] = useState<RecommendationStatus>('ACKNOWLEDGED');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedOrder, setIssuedOrder] = useState<DispatchWorkOrder | null>(null);
  const [copiedHash, setCopiedHash] = useState<boolean>(false);

  const isAuthorizationDecision = decision === 'ACKNOWLEDGED';
  const safetyChecklistError = isAuthorizationDecision
    ? getSafetyChecklistFailure(advisory.safetyChecklist)
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!currentUser?.token && isAuthorizationDecision) {
      setError('Active authenticated municipal session required to authorize dispatch orders.');
      return;
    }

    if (!isAuthorizationDecision) {
      try {
        setSubmitting(true);
        setError(null);
        const updated = await reviewRecommendation(
          advisory.recommendationId,
          decision,
          authenticatedPrimaryName,
          notes.trim() || undefined
        );
        onReviewed?.(updated);
        onClose();
      } catch (err: any) {
        console.error('Advisory review transition error', err);
        setError(err?.message || 'Failed to record governance review transition.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (safetyChecklistError) {
      setError(safetyChecklistError);
      return;
    }

    if (!concurringUsername.trim() || !concurringPassword) {
      setError('A distinct concurring officer must authenticate to authorize dispatch.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const concurringSession = await loginMunicipalUser(
        concurringUsername.trim(),
        concurringPassword
      );
      if (!concurringSession.token) {
        setError('The concurring officer session did not return a token.');
        return;
      }
      if (
        concurringSession.id &&
        authenticatedPrimarySubject &&
        concurringSession.id.toLowerCase() === authenticatedPrimarySubject.toLowerCase()
      ) {
        setError(
          'Dual-control invariant violation: The concurring account must belong to a different officer.'
        );
        return;
      }

      const payload: AuthorizeAdvisoryPayload = {
        primaryOfficer: {
          officerName: authenticatedPrimaryName,
          badgeId: authenticatedPrimarySubject,
          department: authenticatedPrimaryDepartment
        },
        concurringOfficer: {
          officerName: concurringSession.name,
          badgeId: concurringSession.id,
          department: concurringSession.department || 'Municipal Traffic Management Cell'
        },
        concurringToken: concurringSession.token,
        badgeId: authenticatedPrimarySubject,
        reviewer: authenticatedPrimaryName,
        shiftId: shiftId.trim(),
        decision: 'ACKNOWLEDGED',
        notes: notes.trim() || undefined
      };
      const order = await authorizeAdvisory(advisory.recommendationId, payload);
      setIssuedOrder(order);
      onAuthorized(order);
    } catch (err: any) {
      console.error('Authorization dispatch error', err);
      const msg = err?.message || 'Failed to authorize advisory and generate municipal dispatch order.';
      setError(msg);
      notify.error('Authorization Failed', msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyHash = () => {
    if (!issuedOrder) return;
    try {
      navigator.clipboard?.writeText(issuedOrder.tamperEvidentHash);
      setCopiedHash(true);
      notify.success('Dispatch Hash Copied', 'SHA-256 verification digest copied to clipboard.');
      setTimeout(() => setCopiedHash(false), 2000);
    } catch {
      notify.error('Clipboard Copy Failed', 'Unable to copy SHA-256 digest.');
    }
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
    notify.success('Dispatch Order Exported', `Downloaded ${issuedOrder.dispatchOrderId}.json.`);
  };

  const handlePrint = () => {
    window.print();
  };

  const parsedAction = parseSuggestedAction(advisory.suggestedAction);
  const shortTargetEntity = formatScenarioUrnText(advisory.targetEntityId) || 'N/A';

  return (
    <div className="modal-backdrop">
      <div
        className="authorize-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="authorize-modal-heading"
      >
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
                {issuedOrder
                  ? 'Municipal Dispatch Order Issued'
                  : isAuthorizationDecision
                  ? 'Dual-Control Operator Authorization Workflow'
                  : 'Governance Review Transition'}
              </h2>
              <span
                style={{
                  fontSize: '11.5px',
                  color: 'var(--color-text-secondary)',
                  fontFamily: 'var(--font-mono)'
                }}
              >
                {advisory.recommendationId} | {shortTargetEntity}
              </span>
            </div>
          </div>
          <div className="authorize-modal-header-actions">
            <CaveatNoticePill
              label="Governance Policy"
              title="Mandatory Non-Actuation Governance"
              message="The platform is strictly read-only decision support. Authorizing an ACKNOWLEDGED recommendation generates an immutable dispatch work order verified against JWT officer identities and a cryptographic SHA-256 hash. No physical actuator signal is emitted."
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
          <form onSubmit={handleSubmit} className="authorize-modal-form">
            <div className="authorize-modal-body">
              {/* Work Order Scope Summary */}
              <div className="authorize-scope-card">
                <span className="authorize-scope-heading">Work Order Scope Summary</span>
                <p
                  style={{
                    fontSize: '12.5px',
                    color: 'var(--color-text)',
                    margin: 0,
                    lineHeight: 1.45
                  }}
                >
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

              {safetyChecklistError && (
                <div className="provisioning-error-banner" role="alert" style={{ marginBottom: 0 }}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{safetyChecklistError}</span>
                </div>
              )}

              {error && (
                <div className="provisioning-error-banner" role="alert" style={{ marginBottom: 0 }}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {/* 1. Primary Authenticated Officer (Read-Only JWT Identity) */}
              <div className="authorize-section-card">
                <div className="authorize-section-header">
                  <span className="authorize-section-title">
                    <UserCheck size={14} color="var(--color-primary)" />
                    1. Primary Authenticated Officer (JWT Bound)
                  </span>
                </div>
                <div className="form-grid-2col" style={{ fontSize: '12px', gap: '8px' }}>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Authenticated Officer
                    </span>
                    <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>
                      {authenticatedPrimaryName}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Session Subject ID
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
                      {authenticatedPrimarySubject}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Role Clearance
                    </span>
                    <span style={{ color: 'var(--color-text)' }}>{authenticatedPrimaryRole}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Department / Cell
                    </span>
                    <span style={{ color: 'var(--color-text)' }}>{authenticatedPrimaryDepartment}</span>
                  </div>
                </div>
              </div>

              {/* 2. Decision Selection & Operational Justification */}
              <div className="authorize-section-card">
                <div className="authorize-section-header">
                  <span className="authorize-section-title">
                    <Users size={14} color="var(--color-primary)" />
                    2. Governance Decision &amp; Operational Justification
                  </span>
                </div>
                <div className="form-grid-2col">
                  <div className="form-field-wrap">
                    <label htmlFor="auth-decision-select" className="form-label">
                      Governance Action <span className="req-star">*</span>
                    </label>
                    <div className="form-select-container">
                      <select
                        id="auth-decision-select"
                        className="form-select-input"
                        value={decision}
                        onChange={(e) => {
                          setError(null);
                          setDecision(e.target.value as RecommendationStatus);
                        }}
                      >
                        <option value="ACKNOWLEDGED">ACKNOWLEDGED (Authorize Dispatch Order)</option>
                        <option value="UNDER_REVIEW">UNDER REVIEW (Pending Field Observation)</option>
                        <option value="DISMISSED">DISMISSED (Reject / No Dispatch Order)</option>
                      </select>
                      <ChevronDown size={15} className="select-chevron-icon" aria-hidden="true" />
                    </div>
                  </div>

                  {isAuthorizationDecision ? (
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
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', fontSize: '11.5px', color: 'var(--color-text-secondary)' }}>
                      Recorded via <code>POST /review</code> without minting a dispatch order.
                    </div>
                  )}
                </div>

                <div className="form-field-wrap">
                  <label htmlFor="auth-operational-notes" className="form-label">
                    Operational Notes &amp; Justification
                  </label>
                  <textarea
                    id="auth-operational-notes"
                    className="form-textarea-input"
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Document field verification, safety observations, or dismissal rationale..."
                  />
                </div>
              </div>

              {/* 3. Concurring Supervisor Authentication (Required only for MDO Authorization) */}
              {isAuthorizationDecision && (
                <div className="authorize-section-card">
                  <div className="authorize-section-header">
                    <span className="authorize-section-title">
                      <ShieldCheck size={14} color="var(--color-success)" />
                      3. Concurring Secondary Supervisor Verification
                    </span>
                  </div>
                  <p className="authorize-subnote">
                    Dual-control authorization requires authentication from a separate operational supervisor account. Server assigns supervisor name and badge from the verified token.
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
                        placeholder="Supervisor username or email"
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
              )}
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
                disabled={
                  submitting ||
                  (isAuthorizationDecision &&
                    (Boolean(safetyChecklistError) ||
                      !concurringUsername.trim() ||
                      !concurringPassword))
                }
              >
                <FileCheck size={14} />
                <span>
                  {submitting
                    ? isAuthorizationDecision
                      ? 'Generating Cryptographic Order...'
                      : 'Recording Governance Review...'
                    : isAuthorizationDecision
                    ? 'Authorize Dual-Control Dispatch Order'
                    : decision === 'DISMISSED'
                    ? 'Dismiss Recommendation (No MDO)'
                    : 'Mark Under Review'}
                </span>
              </button>
            </div>
          </form>
        ) : (
          /* Issued Dispatch Order Ticket */
          <>
            <div className="authorize-modal-body">
              <div
                style={{
                  background: 'var(--color-success-subtle)',
                  border: '1px solid rgba(34, 197, 94, 0.35)',
                  borderRadius: 'var(--radius-md, 8px)',
                  padding: '14px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px'
                }}
              >
                <CheckCircle2 size={22} color="var(--color-success)" style={{ flexShrink: 0 }} />
                <div>
                  <span
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 700,
                      color: 'var(--color-success)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em'
                    }}
                  >
                    Dual-Control Municipal Work Order Issued &amp; Authenticated
                  </span>
                  <div
                    style={{
                      fontSize: '17px',
                      fontWeight: 800,
                      fontFamily: 'var(--font-mono)',
                      color: 'var(--color-text)',
                      marginTop: '2px'
                    }}
                  >
                    {issuedOrder.dispatchOrderId}
                  </div>
                </div>
              </div>

              {/* SHA-256 Tamper-Evident Hash Box */}
              <div className="authorize-section-card" style={{ padding: '12px 14px', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Hash size={13} color="var(--color-primary)" />
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: 700,
                        color: 'var(--color-text-secondary)',
                        textTransform: 'uppercase'
                      }}
                    >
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
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '11px',
                    color: 'var(--color-primary)',
                    wordBreak: 'break-all',
                    background: 'var(--color-primary-subtle)',
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)'
                  }}
                >
                  {issuedOrder.tamperEvidentHash}
                </div>
              </div>

              {/* Dispatch Details Grid */}
              <div className="authorize-section-card" style={{ gap: '10px' }}>
                <div className="form-grid-2col" style={{ gap: '10px', fontSize: '12px' }}>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Target Asset
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
                      {formatScenarioUrnText(issuedOrder.targetEntityId)}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Authorized Officers
                    </span>
                    <span style={{ color: 'var(--color-text)' }}>{issuedOrder.authorizedBy}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Officer Subject IDs
                    </span>
                    <span style={{ color: 'var(--color-text)', fontFamily: 'var(--font-mono)' }}>
                      {issuedOrder.badgeId}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Duty Shift
                    </span>
                    <span style={{ color: 'var(--color-text)', fontFamily: 'var(--font-mono)' }}>
                      {issuedOrder.shiftId}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Decision Status
                    </span>
                    <span style={{ color: 'var(--color-text)', fontWeight: 600 }}>
                      {issuedOrder.decision}
                    </span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '10.5px' }}>
                      Issued At
                    </span>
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
