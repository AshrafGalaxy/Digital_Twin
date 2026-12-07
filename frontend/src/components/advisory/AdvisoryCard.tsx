import React, { useState } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  Lightbulb,
  MapPin,
  FlaskConical,
  History,
  FileCheck,
  Hash,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import {
  AdvisoryRecommendation,
  AuthUser,
  DispatchWorkOrder,
  RecommendationSeverity,
  RecommendationStatus
} from '../../types/twin';
import { FeatureAttributionMiniChart } from './FeatureAttributionMiniChart';
import { AuthorizeAdvisoryModal } from './AuthorizeAdvisoryModal';
import {
  formatAuditNotes,
  formatScenarioUrnText,
  parseSuggestedAction
} from '../../utils/advisoryFormatting';

interface AdvisoryCardProps {
  advisory: AdvisoryRecommendation;
  currentUser?: AuthUser | null;
  initialReviewerName?: string;
  inModal?: boolean;
  onNavigateToEntity?: (entityId: string) => void;
  onNavigateToScenarios?: () => void;
  onAdvisoryUpdated?: () => void;
  onRequestAuthorize?: (advisory: AdvisoryRecommendation) => void;
}

export const AdvisoryCard: React.FC<AdvisoryCardProps> = ({
  advisory,
  currentUser,
  initialReviewerName,
  inModal = false,
  onNavigateToEntity,
  onNavigateToScenarios,
  onAdvisoryUpdated,
  onRequestAuthorize
}) => {
  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [showAuditDrawer, setShowAuditDrawer] = useState<boolean>(Boolean(inModal));

  const getSeverityBadgeClass = (severity: RecommendationSeverity) => {
    switch (severity) {
      case 'CRITICAL':
        return 'badge-critical';
      case 'WARNING':
        return 'badge-warning';
      case 'INFO':
      default:
        return 'badge-info';
    }
  };

  const getStatusBadgeClass = (status: RecommendationStatus) => {
    switch (status) {
      case 'ACTIVE':
        return 'status-active';
      case 'UNDER_REVIEW':
        return 'status-review';
      case 'ACKNOWLEDGED':
        return 'status-acknowledged';
      case 'DISMISSED':
        return 'status-dismissed';
      default:
        return '';
    }
  };

  const handleAuthorized = (_order: DispatchWorkOrder) => {
    if (onAdvisoryUpdated) {
      onAdvisoryUpdated();
    }
  };

  const parsedAction = parseSuggestedAction(advisory.suggestedAction);
  const formattedTitle = formatScenarioUrnText(advisory.title);
  const formattedDescription = formatScenarioUrnText(advisory.description);
  const shortTargetEntity = formatScenarioUrnText(advisory.targetEntityId) || 'N/A';

  return (
    <div
      className={inModal ? 'advisory-dossier-stack' : 'advisory-card analytics-card'}
      style={inModal ? undefined : { gap: '10px' }}
    >
      {/* Header Bar */}
      <div className="advisory-card-header" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px',
        paddingBottom: '8px',
        borderBottom: '1px solid var(--border-color)'
      }}>
        <div className="advisory-badges-left" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span className={`domain-pill domain-${(advisory.domain || 'traffic').toLowerCase()}`}>
            {advisory.domain}
          </span>
          <span className={`severity-pill ${getSeverityBadgeClass(advisory.severity)}`}>
            {advisory.severity}
          </span>
          <span className={`advisory-status-pill ${getStatusBadgeClass(advisory.status)}`}>
            {(advisory.status || 'ACTIVE').replace('_', ' ')}
          </span>
          {!inModal && (
            <span className="rec-id-tag font-mono" style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
              {advisory.recommendationId}
            </span>
          )}
        </div>

        <span className="rec-timestamp" style={{ fontSize: '11px', color: 'var(--color-text-muted)', fontFamily: 'var(--font-mono)' }}>
          Generated: {new Date(advisory.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>

      {/* Advisory Title & Context */}
      <div>
        {!inModal && (
          <h3 className="advisory-card-title" style={{ fontSize: '14.5px', fontWeight: 700, margin: '0 0 4px 0', color: 'var(--color-text)' }}>
            {formattedTitle}
          </h3>
        )}
        <p className="advisory-card-desc" style={{ fontSize: '12.5px', color: 'var(--color-text-secondary)', lineHeight: 1.5, margin: 0 }}>
          {formattedDescription}
        </p>
      </div>

      {/* Proposed Parameter Change Delta Box (if present) */}
      {advisory.proposedChange && (
        <div style={{
          background: 'var(--color-surface-subtle)',
          border: '1px solid var(--border-color)',
          borderRadius: 'var(--radius-sm)',
          padding: '10px 12px'
        }}>
          <span style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)' }}>
            Proposed Controller Adjustment
          </span>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
            gap: '10px',
            marginTop: '6px',
            fontSize: '12px'
          }}>
            <div>
              <span style={{ display: 'block', fontSize: '10px', color: 'var(--color-text-muted)' }}>Parameter</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--color-text)' }}>
                {advisory.proposedChange.parameter}
                {advisory.proposedChange.phaseId != null && ` (Phase ${advisory.proposedChange.phaseId})`}
              </span>
            </div>
            <div>
              <span style={{ display: 'block', fontSize: '10px', color: 'var(--color-text-muted)' }}>Baseline</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-secondary)' }}>
                {advisory.proposedChange.currentValue.toFixed(1)} {advisory.proposedChange.unit}
              </span>
            </div>
            <div>
              <span style={{ display: 'block', fontSize: '10px', color: 'var(--color-text-muted)' }}>Recommended</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--color-success)' }}>
                {advisory.proposedChange.recommendedValue.toFixed(1)} {advisory.proposedChange.unit}
              </span>
            </div>
            <div>
              <span style={{ display: 'block', fontSize: '10px', color: 'var(--color-text-muted)' }}>Delta</span>
              <span style={{
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: advisory.proposedChange.recommendedValue >= advisory.proposedChange.currentValue ? 'var(--color-primary)' : 'var(--color-danger)'
              }}>
                {advisory.proposedChange.recommendedValue >= advisory.proposedChange.currentValue ? '+' : ''}
                {(advisory.proposedChange.recommendedValue - advisory.proposedChange.currentValue).toFixed(1)} {advisory.proposedChange.unit}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Conformal Predictive Impact Row (if present) */}
      {advisory.predictedImpact && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '8px'
        }}>
          {/* Delay Saved */}
          <div style={{
            background: 'var(--color-primary-subtle)',
            border: '1px solid rgba(59, 130, 246, 0.28)',
            borderRadius: 'var(--radius-sm)',
            padding: '8px 10px'
          }}>
            <span style={{ display: 'block', fontSize: '10px', fontWeight: 600, color: 'var(--color-primary)', textTransform: 'uppercase' }}>
              Projected Delay Impact
            </span>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', marginTop: '3px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '15px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--color-text)' }}>
                {advisory.predictedImpact.delayDeltaPct.toFixed(1)}%
              </span>
              {advisory.predictedImpact.delayDeltaCI && advisory.predictedImpact.delayDeltaCI.length === 2 && (
                <span style={{
                  fontSize: '10px',
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--color-text-muted)',
                  background: 'var(--color-surface)',
                  border: '1px solid var(--border-color)',
                  padding: '1px 5px',
                  borderRadius: '4px'
                }}>
                  [{advisory.predictedImpact.delayDeltaCI[0].toFixed(1)}%, {advisory.predictedImpact.delayDeltaCI[1].toFixed(1)}%]
                </span>
              )}
            </div>
          </div>

          {advisory.predictedImpact.queueDeltaMeters != null && (
          <div style={{
            background: 'var(--color-success-subtle)',
            border: '1px solid rgba(34, 197, 94, 0.28)',
            borderRadius: 'var(--radius-sm)',
            padding: '8px 10px'
          }}>
            <span style={{ display: 'block', fontSize: '10px', fontWeight: 600, color: 'var(--color-success)', textTransform: 'uppercase' }}>
              Queue Reduction
            </span>
            <div style={{ fontSize: '15px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--color-text)', marginTop: '3px' }}>
              {advisory.predictedImpact.queueDeltaMeters.toFixed(1)} m
            </div>
          </div>
          )}

          {advisory.predictedImpact.fuelSavedLitersPerHr != null && (
          <div style={{
            background: 'var(--color-warning-subtle)',
            border: '1px solid rgba(234, 179, 8, 0.28)',
            borderRadius: 'var(--radius-sm)',
            padding: '8px 10px'
          }}>
            <span style={{ display: 'block', fontSize: '10px', fontWeight: 600, color: 'var(--color-warning)', textTransform: 'uppercase' }}>
              Fuel Burn Savings
            </span>
            <div style={{ fontSize: '15px', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--color-text)', marginTop: '3px' }}>
              {advisory.predictedImpact.fuelSavedLitersPerHr.toFixed(1)} L/hr
            </div>
          </div>
          )}
        </div>
      )}

      {/* Safety Constraint Checklist (if present) */}
      {advisory.safetyChecklist && (
        <div style={{
          background: 'var(--color-surface-subtle)',
          border: '1px solid var(--color-border-strong)',
          borderRadius: 'var(--radius-md, 8px)',
          padding: '10px 14px',
          marginBottom: '14px'
        }}>
          <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Statutory Safety Constraint Checklist
          </span>
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            marginTop: '8px',
            fontSize: '11px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <CheckCircle2 size={13} color={advisory.safetyChecklist.pedestrianPhaseSafe ? 'var(--color-success)' : 'var(--color-danger)'} />
              <span style={{ color: 'var(--color-text-secondary)' }}>
                Pedestrian Walk Phase Preserved (&ge; 14s)
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <CheckCircle2 size={13} color={advisory.safetyChecklist.maxWaitThresholdSafe ? 'var(--color-success)' : 'var(--color-danger)'} />
              <span style={{ color: 'var(--color-text-secondary)' }}>
                Max Cross-Street Wait Bounded (&lt; 90s)
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <CheckCircle2 size={13} color={advisory.safetyChecklist.emergencyPreemptionClear ? 'var(--color-success)' : 'var(--color-danger)'} />
              <span style={{ color: 'var(--color-text-secondary)' }}>
                Emergency Preemption Clear
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <CheckCircle2 size={13} color={advisory.safetyChecklist.minGreenSatisfied ? 'var(--color-success)' : 'var(--color-danger)'} />
              <span style={{ color: 'var(--color-text-secondary)' }}>
                Minimum Green Satisfied
              </span>
            </div>
          </div>
        </div>
      )}

      {/* XAI Attribution Mini-Chart (if topFeatures present) */}
      {advisory.topFeatures && advisory.topFeatures.length > 0 && (
        <FeatureAttributionMiniChart features={advisory.topFeatures} />
      )}

      {/* Operational Dispatch Order Banner (if already authorized) */}
      {advisory.dispatchOrderId && (
        <div style={{
          background: 'var(--color-success-subtle)',
          border: '1px solid rgba(34, 197, 94, 0.35)',
          borderRadius: 'var(--radius-sm)',
          padding: '10px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <FileCheck size={15} color="var(--color-success)" />
            <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-success)' }}>
              Municipal Dispatch Order Issued:
            </span>
            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '12px', color: 'var(--color-text)' }}>
              {advisory.dispatchOrderId}
            </span>
          </div>
          {advisory.tamperEvidentHash && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10.5px', color: 'var(--color-primary)', fontFamily: 'var(--font-mono)' }}>
              <Hash size={11} />
              <span>SHA-256: {advisory.tamperEvidentHash.substring(0, 12)}...</span>
            </div>
          )}
        </div>
      )}

      {/* Traceable Rule Evidence Box */}
      <div className="advisory-evidence-box">
        <div className="evidence-header">
          <span className="evidence-title">Traceable Telemetry Evidence</span>
          <span className={`provenance-badge compact badge-${(advisory.evidence?.sourceMode || 'LIVE').toLowerCase()}`}>
            {advisory.evidence?.sourceMode || 'LIVE'}
          </span>
        </div>
        <div className="advisory-evidence-grid">
          <div className="evidence-cell">
            <span className="ev-label">Target Entity</span>
            <span className="ev-val font-mono" title={advisory.targetEntityId || undefined}>
              {shortTargetEntity}
            </span>
          </div>
          <div className="evidence-cell">
            <span className="ev-label">Trigger Rule</span>
            <span className="ev-val font-mono">{advisory.triggerRule || 'N/A'}</span>
          </div>
          <div className="evidence-cell">
            <span className="ev-label">Trigger Value</span>
            <span className="ev-val font-mono">
              {advisory.evidence?.observedOrPredictedValue != null
                ? Number(advisory.evidence.observedOrPredictedValue).toFixed(1)
                : '--'}{' '}
              {advisory.evidence?.unit || ''}
              {advisory.evidence?.threshold != null && (
                <span className="ev-thresh">
                  {' '}(Thresh: {Number(advisory.evidence.threshold).toFixed(1)})
                </span>
              )}
            </span>
          </div>
          <div className="evidence-cell">
            <span className="ev-label">Confidence</span>
            <span className="ev-val font-mono">
              {advisory.evidence?.confidenceScore != null
                ? `${(Number(advisory.evidence.confidenceScore) * 100).toFixed(0)}%`
                : 'N/A'}
            </span>
          </div>
        </div>
      </div>

      {/* Suggested Action Callout */}
      <div className="suggested-action-callout">
        <div className="action-icon"><Lightbulb size={15} color="var(--color-primary)" /></div>
        <div className="action-content">
          <span className="action-heading">Suggested Advisory Intervention</span>
          <p className="action-text">{parsedAction.summaryText}</p>
          {parsedAction.params.length > 0 && (
            <div className="action-param-chips">
              {parsedAction.params.map((param) => (
                <span key={param.label} className="action-param-chip">
                  <span className="action-param-chip-label">{param.label}:</span>{' '}
                  <span className="action-param-chip-val">{param.value}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Actions Toolbar */}
      {!inModal && (
      <div className="advisory-actions-bar" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px',
        paddingTop: '10px',
        borderTop: '1px solid var(--border-color)'
      }}>
        <div className="action-btns-left" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {onNavigateToEntity && (
            <button
              type="button"
              className="analytics-action-btn analytics-action-btn-neutral"
              onClick={() => onNavigateToEntity(advisory.targetEntityId)}
            >
              <MapPin size={12} />
              <span>Inspect on Map</span>
            </button>
          )}
          {advisory.domain === 'TRAFFIC' && onNavigateToScenarios && (
            <button
              type="button"
              className="analytics-action-btn analytics-action-btn-neutral"
              onClick={onNavigateToScenarios}
            >
              <FlaskConical size={12} />
              <span>Test in Scenario Studio</span>
            </button>
          )}
        </div>

        <div className="action-btns-right" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            className="analytics-action-btn analytics-action-btn-neutral"
            onClick={() => setShowAuditDrawer(!showAuditDrawer)}
          >
            <History size={12} />
            <span>Audit Log ({(advisory.auditTrail || []).length})</span>
            {showAuditDrawer ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          <button
            type="button"
            className="analytics-action-btn analytics-action-btn-primary"
            onClick={() => {
              if (onRequestAuthorize) {
                onRequestAuthorize(advisory);
              } else {
                setShowAuthModal(true);
              }
            }}
          >
            <ShieldCheck size={13} />
            <span>{advisory.status === 'ACKNOWLEDGED' ? 'Re-Issue Work Order' : 'Authorize / Dispatch Order'}</span>
          </button>
        </div>
      </div>
      )}

      {/* Audit Trail Drawer */}
      {showAuditDrawer && (
        <div className="audit-trail-panel">
          <h4 className="audit-title">
            Chronological Audit History &amp; Municipal Decisions
          </h4>
          <div className="audit-timeline">
            {(advisory.auditTrail || []).map((entry, idx) => (
              <div key={idx} className="audit-entry">
                <div className="audit-meta">
                  <span className="audit-time font-mono">
                    {new Date(entry.timestamp).toLocaleString()}
                  </span>
                  <span className="audit-reviewer">{entry.reviewer}</span>
                </div>
                <div className="audit-transition">
                  <span className="feeder-status-chip compact chip-neutral">
                    {entry.previousStatus}
                  </span>
                  <span className="audit-arrow">-&gt;</span>
                  <span className="feeder-status-chip compact chip-accent">
                    {entry.newStatus}
                  </span>
                </div>
                {entry.notes && (
                  <p className="audit-notes">
                    {formatAuditNotes(entry.notes)}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Authorization Modal */}
      {showAuthModal && (
        <AuthorizeAdvisoryModal
          advisory={advisory}
          currentUser={currentUser}
          initialReviewerName={initialReviewerName}
          onClose={() => setShowAuthModal(false)}
          onAuthorized={handleAuthorized}
          onReviewed={() => onAdvisoryUpdated?.()}
        />
      )}
    </div>
  );
};
