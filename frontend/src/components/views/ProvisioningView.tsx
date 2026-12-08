import React, { useState } from 'react';
import {
  ArrowLeft,
  FileCheck2,
  CheckCircle2,
  Building2,
  Mail,
  UserCheck,
  MapPin,
  ShieldCheck,
  ChevronDown,
  AlertCircle,
  Copy,
  Check,
  RotateCcw,
  LogIn
} from 'lucide-react';
import { DigitalTwinLogo } from '../common/DigitalTwinLogo';
import { useNotify } from '../common/NotificationContext';
import { submitAccessInquiry } from '../../services/api';

interface ProvisioningViewProps {
  onNavigateHome: () => void;
  onNavigateAuth?: () => void;
}

const RESTRICTED_DOMAINS = [
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'aol.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'zoho.com'
];

const JURISDICTION_LEVELS = [
  'Municipal Corporation / City Council',
  'Metropolitan Regional Transport Authority',
  'State Highway & Public Works Department',
  'Commercial Campus / Special Economic Zone Authority',
  'Public Transit Operating Authority',
  'Emergency Services & Fleet Command',
  'Inter-Agency Oversight & Audit Board'
];

const OPERATIONAL_DOMAINS = [
  'Intelligent Traffic Mobility & Adaptive Control',
  'Municipal Energy Grid & Substation Dispatch',
  'Transit Intermodal Fleet Coordination',
  'Executive Regulatory & Carbon Audit',
  'Cross-Agency Unified Corridor Operations'
];

const INFRASTRUCTURE_SCALES = [
  '1-10 Intersections / Corridors (Pilot Sandbox)',
  '11-50 Intersections / Sub-district Network',
  '51-200 Intersections / Metropolitan Arterial Grid',
  '200+ Intersections / Urban Municipality',
  'Commercial Campus / Microgrid Facilities'
];

export const ProvisioningView: React.FC<ProvisioningViewProps> = ({
  onNavigateHome,
  onNavigateAuth
}) => {
  const notify = useNotify();
  const [organization, setOrganization] = useState<string>('');
  const [workEmail, setWorkEmail] = useState<string>('');
  const [contactName, setContactName] = useState<string>('');
  const [jurisdictionLevel, setJurisdictionLevel] = useState<string>(JURISDICTION_LEVELS[0]);
  const [corridorScope, setCorridorScope] = useState<string>('');
  const [domain, setDomain] = useState<string>(OPERATIONAL_DOMAINS[0]);
  const [infrastructureScale, setInfrastructureScale] = useState<string>(INFRASTRUCTURE_SCALES[0]);
  const [message, setMessage] = useState<string>('');

  const [submitState, setSubmitState] = useState<'idle' | 'transmitting' | 'success'>('idle');
  const [referenceId, setReferenceId] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<boolean>(false);

  const handleOpenAuth = () => {
    if (onNavigateAuth) {
      onNavigateAuth();
      return;
    }
    window.location.hash = 'signin';
  };

  const getEmailFeedback = () => {
    const trimmed = workEmail.trim();
    if (!trimmed) {
      return { status: 'idle', message: '' };
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmed)) {
      return { status: 'invalid', message: 'Invalid email address.' };
    }
    const domainPart = trimmed.split('@')[1]?.toLowerCase();
    if (domainPart && RESTRICTED_DOMAINS.includes(domainPart)) {
      return {
        status: 'restricted',
        message: 'Official agency or institutional domain required.'
      };
    }
    if (
      domainPart &&
      (domainPart.endsWith('.gov') ||
        domainPart.endsWith('.gov.in') ||
        domainPart.includes('transport') ||
        domainPart.includes('city'))
    ) {
      return { status: 'verified', message: 'Verified municipal domain' };
    }
    return { status: 'valid', message: 'Institutional domain accepted' };
  };

  const emailFeedback = getEmailFeedback();

  const handleCopyReference = () => {
    if (!referenceId || !navigator.clipboard) return;
    try {
      navigator.clipboard.writeText(referenceId);
      setCopiedId(true);
      notify.success('Reference ID Copied', `Copied ${referenceId} to clipboard.`);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      notify.error('Clipboard Copy Failed', 'Unable to copy reference ID.');
    }
  };

  const handleResetForm = () => {
    setOrganization('');
    setWorkEmail('');
    setContactName('');
    setCorridorScope('');
    setMessage('');
    setSubmitState('idle');
    setReferenceId('');
    setErrorMessage(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!contactName.trim()) {
      setErrorMessage('Enter your full name and official role.');
      return;
    }
    if (!workEmail.trim() || emailFeedback.status === 'invalid' || emailFeedback.status === 'restricted') {
      setErrorMessage('Enter a valid official municipal or enterprise email address.');
      return;
    }
    if (!organization.trim()) {
      setErrorMessage('Enter your agency or department name.');
      return;
    }
    if (!corridorScope.trim()) {
      setErrorMessage('Enter your target corridor or sector identifier.');
      return;
    }

    setSubmitState('transmitting');
    submitAccessInquiry({
      organization: organization.trim(),
      work_email: workEmail.trim(),
      contact_name: contactName.trim(),
      jurisdiction: `${jurisdictionLevel}: ${corridorScope.trim()}`,
      domain,
      infrastructure_scale: infrastructureScale,
      message: message.trim()
    })
      .then((res) => {
        setReferenceId(res.inquiry_id);
        setSubmitState('success');
        notify.success('Access Inquiry Submitted', `Assigned reference ${res.inquiry_id}.`);
      })
      .catch((err) => {
        setSubmitState('idle');
        const msg = err.message || 'Failed to submit provisioning request. Try again.';
        setErrorMessage(msg);
        notify.error('Submission Failed', msg);
      });
  };

  return (
    <div className="provisioning-page-root">
      <nav className="auth-top-bar" aria-label="Provisioning Navigation">
        <button
          type="button"
          onClick={onNavigateHome}
          className="auth-back-link"
          aria-label="Back to Overview"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          <span>Overview</span>
        </button>
      </nav>

      <main className="provisioning-main-container" id="provisioning-content">
        <div className="provisioning-workspace-grid">
          <aside className="provisioning-context-panel" aria-label="Provisioning workflow summary">
            <div className="provisioning-context-header">
              <button
                type="button"
                className="provisioning-brand-row"
                onClick={onNavigateHome}
                title="Return to Platform Overview"
                aria-label="Return to Platform Overview"
              >
                <DigitalTwinLogo size={26} />
                <span className="brand-name">Digital Twin</span>
              </button>
              <span className="provisioning-eyebrow">Provisioning Intake</span>
              <h1 className="provisioning-page-title">Request Workspace Access</h1>
              <p className="provisioning-page-desc">
                All accounts are request-based and approved by an administrator before sign-in credentials are issued.
              </p>
            </div>

            <div className="provisioning-protocol-list">
              <div className="provisioning-protocol-item">
                <span className="protocol-step-num font-mono">01</span>
                <div className="protocol-step-content">
                  <span className="protocol-step-title">Submit agency scope</span>
                  <p className="protocol-step-desc">
                    Provide your official email, corridor scope, and target network scale.
                  </p>
                </div>
              </div>

              <div className="provisioning-protocol-item">
                <span className="protocol-step-num font-mono">02</span>
                <div className="protocol-step-content">
                  <span className="protocol-step-title">Administrator approval</span>
                  <p className="protocol-step-desc">
                    Your inquiry is verified against your agency before role assignment.
                  </p>
                </div>
              </div>

              <div className="provisioning-protocol-item">
                <span className="protocol-step-num font-mono">03</span>
                <div className="protocol-step-content">
                  <span className="protocol-step-title">Receive credentials & sign in</span>
                  <p className="protocol-step-desc">
                    Approved reviewers receive credentials for read-only decision support.
                  </p>
                </div>
              </div>
            </div>

            <div className="provisioning-trust-footer">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Advisory-only corridor analytics. No autonomous field actuation.</span>
            </div>
          </aside>

          <section className="provisioning-form-panel" aria-label="Provisioning Request Form">
            {submitState === 'success' ? (
              <div className="provisioning-success-panel" role="status">
                <div className="provisioning-success-icon">
                  <CheckCircle2 size={24} aria-hidden="true" />
                </div>

                <h2 className="provisioning-success-title">Provisioning Request Recorded</h2>
                <p className="provisioning-success-desc">
                  Your inquiry for <strong>{organization}</strong> has been saved for administrator review.
                </p>

                <div className="provisioning-ref-card">
                  <span className="provisioning-ref-label font-mono">Reference ID</span>
                  <div className="provisioning-ref-row">
                    <span className="provisioning-ref-code font-mono">{referenceId}</span>
                    <button
                      type="button"
                      onClick={handleCopyReference}
                      className="provisioning-copy-btn"
                      aria-label="Copy Reference ID"
                    >
                      {copiedId ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedId ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>

                <div className="provisioning-next-steps">
                  <div>1. Your request is queued with status PENDING for admin approval.</div>
                  <div>2. Once approved, sign-in credentials are issued to {workEmail}.</div>
                  <div>3. Use those credentials on the Sign In page to enter Twin Console.</div>
                </div>

                <div className="provisioning-success-actions">
                  <button
                    type="button"
                    onClick={handleResetForm}
                    className="provisioning-cancel-btn"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>New Request</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenAuth}
                    className="provisioning-submit-btn"
                  >
                    <LogIn size={14} aria-hidden="true" />
                    <span>Go to Sign In</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="form-card-header">
                  <div>
                    <h2 className="form-card-title">Agency & Corridor Details</h2>
                    <p className="form-card-subtitle">Required fields are marked with *</p>
                  </div>
                </div>

                {errorMessage && (
                  <div className="provisioning-error-banner" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                <form onSubmit={handleSubmit} className="provisioning-form" noValidate>
                  <div className="form-section-group">
                    <div className="form-grid-2col">
                      <div className="form-field-wrap">
                        <label htmlFor="input-contactName" className="form-label">
                          Full Name & Role <span className="req-star">*</span>
                        </label>
                        <div className="form-input-container">
                          <UserCheck size={14} className="input-field-icon" aria-hidden="true" />
                          <input
                            id="input-contactName"
                            type="text"
                            value={contactName}
                            onChange={(e) => setContactName(e.target.value)}
                            placeholder="Dr. Sarah Chen, Traffic Director"
                            className="form-text-input"
                            autoComplete="name"
                            required
                          />
                        </div>
                      </div>

                      <div className="form-field-wrap">
                        <div className="form-label-row">
                          <label htmlFor="input-workEmail" className="form-label">
                            Official Work Email <span className="req-star">*</span>
                          </label>
                          {emailFeedback.message && (
                            <span className={`email-feedback-pill ${emailFeedback.status}`}>
                              {emailFeedback.message}
                            </span>
                          )}
                        </div>
                        <div className="form-input-container">
                          <Mail size={14} className="input-field-icon" aria-hidden="true" />
                          <input
                            id="input-workEmail"
                            type="email"
                            value={workEmail}
                            onChange={(e) => setWorkEmail(e.target.value)}
                            placeholder="name@agency.gov"
                            className={`form-text-input ${
                              emailFeedback.status === 'restricted' || emailFeedback.status === 'invalid'
                                ? 'input-error'
                                : emailFeedback.status === 'verified'
                                ? 'input-success'
                                : ''
                            }`}
                            autoComplete="email"
                            required
                          />
                        </div>
                      </div>
                    </div>

                    <div className="form-grid-2col">
                      <div className="form-field-wrap">
                        <label htmlFor="input-organization" className="form-label">
                          Agency or Organization <span className="req-star">*</span>
                        </label>
                        <div className="form-input-container">
                          <Building2 size={14} className="input-field-icon" aria-hidden="true" />
                          <input
                            id="input-organization"
                            type="text"
                            value={organization}
                            onChange={(e) => setOrganization(e.target.value)}
                            placeholder="Department of Transportation"
                            className="form-text-input"
                            autoComplete="organization"
                            required
                          />
                        </div>
                      </div>

                      <div className="form-field-wrap">
                        <label htmlFor="select-jurisdictionLevel" className="form-label">
                          Jurisdiction Level <span className="req-star">*</span>
                        </label>
                        <div className="form-select-container">
                          <select
                            id="select-jurisdictionLevel"
                            value={jurisdictionLevel}
                            onChange={(e) => setJurisdictionLevel(e.target.value)}
                            className="form-select-input"
                          >
                            {JURISDICTION_LEVELS.map((lvl) => (
                              <option key={lvl} value={lvl}>
                                {lvl}
                              </option>
                            ))}
                          </select>
                          <ChevronDown size={14} className="select-chevron-icon" aria-hidden="true" />
                        </div>
                      </div>
                    </div>

                    <div className="form-field-wrap">
                      <label htmlFor="input-corridorScope" className="form-label">
                        Corridor or Sector Scope <span className="req-star">*</span>
                      </label>
                      <div className="form-input-container">
                        <MapPin size={14} className="input-field-icon" aria-hidden="true" />
                        <input
                          id="input-corridorScope"
                          type="text"
                          value={corridorScope}
                          onChange={(e) => setCorridorScope(e.target.value)}
                          placeholder="Central Arterial Sector - Signal Grid A"
                          className="form-text-input"
                          required
                        />
                      </div>
                    </div>

                    <div className="form-grid-2col">
                      <div className="form-field-wrap">
                        <label htmlFor="select-domain" className="form-label">
                          Primary Focus <span className="req-star">*</span>
                        </label>
                        <div className="form-select-container">
                          <select
                            id="select-domain"
                            value={domain}
                            onChange={(e) => setDomain(e.target.value)}
                            className="form-select-input"
                          >
                            {OPERATIONAL_DOMAINS.map((dom) => (
                              <option key={dom} value={dom}>
                                {dom}
                              </option>
                            ))}
                          </select>
                          <ChevronDown size={14} className="select-chevron-icon" aria-hidden="true" />
                        </div>
                      </div>

                      <div className="form-field-wrap">
                        <label htmlFor="select-scale" className="form-label">
                          Infrastructure Scale <span className="req-star">*</span>
                        </label>
                        <div className="form-select-container">
                          <select
                            id="select-scale"
                            value={infrastructureScale}
                            onChange={(e) => setInfrastructureScale(e.target.value)}
                            className="form-select-input"
                          >
                            {INFRASTRUCTURE_SCALES.map((scale) => (
                              <option key={scale} value={scale}>
                                {scale}
                              </option>
                            ))}
                          </select>
                          <ChevronDown size={14} className="select-chevron-icon" aria-hidden="true" />
                        </div>
                      </div>
                    </div>

                    <div className="form-field-wrap">
                      <label htmlFor="textarea-message" className="form-label">
                        Notes <span className="optional-tag">(Optional)</span>
                      </label>
                      <textarea
                        id="textarea-message"
                        rows={2}
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder="Sensor interfaces, simulation goals, or coordination context..."
                        className="form-textarea-input"
                      />
                    </div>
                  </div>

                  <div className="provisioning-submit-bar">
                    <div className="submit-advisory-note">
                      <span>Already approved?</span>
                      <button type="button" onClick={handleOpenAuth} className="auth-link-btn">
                        Sign in
                      </button>
                    </div>

                    <div className="submit-btn-group">
                      <button
                        type="button"
                        onClick={onNavigateHome}
                        disabled={submitState === 'transmitting'}
                        className="provisioning-cancel-btn"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submitState === 'transmitting' || emailFeedback.status === 'restricted'}
                        className="provisioning-submit-btn"
                      >
                        <FileCheck2 size={14} aria-hidden="true" />
                        <span>{submitState === 'transmitting' ? 'Submitting...' : 'Submit Request'}</span>
                      </button>
                    </div>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
};
