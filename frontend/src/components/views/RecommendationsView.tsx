import React, { useState, useEffect } from 'react';
import {
  CheckCircle2,
  RotateCcw,
  History,
  X,
  AlertTriangle,
  RefreshCw,
  Filter,
  Hash,
  ChevronDown,
  ShieldCheck,
  Eye
} from 'lucide-react';
import { SkeletonTableRows } from '../common/Skeleton';
import {
  AdvisoryAuditLogRecord,
  AdvisoryRecommendation,
  AdvisorySummary,
  AuthUser,
  StudyAreaTopology
} from '../../types/twin';
import {
  fetchRecommendations,
  fetchAdvisorySummary,
  fetchAdvisoryAuditLogs,
  triggerRuleEvaluation
} from '../../services/api';
import { AdvisoryDossierModal } from '../advisory/AdvisoryDossierModal';
import { AuthorizeAdvisoryModal } from '../advisory/AuthorizeAdvisoryModal';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { useNotify } from '../common/NotificationContext';
import { formatAuditNotes, formatScenarioUrnText, parseSuggestedAction } from '../../utils/advisoryFormatting';

interface RecommendationsViewProps {
  activeStudyArea?: StudyAreaTopology | null;
  currentUser?: AuthUser | null;
  onNavigateToEntity?: (entityId: string) => void;
  onNavigateToScenarios?: () => void;
  userRole?: string;
}

export const RecommendationsView: React.FC<RecommendationsViewProps> = ({
  activeStudyArea,
  currentUser,
  onNavigateToEntity,
  onNavigateToScenarios,
  userRole
}) => {
  const notify = useNotify();
  const activeStudyAreaId = activeStudyArea?.studyAreaId;
  const [activeTabMode, setActiveTabMode] = useState<'DOSSIERS' | 'AUDIT_LOG'>('DOSSIERS');
  const [recommendations, setRecommendations] = useState<AdvisoryRecommendation[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdvisoryAuditLogRecord[]>([]);
  const [summary, setSummary] = useState<AdvisorySummary | null>(null);
  const [domainFilter, setDomainFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingAudit, setLoadingAudit] = useState<boolean>(false);
  const [evaluating, setEvaluating] = useState<boolean>(false);
  const [reviewerName, setReviewerName] = useState<string>(() => {
    return userRole || localStorage.getItem('municipal_role') || 'Municipal Analyst';
  });

  useEffect(() => {
    if (userRole) {
      setReviewerName(userRole);
    }
  }, [userRole]);

  const [fetchError, setFetchError] = useState<string | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [inspectedRecId, setInspectedRecId] = useState<string | null>(null);
  const [authorizingAdvisory, setAuthorizingAdvisory] = useState<AdvisoryRecommendation | null>(null);

  const inspectedAdvisory =
    inspectedRecId ? recommendations.find((r) => r.recommendationId === inspectedRecId) || null : null;

  const loadData = async () => {
    try {
      setLoading(true);
      setFetchError(null);
      const [recs, sum] = await Promise.all([
        fetchRecommendations(
          domainFilter === 'ALL' ? undefined : domainFilter,
          statusFilter === 'ALL' ? undefined : statusFilter,
          activeStudyAreaId
        ),
        fetchAdvisorySummary(activeStudyAreaId)
      ]);
      setRecommendations(recs);
      setSummary(sum);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('advisory-summary-refresh', { detail: { summary: sum, studyAreaId: activeStudyAreaId || null } }));
      }
    } catch (err) {
      console.error('Failed to load advisory recommendations', err);
      setFetchError('Failed to load advisory recommendations and governance summary. Please verify service connectivity.');
    } finally {
      setLoading(false);
    }
  };

  const loadAuditLogs = async () => {
    try {
      setLoadingAudit(true);
      const logs = await fetchAdvisoryAuditLogs(50, activeStudyAreaId);
      setAuditLogs(logs);
    } catch (err) {
      console.error('Failed to load advisory audit logs', err);
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    loadData();
    loadAuditLogs();
  }, [domainFilter, statusFilter, activeTabMode, activeStudyAreaId]);

  const handleTriggerEvaluate = async () => {
    try {
      setEvaluating(true);
      setEvalError(null);
      notify.loading('Evaluating Governance Rules', 'Scanning corridor telemetry & forecasts for new advisories...', {
        id: 'rule-eval',
      });
      await triggerRuleEvaluation(activeStudyAreaId);
      await loadData();
      notify.success('Rule Evaluation Complete', 'Advisory decision queue refreshed.', { id: 'rule-eval' });
    } catch (err) {
      console.error('Failed to evaluate rules', err);
      const msg = 'Rule re-evaluation failed. Please verify that the twin inference service is operational.';
      setEvalError(msg);
      notify.error('Rule Evaluation Failed', msg, { id: 'rule-eval' });
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="view-container recommendations-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Advisory Decision Support & Governance Center</h1>
          <p className="view-subtitle">
            Evidence-backed municipal advisory queue, human authorization audit log, and multi-domain operational recommendations.
          </p>
        </div>
        <div className="view-header-badges">
          <span className="provenance-badge badge-predicted">EVIDENCE-BACKED RULES</span>
          <span className="provenance-badge badge-live">HUMAN AUTHORIZATION REQUIRED</span>
          <CaveatNoticePill
            label="Governance Policy"
            title="Mandatory Governance Policy"
            message="All recommendations generated by the twin rule engine are strictly advisory decision support. Automated actuation is strictly prohibited. Every operational intervention requires verified human authorization by traffic or facility engineering personnel."
          />
        </div>
      </div>

      {/* Network / Fetch Error Notice */}
      {fetchError && (
        <div
          className="integrity-caveat-banner"
          style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)', marginBottom: '16px' }}
        >
          <AlertTriangle size={18} color="#EF4444" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{fetchError}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={loadData}
                style={{ height: '28px', padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                <span>Retry</span>
              </button>
              <button
                type="button"
                className="btn-link"
                onClick={() => setFetchError(null)}
                style={{ color: 'var(--color-text-secondary)', padding: '4px', cursor: 'pointer' }}
                aria-label="Dismiss error notice"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Evaluation Error Notice */}
      {evalError && (
        <div
          className="integrity-caveat-banner"
          style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)', marginBottom: '16px' }}
        >
          <AlertTriangle size={18} color="#EF4444" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{evalError}</span>
            <button
              type="button"
              className="btn-link"
              onClick={() => setEvalError(null)}
              style={{ color: 'var(--color-text-secondary)', padding: '4px', cursor: 'pointer' }}
              aria-label="Dismiss evaluation error"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* High-Level Metrics Strip */}
      {summary && (
        <div className="quick-metrics-row-four energy-kpi-grid">
          <div className="metric-box">
            <span className="metric-box-label">Active Advisories</span>
            <span className="metric-box-val font-mono" style={{ color: summary.totalActive > 0 ? 'var(--color-primary)' : 'var(--color-success)' }}>
              {summary.totalActive}
            </span>
            <span className="metric-box-sub">Requiring operator review</span>
          </div>

          <div className="metric-box">
            <span className="metric-box-label">High Attention / Critical</span>
            <span className="metric-box-val font-mono" style={{ color: summary.criticalCount > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
              {summary.criticalCount}
            </span>
            <span className="metric-box-sub">Thresholds exceeded</span>
          </div>

          <div className="metric-box">
            <span className="metric-box-label">Traffic Domain Advisories</span>
            <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
              {summary.byDomain['TRAFFIC'] || 0}
            </span>
            <span className="metric-box-sub">Arterial corridor</span>
          </div>

          <div className="metric-box">
            <span className="metric-box-label">Energy Domain Advisories</span>
            <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
              {summary.byDomain['ENERGY'] || 0}
            </span>
            <span className="metric-box-sub">Commercial zone</span>
          </div>
        </div>
      )}

      {/* Unified Workspace Toolbar (Tabs + Contextual Filters & Actions) */}
      <div className="recommendations-toolbar">
        <div className="analytics-mode-switch" role="tablist" aria-label="Advisory Center Workspace Mode">
          <button
            type="button"
            role="tab"
            aria-selected={activeTabMode === 'DOSSIERS'}
            className={`analytics-mode-btn ${activeTabMode === 'DOSSIERS' ? 'active' : ''}`}
            onClick={() => setActiveTabMode('DOSSIERS')}
          >
            Active Advisory Dossiers ({recommendations.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTabMode === 'AUDIT_LOG'}
            className={`analytics-mode-btn ${activeTabMode === 'AUDIT_LOG' ? 'active' : ''}`}
            onClick={() => setActiveTabMode('AUDIT_LOG')}
          >
            Municipal Dispatch Orders & Audit Trail ({auditLogs.length})
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {activeTabMode === 'DOSSIERS' ? (
            <>
              <div className="analytics-select-wrap">
                <select
                  aria-label="Filter advisories by domain"
                  className="analytics-select analytics-select-compact"
                  value={domainFilter}
                  onChange={(e) => setDomainFilter(e.target.value)}
                >
                  <option value="ALL">Domain: All</option>
                  <option value="TRAFFIC">Domain: Traffic</option>
                  <option value="ENERGY">Domain: Energy</option>
                  <option value="ENVIRONMENT">Domain: Environment</option>
                </select>
                <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
              </div>

              <div className="analytics-select-wrap">
                <select
                  aria-label="Filter advisories by status"
                  className="analytics-select analytics-select-compact"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="ALL">Status: All</option>
                  <option value="ACTIVE">Status: Active</option>
                  <option value="UNDER_REVIEW">Status: Under Review</option>
                  <option value="ACKNOWLEDGED">Status: Acknowledged</option>
                  <option value="DISMISSED">Status: Dismissed</option>
                </select>
                <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
              </div>

              <button
                type="button"
                className="analytics-action-btn analytics-action-btn-neutral"
                onClick={handleTriggerEvaluate}
                disabled={evaluating}
              >
                <RotateCcw size={12} className={evaluating ? 'animate-spin' : ''} />
                <span>{evaluating ? 'Evaluating...' : 'Re-Evaluate Rules'}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="analytics-action-btn analytics-action-btn-neutral"
              onClick={loadAuditLogs}
              disabled={loadingAudit}
            >
              <RefreshCw size={12} className={loadingAudit ? 'animate-spin' : ''} />
              <span>Refresh Log</span>
            </button>
          )}
        </div>
      </div>

      {activeTabMode === 'DOSSIERS' ? (
        <div className="advisory-full-list">
          {loading && recommendations.length === 0 ? (
            <div className="analytics-card" style={{ gap: '10px' }} role="status" aria-live="polite" aria-busy="true">
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '8px',
                  background: 'var(--color-surface-subtle)'
                }}
              >
                <div className="analytics-card-title-group">
                  <span className="analytics-heading-icon" aria-hidden="true">
                    <ShieldCheck size={14} />
                  </span>
                  <div>
                    <h3 style={{ fontSize: '13.5px', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                      Active Advisory Decision Queue
                    </h3>
                    <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)' }}>
                      Select any dossier row to inspect evidence, safety checks, parameter deltas, and audit history
                    </span>
                  </div>
                </div>
                <span className="analytics-meta-pill" style={{ height: '24px', fontSize: '11px' }}>
                  Loading dossiers...
                </span>
              </div>

              <div className="table-responsive analytics-table-frame">
                <table className="analytics-table advisory-queue-table">
                  <thead>
                    <tr>
                      <th>Advisory &amp; Governance Status</th>
                      <th>Target Asset</th>
                      <th>Delta / Evidence</th>
                      <th>Audit</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    <SkeletonTableRows rows={3} columns={5} columnWidths={['82%', '56%', '62%', '44%', '64%']} />
                  </tbody>
                </table>
              </div>
            </div>
          ) : recommendations.length === 0 ? (
            domainFilter !== 'ALL' || statusFilter !== 'ALL' ? (
              <div className="analytics-card" style={{ padding: '32px', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
                <Filter size={28} color="var(--color-text-secondary)" />
                <p style={{ margin: 0, fontWeight: 600, fontSize: '14px' }}>No Advisories Matching Selected Filters</p>
                <p style={{ fontSize: '12px', color: 'var(--color-text-secondary)', maxWidth: '420px', margin: 0 }}>
                  No records match domain '{domainFilter}' with status '{statusFilter.replace('_', ' ')}'. Reset filters to view all recommendations.
                </p>
                <button
                  type="button"
                  className="analytics-action-btn analytics-action-btn-neutral"
                  style={{ marginTop: '4px' }}
                  onClick={() => {
                    setDomainFilter('ALL');
                    setStatusFilter('ALL');
                  }}
                >
                  Reset All Filters
                </button>
              </div>
            ) : (
              <div className="analytics-card" style={{ padding: '32px', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
                <CheckCircle2 size={28} color="var(--color-success)" />
                <p style={{ margin: 0, fontWeight: 600, fontSize: '14px' }}>All Clear: No Active Advisories</p>
                <p style={{ fontSize: '12px', color: 'var(--color-text-secondary)', margin: 0 }}>
                  All telemetry metrics are currently operating within nominal baseline safety envelopes.
                </p>
              </div>
            )
          ) : (
            <div className="analytics-card" style={{ gap: '10px' }}>
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '8px',
                  background: 'var(--color-surface-subtle)'
                }}
              >
                <div className="analytics-card-title-group">
                  <span className="analytics-heading-icon" aria-hidden="true">
                    <ShieldCheck size={14} />
                  </span>
                  <div>
                    <h3 style={{ fontSize: '13.5px', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                      Active Advisory Decision Queue
                    </h3>
                    <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)' }}>
                      Select any dossier row to inspect evidence, safety checks, parameter deltas, and audit history
                    </span>
                  </div>
                </div>
                <span className="analytics-meta-pill" style={{ height: '24px', fontSize: '11px' }}>
                  {recommendations.length} Dossiers
                </span>
              </div>

              <div className="table-responsive analytics-table-frame">
                <table className="analytics-table advisory-queue-table">
                  <thead>
                    <tr>
                      <th>Advisory &amp; Governance Status</th>
                      <th>Target Asset</th>
                      <th>Delta / Evidence</th>
                      <th>Audit</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recommendations.map((rec) => {
                      const shortAsset = formatScenarioUrnText(rec.targetEntityId) || 'N/A';
                      const parsedAct = parseSuggestedAction(rec.suggestedAction);
                      const sevClass =
                        rec.severity === 'CRITICAL'
                          ? 'badge-critical'
                          : rec.severity === 'WARNING'
                          ? 'badge-warning'
                          : 'badge-info';
                      const statusClass =
                        rec.status === 'ACTIVE'
                          ? 'status-active'
                          : rec.status === 'UNDER_REVIEW'
                          ? 'status-review'
                          : rec.status === 'ACKNOWLEDGED'
                          ? 'status-acknowledged'
                          : 'status-dismissed';

                      return (
                        <tr
                          key={rec.recommendationId}
                          className="advisory-queue-row"
                          tabIndex={0}
                          onClick={() => setInspectedRecId(rec.recommendationId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setInspectedRecId(rec.recommendationId);
                            }
                          }}
                        >
                          <td className="advisory-queue-main-cell">
                            <div className="advisory-queue-badges">
                              <span className={`domain-pill domain-${(rec.domain || 'traffic').toLowerCase()}`}>
                                {rec.domain}
                              </span>
                              <span className={`severity-pill ${sevClass}`}>
                                {rec.severity}
                              </span>
                              <span className={`advisory-status-pill ${statusClass}`}>
                                {(rec.status || 'ACTIVE').replace('_', ' ')}
                              </span>
                              <span className="font-mono" style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
                                {rec.recommendationId}
                              </span>
                            </div>
                            <div className="advisory-queue-title">
                              {formatScenarioUrnText(rec.title)}
                            </div>
                            <div className="advisory-queue-sub">
                              {parsedAct.summaryText}
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                              <span className="mono-cell" style={{ fontWeight: 600 }}>
                                {shortAsset}
                              </span>
                              <span className={`provenance-badge compact badge-${(rec.evidence?.sourceMode || 'LIVE').toLowerCase()}`}>
                                {rec.evidence?.sourceMode || 'LIVE'}
                              </span>
                            </div>
                          </td>
                          <td>
                            {rec.proposedChange ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span className="mono-cell" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                                  {rec.proposedChange.currentValue.toFixed(1)} -&gt; {rec.proposedChange.recommendedValue.toFixed(1)} {rec.proposedChange.unit}
                                </span>
                                <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
                                  {rec.proposedChange.parameter}
                                </span>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span className="mono-cell" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                                  {rec.evidence?.observedOrPredictedValue != null
                                    ? `${Number(rec.evidence.observedOrPredictedValue).toFixed(1)} ${rec.evidence?.unit || ''}`
                                    : '--'}
                                </span>
                                {rec.predictedImpact?.delayDeltaPct != null ? (
                                  <span style={{ fontSize: '11px', color: 'var(--color-primary)', fontFamily: 'var(--font-mono)' }}>
                                    {rec.predictedImpact.delayDeltaPct.toFixed(1)}% delay delta
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
                                    {rec.triggerRule || 'Rule trigger'}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="mono-cell" style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <span>{(rec.auditTrail || []).length} entries</span>
                              <span style={{ fontSize: '10.5px', color: 'var(--color-text-muted)' }}>
                                {new Date(rec.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                          </td>
                          <td
                            style={{ textAlign: 'right', whiteSpace: 'nowrap' }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                              <button
                                type="button"
                                className="analytics-action-btn analytics-action-btn-neutral"
                                onClick={() => setInspectedRecId(rec.recommendationId)}
                              >
                                <Eye size={12} />
                                <span>Inspect</span>
                              </button>
                              <button
                                type="button"
                                className="analytics-action-btn analytics-action-btn-primary"
                                onClick={() => setAuthorizingAdvisory(rec)}
                              >
                                <ShieldCheck size={12} />
                                <span>{rec.status === 'ACKNOWLEDGED' ? 'Re-Issue' : 'Authorize'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Municipal Dispatch Orders & Audit Trail View */
        <div className="analytics-card" style={{ gap: '10px' }}>
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--color-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              background: 'var(--color-surface-subtle)'
            }}
          >
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <ShieldCheck size={14} />
              </span>
              <div>
                <h3 style={{ fontSize: '13.5px', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                  Immutable Municipal Dispatch Audit Log
                </h3>
                <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)' }}>
                  Cryptographically verified records with SHA-256 tamper-evident integrity hashes
                </span>
              </div>
            </div>
            <span className="analytics-meta-pill" style={{ height: '24px', fontSize: '11px' }}>
              {auditLogs.length} Verified Entries
            </span>
          </div>

          {loadingAudit && auditLogs.length === 0 ? (
            <div
              role="status"
              aria-live="polite"
              aria-busy="true"
              className="table-responsive analytics-table-frame"
            >
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Dispatch Order ID</th>
                    <th>Target Asset</th>
                    <th>Authorized By</th>
                    <th>Decision</th>
                    <th>Cryptographic Hash</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  <SkeletonTableRows rows={4} columns={7} columnWidths={['72%', '68%', '64%', '58%', '46%', '74%', '82%']} />
                </tbody>
              </table>
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="empty-results-box" style={{ padding: '32px' }}>
              <History size={28} color="var(--color-text-secondary)" />
              <p style={{ marginTop: '8px', fontWeight: 600, fontSize: '13.5px' }}>No Municipal Dispatch Orders Generated Yet</p>
              <p style={{ fontSize: '12px', color: 'var(--color-text-secondary)', maxWidth: '420px', margin: '4px auto 0' }}>
                Authorizing an active advisory in the queue generates an immutable dispatch work order and records it in this audit table.
              </p>
            </div>
          ) : (
            <div className="table-responsive analytics-table-frame">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Dispatch Order ID</th>
                    <th>Target Asset</th>
                    <th>Authorized By</th>
                    <th>Decision</th>
                    <th>Cryptographic Hash</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.auditId}>
                      <td className="mono-cell" style={{ color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="mono-cell" style={{ fontWeight: 700, color: 'var(--color-success)', whiteSpace: 'nowrap' }}>
                        {log.dispatchOrderId || 'N/A'}
                      </td>
                      <td className="mono-cell" style={{ whiteSpace: 'nowrap' }}>
                        {formatScenarioUrnText(log.targetEntityId)}
                      </td>
                      <td>
                        <span style={{ color: 'var(--color-text)', fontWeight: 500 }}>{log.authorizedBy}</span>
                        {log.badgeId && (
                          <span style={{ display: 'block', fontSize: '10.5px', color: 'var(--color-text-muted)', fontFamily: 'var(--font-mono)' }}>
                            Badge: {log.badgeId} | {log.shiftId}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="feeder-status-chip compact chip-success">
                          {log.newStatus}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--color-primary)' }}>
                          <Hash size={11} />
                          <span>{log.tamperEvidentHash.substring(0, 12)}...</span>
                        </div>
                      </td>
                      <td
                        style={{
                          color: 'var(--color-text-secondary)',
                          maxWidth: '320px',
                          whiteSpace: 'normal',
                          lineHeight: 1.4
                        }}
                      >
                        {log.justificationNotes
                          ? formatAuditNotes(log.justificationNotes)
                          : (
                            <span style={{ color: 'var(--color-text-muted)' }}>
                              Dual-control dispatch authorization recorded
                            </span>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {inspectedAdvisory && (
        <AdvisoryDossierModal
          advisory={inspectedAdvisory}
          currentUser={currentUser}
          initialReviewerName={reviewerName}
          onClose={() => setInspectedRecId(null)}
          onNavigateToEntity={onNavigateToEntity}
          onNavigateToScenarios={onNavigateToScenarios}
          onAdvisoryUpdated={() => {
            loadData();
            loadAuditLogs();
          }}
          onRequestAuthorize={(adv) => {
            setInspectedRecId(null);
            setAuthorizingAdvisory(adv);
          }}
        />
      )}

      {authorizingAdvisory && (
        <AuthorizeAdvisoryModal
          advisory={authorizingAdvisory}
          currentUser={currentUser}
          initialReviewerName={reviewerName}
          onClose={() => setAuthorizingAdvisory(null)}
          onAuthorized={() => {
            loadData();
            loadAuditLogs();
            notify.success('Dispatch Order Authorized', 'Recorded SHA-256 governance authorization in audit ledger.');
          }}
          onReviewed={() => {
            loadData();
            loadAuditLogs();
            notify.info('Advisory Status Updated', 'Governance review state saved to audit log.');
          }}
        />
      )}
    </div>
  );
};
