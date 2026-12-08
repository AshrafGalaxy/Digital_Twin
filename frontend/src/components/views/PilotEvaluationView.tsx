import React, { useState, useEffect, useCallback } from 'react';
import {
  FileText,
  Download,
  TrendingUp,
  TrendingDown,
  ShieldCheck,
  RefreshCw,
  Layers,
  HelpCircle,
  Database,
  BarChart3,
  AlertTriangle,
  Eye,
  Code,
  Copy,
  Check,
  MapPin,
  CheckCircle2,
  ShieldAlert,
  X
} from 'lucide-react';
import { SkeletonBlock, SkeletonTableRows } from '../common/Skeleton';
import {
  fetchEvaluationBenchmarks,
  fetchExecutiveSummary,
  fetchExecutiveSummaryMarkdown,
  fetchCorridorBundle
} from '../../services/api';
import { StudyAreaTopology } from '../../types/twin';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { ContextualLoadingBanner, LoadingStageStatus } from '../common/ContextualLoadingBanner';
import { useNotify } from '../common/NotificationContext';

export interface PilotEvaluationViewProps {
  activeStudyArea?: StudyAreaTopology | null;
}

export const PilotEvaluationView: React.FC<PilotEvaluationViewProps> = ({ activeStudyArea }) => {
  const notify = useNotify();
  const activeStudyAreaId = activeStudyArea?.studyAreaId;
  const [benchmarks, setBenchmarks] = useState<any | null>(null);
  const [report, setReport] = useState<any | null>(null);
  const [markdownText, setMarkdownText] = useState<string>('');
  const [benchStage, setBenchStage] = useState<LoadingStageStatus>('loading');
  const [summaryStage, setSummaryStage] = useState<LoadingStageStatus>('loading');
  const [markdownStage, setMarkdownStage] = useState<LoadingStageStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'benchmarks' | 'briefing' | 'provenance'>('benchmarks');
  const [briefingMode, setBriefingMode] = useState<'formatted' | 'raw'>('formatted');
  const [copied, setCopied] = useState<boolean>(false);
  const isLoading = benchStage === 'loading' || summaryStage === 'loading' || markdownStage === 'loading';

  const handleCopyMarkdown = async () => {
    if (!markdownText) return;
    try {
      await navigator.clipboard.writeText(markdownText);
      setCopied(true);
      notify.success('Briefing Copied', 'Executive Markdown briefing copied to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy markdown', err);
      notify.error('Clipboard Copy Failed', 'Unable to copy executive briefing to clipboard.');
    }
  };

  const loadData = useCallback(async (fromManualRefresh: boolean = false) => {
    setBenchStage('loading');
    setSummaryStage('loading');
    setMarkdownStage('loading');
    setError(null);
    setExportError(null);

    if (fromManualRefresh) {
      notify.loading(
        'Refreshing Evaluation Benchmarks',
        'Scoring ML holdout splits, persisted telemetry windows, and executive briefing...',
        { id: 'eval-refresh' }
      );
    }

    const errors: string[] = [];

    const benchPromise = fetchEvaluationBenchmarks(activeStudyAreaId)
      .then((benchData) => {
        setBenchmarks(benchData);
        setBenchStage('done');
      })
      .catch((err: any) => {
        setBenchmarks(null);
        setBenchStage('error');
        errors.push(err?.message || 'Failed to load evaluation benchmarks');
      });

    const summaryPromise = fetchExecutiveSummary(activeStudyAreaId)
      .then((reportData) => {
        setReport(reportData);
        setSummaryStage('done');
      })
      .catch((err: any) => {
        setReport(null);
        setSummaryStage('error');
        errors.push(err?.message || 'Failed to load executive summary');
      });

    const markdownPromise = fetchExecutiveSummaryMarkdown(activeStudyAreaId)
      .then((mdData) => {
        setMarkdownText(mdData || '');
        setMarkdownStage('done');
      })
      .catch((err: any) => {
        setMarkdownText('');
        setMarkdownStage('error');
        errors.push(err?.message || 'Failed to load executive markdown');
      });

    await Promise.all([benchPromise, summaryPromise, markdownPromise]);

    if (errors.length > 0) {
      const msg = errors[0];
      setError(msg);
      if (fromManualRefresh) {
        notify.error('Evaluation Refresh Failed', msg, {
          id: 'eval-refresh',
          action: { label: 'Retry', onClick: () => void loadData(true) },
        });
      }
    } else if (fromManualRefresh) {
      notify.success('Evaluation Benchmarks Ready', 'Updated holdout MAE metrics, conformal intervals, and executive briefing.', {
        id: 'eval-refresh',
      });
    }
  }, [activeStudyAreaId, notify]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleDownloadMarkdown = () => {
    if (!markdownText) return;
    try {
      setExportError(null);
      const blob = new Blob([markdownText], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `corridor_executive_briefing_${new Date().toISOString().slice(0, 10)}.md`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      notify.success('Executive Briefing Exported', 'Downloaded Markdown briefing (.md).');
    } catch (err: any) {
      console.error('Failed to download markdown briefing', err);
      const msg = err?.message || 'Failed to download executive briefing markdown file.';
      setExportError(msg);
      notify.error('Export Failed', msg);
    }
  };

  const handleDownloadBundle = async () => {
    try {
      setIsExporting(true);
      setExportError(null);
      notify.loading('Preparing Corridor Export Bundle', 'Packaging evaluation metrics, GeoJSON topology, and audit logs...', {
        id: 'eval-bundle-export',
      });
      const bundle = await fetchCorridorBundle(activeStudyAreaId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `corridor_evaluation_bundle_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      notify.success('Corridor Bundle Downloaded', 'Saved reproducible evaluation archive (.json).', {
        id: 'eval-bundle-export',
      });
    } catch (err: any) {
      console.error('Failed to export corridor bundle', err);
      const msg = err?.message || 'Export failed: Unable to fetch corridor evaluation bundle.';
      setExportError(msg);
      notify.error('Bundle Export Failed', msg, {
        id: 'eval-bundle-export',
        action: { label: 'Retry', onClick: () => void handleDownloadBundle() },
      });
    } finally {
      setIsExporting(false);
    }
  };

  const horizonEntries: Array<[string, any]> = Object.entries(benchmarks?.horizons || {});
  const cov = benchmarks?.conformalCoverage;
  const be = benchmarks?.buildingEnergy;
  const dbEvalTraffic = benchmarks?.databaseTelemetryEvaluation?.traffic15m;
  const dbEvalEnergy = benchmarks?.databaseTelemetryEvaluation?.energy60m;

  const corridor = report?.corridor;
  const corridorAssets: Array<any> = Array.isArray(corridor?.assets) ? corridor.assets : [];
  const physicalAssets = corridor?.physicalAssets;
  const quarantinedCount =
    typeof report?.provenanceAudit?.quarantinedObservationsCount === 'number'
      ? report.provenanceAudit.quarantinedObservationsCount
      : 0;

  const intersectionShortList = corridorAssets
    .filter((a) => a.entityType === 'Intersection')
    .map((a) => a.shortId)
    .slice(0, 4)
    .join(', ');
  const segmentShortList = corridorAssets
    .filter((a) => a.entityType === 'RoadSegment')
    .map((a) => a.shortId)
    .slice(0, 4)
    .join(', ');

  const corridorDisplayName =
    corridor?.name || activeStudyArea?.studyAreaId || 'Active Municipal Corridor';
  const corridorLengthText =
    typeof corridor?.lengthKm === 'number'
      ? `${corridor.lengthKm.toFixed(2)} km`
      : '-- km';
  const corridorBoundaryText =
    corridor?.boundary ||
    (activeStudyArea?.studyAreaId ? `${activeStudyArea.studyAreaId} (${corridorLengthText})` : 'Unavailable');

  const showNum = (value: unknown, digits = 2) =>
    typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'Unavailable';
  const sourceCount = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;

  const renderImprovementBadge = (pct: number | undefined | null) => {
    if (typeof pct !== 'number' || !Number.isFinite(pct)) {
      return <span className="eval-unavailable-pill">Unavailable</span>;
    }
    const val = pct;
    if (val > 0) {
      return (
        <span className="delta-badge delta-positive" style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
          <TrendingUp size={12} />
          +{val.toFixed(1)}%
        </span>
      );
    } else if (val < 0) {
      return (
        <span className="delta-badge delta-negative" style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
          <TrendingDown size={12} />
          {val.toFixed(1)}%
        </span>
      );
    }
    return <span className="delta-badge delta-neutral" style={{ fontSize: '11px' }}>0.0% (base)</span>;
  };

  return (
    <div className="view-container evaluation-view">
      {/* View Header */}
      <div className="view-header">
        <div style={{ flex: '1 1 360px', minWidth: 0 }}>
          <h1 className="view-title">Pilot Evaluation &amp; Municipal Briefing</h1>
          <p className="view-subtitle">
            Chronological holdout benchmarking against persistence baselines, persisted DB telemetry checks, and corridor reporting.
          </p>
        </div>
        <div className="view-header-badges">
          {report?.reportId && (
            <span className="analytics-meta-pill" title="Evaluation Report ID">
              {report.reportId}
            </span>
          )}
          <CaveatNoticePill
            label="Decision Protocol"
            title="Municipal Decision-Support Protocol"
            message="All forecasting models and simulation interventions are evaluated strictly against chronological holdout data with persistence baselines. Platform outputs are advisory; zero automated physical signal actuation is performed."
          />
        </div>
      </div>

      {/* Network / Fetch Error Notice */}
      {error && (
        <div
          className="integrity-caveat-banner"
          style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
        >
          <AlertTriangle size={18} color="var(--color-danger)" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{error}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadData(true)}
                style={{ height: '28px', padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
                <span>Retry</span>
              </button>
              <button
                type="button"
                className="btn-link"
                onClick={() => setError(null)}
                style={{ color: 'var(--color-text-secondary)', padding: '4px', cursor: 'pointer' }}
                aria-label="Dismiss error notice"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export Error Notice */}
      {exportError && (
        <div
          className="integrity-caveat-banner"
          style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
        >
          <AlertTriangle size={18} color="var(--color-danger)" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{exportError}</span>
            <button
              type="button"
              className="btn-link"
              onClick={() => setExportError(null)}
              style={{ color: 'var(--color-text-secondary)', padding: '4px', cursor: 'pointer' }}
              aria-label="Dismiss export error"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Contextual Staged Progress Banner (ENH-30) */}
      {isLoading && (
        <ContextualLoadingBanner
          title="Computing Model Evaluation & Corridor Report"
          description="Scoring chronological 80/10/10 XGBoost holdout splits, scanning persisted DB telemetry windows, and assembling executive briefing artifacts."
          stages={[
            { id: 'benchmarks', label: 'ML Holdout & DB Windows', status: benchStage },
            { id: 'summary', label: 'Executive Summary Audit', status: summaryStage },
            { id: 'markdown', label: 'Markdown Briefing', status: markdownStage },
          ]}
        />
      )}

      {/* Dynamic Top KPI Cards */}
      <div className="eval-kpi-grid">
        {horizonEntries.length > 0 ? (
          horizonEntries.map(([horizonKey, h]) => (
            <div key={horizonKey} className="analytics-card" style={{ padding: '14px 16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                  {horizonKey} Horizon Speed
                </span>
                {renderImprovementBadge(h?.improvementPct)}
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                <span style={{ fontSize: '23px', fontWeight: 700, color: 'var(--color-primary)', fontFamily: 'var(--font-mono)' }}>
                  {showNum(h?.modelMae)}
                </span>
                <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{h?.unit || 'km/h'} MAE</span>
              </div>
              <div style={{ marginTop: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                Baseline: <span style={{ fontFamily: 'var(--font-mono)' }}>{showNum(h?.persistenceMae)} {h?.unit || 'km/h'}</span> | Skill:{' '}
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-success)' }}>{showNum(h?.skillScore, 3)}</span>
              </div>
            </div>
          ))
        ) : benchStage === 'loading' ? (
          <div className="analytics-card" style={{ padding: '14px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                Trained Speed Horizons
              </span>
              <span className="eval-untrained-tag">SCORING</span>
            </div>
            <div className="dt-skeleton-value" />
            <div className="dt-skeleton-line" />
          </div>
        ) : (
          <div className="analytics-card" style={{ padding: '14px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                Trained Speed Horizons
              </span>
              <span className="eval-untrained-tag">UNAVAILABLE</span>
            </div>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              No speed benchmark horizons available.
            </div>
          </div>
        )}

        {/* Commercial Energy Horizon Card */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              60m Commercial Load
            </span>
            {be && typeof be.improvementPct === 'number' ? (
              renderImprovementBadge(be.improvementPct)
            ) : benchStage === 'loading' ? (
              <span className="eval-untrained-tag">SCORING</span>
            ) : (
              <span className="eval-untrained-tag">{be?.status === 'NO_FACILITY_DATA' ? 'NO FACILITY' : 'UNAVAILABLE'}</span>
            )}
          </div>
          {benchStage === 'loading' && !be ? (
            <>
              <div className="dt-skeleton-value" />
              <div className="dt-skeleton-line" />
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                {be && typeof be.modelMae === 'number' ? (
                  <>
                    <span style={{ fontSize: '23px', fontWeight: 700, color: 'var(--color-success)', fontFamily: 'var(--font-mono)' }}>
                      {showNum(be.modelMae)}
                    </span>
                    <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{be.unit || 'kW'} MAE</span>
                  </>
                ) : (
                  <span className="eval-unavailable-val">Unavailable</span>
                )}
              </div>
              <div style={{ marginTop: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                {be?.facilityName || 'No facility benchmark loaded'}
              </div>
            </>
          )}
        </div>

        {/* Persisted DB Telemetry Window Card */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              Persisted DB Window
            </span>
            <span className="provenance-badge badge-live" style={{ fontSize: '10px' }}>
              {dbEvalTraffic?.status || (benchStage === 'loading' ? 'SCANNING' : 'UNCHECKED')}
            </span>
          </div>
          {benchStage === 'loading' && !dbEvalTraffic ? (
            <>
              <div className="dt-skeleton-value" />
              <div className="dt-skeleton-line" />
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                {typeof dbEvalTraffic?.modelMae === 'number' ? (
                  <>
                    <span style={{ fontSize: '23px', fontWeight: 700, color: 'var(--color-info, #38BDF8)', fontFamily: 'var(--font-mono)' }}>
                      {showNum(dbEvalTraffic.modelMae)}
                    </span>
                    <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>km/h MAE</span>
                  </>
                ) : (
                  <span className="eval-unavailable-val">
                    {sourceCount(dbEvalTraffic?.rawObservationCount)} DB rows
                  </span>
                )}
              </div>
              <div style={{ marginTop: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                Usable windows: <span style={{ fontFamily: 'var(--font-mono)' }}>{sourceCount(dbEvalTraffic?.usableWindowCount)}</span>{' '}
                (min {sourceCount(dbEvalTraffic?.minimumRequiredWindows) || 5})
              </div>
            </>
          )}
        </div>

        {/* Conformal Coverage Card */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              Conformal Coverage
            </span>
            <span className="provenance-badge badge-predicted" style={{ fontSize: '10px' }}>
              {benchStage === 'loading' && !cov ? 'CALIBRATING' : 'CALIBRATED'}
            </span>
          </div>
          {benchStage === 'loading' && !cov ? (
            <>
              <div className="dt-skeleton-value" />
              <div className="dt-skeleton-line" />
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                {cov?.target90 ? (
                  <>
                    <span style={{ fontSize: '23px', fontWeight: 700, color: 'var(--color-primary)', fontFamily: 'var(--font-mono)' }}>
                      {showNum(cov.target90.empiricalCoveragePct, 1)}%
                    </span>
                    <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>at 90% nominal</span>
                  </>
                ) : (
                  <span className="eval-unavailable-val">Unavailable</span>
                )}
              </div>
              <div style={{ marginTop: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                95% coverage:{' '}
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-success)', fontWeight: 600 }}>
                  {showNum(cov?.target95?.empiricalCoveragePct, 1)}%
                </span>{' '}
                (+/- {showNum(cov?.target95?.halfWidthKmh)} km/h)
              </div>
            </>
          )}
        </div>
      </div>

      {/* Unified Evaluation Toolbar */}
      <div className="recommendations-toolbar">
        <div className="analytics-mode-switch" role="tablist" aria-label="Evaluation report views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'benchmarks'}
            className={`analytics-mode-btn ${activeTab === 'benchmarks' ? 'active' : ''}`}
            onClick={() => setActiveTab('benchmarks')}
          >
            <BarChart3 size={14} />
            <span>Multi-Horizon Benchmarks</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'briefing'}
            className={`analytics-mode-btn ${activeTab === 'briefing' ? 'active' : ''}`}
            onClick={() => setActiveTab('briefing')}
          >
            <FileText size={14} />
            <span>Executive Briefing Document</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'provenance'}
            className={`analytics-mode-btn ${activeTab === 'provenance' ? 'active' : ''}`}
            onClick={() => setActiveTab('provenance')}
          >
            <Layers size={14} />
            <span>Corridor Provenance &amp; Asset Audit</span>
          </button>
        </div>

        <div className="eval-toolbar-actions">
          <button
            type="button"
            className="eval-action-btn eval-action-neutral"
            onClick={() => void loadData(true)}
            title="Refresh Benchmarks"
            disabled={isLoading}
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
            <span>{isLoading ? 'Loading...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            className="eval-action-btn eval-action-accent"
            onClick={handleDownloadBundle}
            disabled={isExporting}
            title="Export full evaluation metrics, GeoJSON topology assets, and audit logs as JSON"
          >
            <Database size={13} className={isExporting ? 'animate-spin' : ''} />
            <span>{isExporting ? 'Exporting...' : 'Export Bundle (.json)'}</span>
          </button>
          <button
            type="button"
            className="eval-action-btn eval-action-primary"
            onClick={handleDownloadMarkdown}
            disabled={!markdownText}
            title={!markdownText ? 'Briefing document not loaded yet' : 'Download Briefing (.md)'}
          >
            <Download size={13} />
            <span>Download Briefing (.md)</span>
          </button>
        </div>
      </div>

      {/* Tab 1: Multi-Horizon Benchmarks */}
      {activeTab === 'benchmarks' && (
        <div className="analytics-grid-two-col">
          {/* Left Column: Dynamic Benchmarks Table */}
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <TrendingUp size={18} color="var(--color-primary)" />
                <span className="card-title">Chronological Holdout Model Benchmarks</span>
              </div>
              <span className="text-muted" style={{ fontSize: '12px' }}>
                {benchmarks?.splitRatioPct || 'Unavailable'} chronological split
              </span>
            </div>

            <table className="kpi-compare-table">
              <thead>
                <tr>
                  <th>Forecast Horizon</th>
                  <th>Persistence Baseline</th>
                  <th>XGBoost Model</th>
                  <th>Skill Score</th>
                  <th>Gain vs Base</th>
                </tr>
              </thead>
              <tbody>
                {benchStage === 'loading' && !benchmarks ? (
                  <SkeletonTableRows rows={3} columns={5} />
                ) : (
                  <>
                    {horizonEntries.map(([horizonKey, h]) => (
                      <tr key={horizonKey}>
                        <td>
                          <div className="metric-row-name">{h?.label || `${horizonKey} Horizon`}</div>
                          <div className="metric-row-sub">{h?.targetLabel || h?.targetMetric || 'Trained Horizon'}</div>
                        </td>
                        <td className="mono-cell">
                          {typeof h?.persistenceMae === 'number' ? `${showNum(h.persistenceMae)} ${h.unit || 'km/h'}` : 'Unavailable'}
                        </td>
                        <td className="mono-cell" style={{ color: 'var(--color-primary)' }}>
                          {typeof h?.modelMae === 'number' ? `${showNum(h.modelMae)} ${h.unit || 'km/h'}` : 'Unavailable'}
                        </td>
                        <td className="mono-cell" style={{ color: 'var(--color-success)' }}>
                          {showNum(h?.skillScore, 3)}
                        </td>
                        <td>{renderImprovementBadge(h?.improvementPct)}</td>
                      </tr>
                    ))}

                    <tr>
                      <td>
                        <div className="metric-row-name">{be?.horizonMinutes || 60}-Minute Commercial Load</div>
                        <div className="metric-row-sub">
                          {be?.facilityName || 'Commercial facility'} ({be?.unit || 'kW'})
                        </div>
                      </td>
                      <td className="mono-cell">
                        {typeof be?.persistenceMae === 'number' ? `${showNum(be.persistenceMae)} ${be?.unit || 'kW'}` : 'Unavailable'}
                      </td>
                      <td className="mono-cell">
                        {typeof be?.modelMae === 'number' ? `${showNum(be.modelMae)} ${be?.unit || 'kW'}` : 'Unavailable'}
                      </td>
                      <td className="mono-cell">{showNum(be?.skillScore, 3)}</td>
                      <td>{renderImprovementBadge(be?.improvementPct)}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>

            {/* Persisted Database Telemetry Window Summary */}
            <div className="analytics-notice-box" style={{ marginTop: '14px' }}>
              <Database size={14} className="text-muted" />
              <span>
                <strong>Database Telemetry Check ({corridorDisplayName}):</strong>{' '}
                Traffic 15m status <code>{dbEvalTraffic?.status || 'UNAVAILABLE'}</code> ({sourceCount(dbEvalTraffic?.rawObservationCount)} raw rows,{' '}
                {sourceCount(dbEvalTraffic?.usableWindowCount)} usable lag windows) | Energy 60m status{' '}
                <code>{dbEvalEnergy?.status || 'UNAVAILABLE'}</code> ({sourceCount(dbEvalEnergy?.rawObservationCount)} raw rows).
              </span>
            </div>

            <div className="analytics-notice-box" style={{ marginTop: '10px' }}>
              <HelpCircle size={14} className="text-muted" />
              <span>
                <strong>Persistence baseline:</strong> Only trained horizons emitted by saved model artifacts are listed. Reference accuracy rows evaluate chronological holdouts against carry-forward persistence.
              </span>
            </div>
          </div>

          {/* Right Column: Conformal Bounds & Uncertainty Calibration */}
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ShieldCheck size={18} color="var(--color-success)" />
                <span className="card-title">Conformal Uncertainty Calibration</span>
              </div>
              <span className="provenance-badge badge-predicted">DISTRIBUTION FREE</span>
            </div>

            <div style={{ padding: '12px 0' }}>
              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-main)' }}>
                    90% Nominal Confidence Interval
                  </span>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="86px" height="16px" radius="4px" />
                  ) : (
                    <span className="mono-cell" style={{ color: 'var(--color-primary)' }}>
                      {showNum(cov?.target90?.empiricalCoveragePct, 1)}% coverage
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="210px" height="14px" radius="4px" />
                  ) : (
                    <>Holdout half-width: <strong style={{ color: 'var(--text-main)' }}>+/- {showNum(cov?.target90?.halfWidthKmh)} km/h</strong> around the point prediction.</>
                  )}
                </div>
                <div style={{ height: '6px', background: 'var(--color-surface-subtle)', borderRadius: '3px', overflow: 'hidden' }}>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="100%" height="6px" radius="3px" />
                  ) : (
                    <div style={{ width: `${typeof cov?.target90?.empiricalCoveragePct === 'number' ? cov.target90.empiricalCoveragePct : 0}%`, height: '100%', background: 'var(--color-success)' }} />
                  )}
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-main)' }}>
                    95% Nominal Confidence Interval
                  </span>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="86px" height="16px" radius="4px" />
                  ) : (
                    <span className="mono-cell" style={{ color: 'var(--color-success)' }}>
                      {showNum(cov?.target95?.empiricalCoveragePct, 1)}% coverage
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="210px" height="14px" radius="4px" />
                  ) : (
                    <>Holdout half-width: <strong style={{ color: 'var(--text-main)' }}>+/- {showNum(cov?.target95?.halfWidthKmh)} km/h</strong> around the point prediction.</>
                  )}
                </div>
                <div style={{ height: '6px', background: 'var(--color-surface-subtle)', borderRadius: '3px', overflow: 'hidden' }}>
                  {benchStage === 'loading' && !benchmarks ? (
                    <SkeletonBlock width="100%" height="6px" radius="3px" />
                  ) : (
                    <div style={{ width: `${typeof cov?.target95?.empiricalCoveragePct === 'number' ? cov.target95.empiricalCoveragePct : 0}%`, height: '100%', background: 'var(--color-success)' }} />
                  )}
                </div>
              </div>

              <div style={{ background: 'var(--color-surface-subtle)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', padding: '12px', marginTop: '16px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}>
                  Holdout coverage
                </span>
                <p style={{ fontSize: '12px', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.45 }}>
                  Coverage is the share of the later holdout whose absolute residual falls inside the quantile fit on the calibration split. A missing model leaves these figures unavailable.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Executive Briefing Document */}
      {activeTab === 'briefing' && (
        <div className="briefing-container">
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '16px',
            flexWrap: 'wrap',
            gap: '12px'
          }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                PUBLICATION DOCUMENT PREVIEW
              </span>
              <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-main)', margin: '4px 0 0 0' }}>
                Municipal Decision-Support Briefing Document
              </h2>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div className="analytics-mode-switch" role="tablist" aria-label="Briefing document format">
                <button
                  type="button"
                  role="tab"
                  aria-selected={briefingMode === 'formatted'}
                  className={`analytics-mode-btn ${briefingMode === 'formatted' ? 'active' : ''}`}
                  onClick={() => setBriefingMode('formatted')}
                >
                  <Eye size={13} />
                  <span>Formatted View</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={briefingMode === 'raw'}
                  className={`analytics-mode-btn ${briefingMode === 'raw' ? 'active' : ''}`}
                  onClick={() => setBriefingMode('raw')}
                >
                  <Code size={13} />
                  <span>Markdown Source</span>
                </button>
              </div>

              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                style={{ opacity: !markdownText ? 0.55 : 1 }}
                onClick={handleCopyMarkdown}
                disabled={!markdownText}
                title={!markdownText ? 'Briefing markdown not loaded' : 'Copy Markdown payload to clipboard'}
              >
                {copied ? <Check size={13} color="var(--color-success)" /> : <Copy size={13} />}
                <span>{copied ? 'Copied!' : 'Copy Markdown'}</span>
              </button>
            </div>
          </div>

          {briefingMode === 'formatted' ? (
            summaryStage === 'loading' && !report ? (
              <div
                className="briefing-paper-surface"
                role="status"
                aria-busy="true"
                aria-label="Loading formatted executive briefing"
              >
                <div className="briefing-masthead">
                  <span className="briefing-org-label">SMART CITY TWIN &amp; URBAN MOBILITY CELL</span>
                  <div style={{ margin: '8px 0' }}>
                    <SkeletonBlock width="62%" height="24px" radius="4px" />
                  </div>
                  <SkeletonBlock width="42%" height="14px" radius="4px" />
                  <div className="briefing-meta-grid" style={{ marginTop: '14px' }}>
                    {['Document ID', 'Publication Date', 'Platform Classification', 'Corridor Distance'].map((key) => (
                      <div key={key} className="briefing-meta-item">
                        <span className="briefing-meta-key">{key}</span>
                        <SkeletonBlock width="110px" height="14px" radius="4px" />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="briefing-kpi-deck" style={{ marginTop: '18px' }}>
                  {['Signalized Intersections', 'Road Segments', 'Corridor Telemetry Feeds', 'Commercial Asset Zone'].map((label) => (
                    <div key={label} className="briefing-kpi-card">
                      <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>{label}</span>
                      <div style={{ margin: '6px 0' }}>
                        <SkeletonBlock width="48px" height="22px" radius="4px" />
                      </div>
                      <SkeletonBlock width="84px" height="12px" radius="4px" />
                    </div>
                  ))}
                </div>
              </div>
            ) : (
            <div className="briefing-paper-surface">
              {/* Document Masthead */}
              <div className="briefing-masthead">
                <span className="briefing-org-label">
                  {corridor?.isReferencePilot ? 'REFERENCE CALIBRATION PILOT' : 'ONBOARDED MUNICIPAL CORRIDOR'} · SMART CITY TWIN &amp; URBAN MOBILITY CELL
                </span>
                <h1 className="briefing-doc-title">
                  {corridorDisplayName}: Operations &amp; Decision-Support Briefing
                </h1>
                <p className="briefing-doc-subtitle">
                  Corridor Scope: {corridorBoundaryText} ({corridorLengthText})
                </p>
                <div className="briefing-meta-grid">
                  <div className="briefing-meta-item">
                    <span className="briefing-meta-key">Document ID</span>
                    <span className="briefing-meta-val font-mono">{report?.reportId || 'UNAVAILABLE'}</span>
                  </div>
                  <div className="briefing-meta-item">
                    <span className="briefing-meta-key">Publication Date</span>
                    <span className="briefing-meta-val">
                      {report?.generatedAt ? new Date(report.generatedAt).toLocaleString() : 'Unavailable'}
                    </span>
                  </div>
                  <div className="briefing-meta-item">
                    <span className="briefing-meta-key">Platform Classification</span>
                    <span className="briefing-meta-val" style={{ color: '#38BDF8' }}>
                      Advisory Decision Support (Non-Actuating)
                    </span>
                  </div>
                  <div className="briefing-meta-item">
                    <span className="briefing-meta-key">Corridor Distance</span>
                    <span className="briefing-meta-val font-mono">{corridorLengthText} Arterial</span>
                  </div>
                </div>
              </div>

              {/* Statutory Notice Callout */}
              <div className="briefing-statutory-box">
                <ShieldCheck size={20} color="var(--color-primary, #2F81F7)" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <div className="briefing-statutory-title">Mandatory Statutory Non-Actuation Notice</div>
                  <p className="briefing-statutory-text">
                    {report?.governanceNotice ||
                      'READ-ONLY DECISION SUPPORT NOTICE: The Digital Twin Smart City Platform operates strictly in an advisory capacity. All forecasting and microscopic simulation results are mathematical models. Recommendations require municipal traffic officer authorization prior to any field implementation. Physical traffic signal controllers are NOT actuated by this platform.'}
                  </p>
                </div>
              </div>

              {/* Section 1: Corridor Physical Assets & Geographic Boundaries */}
              <div className="briefing-section">
                <h3 className="briefing-section-title">
                  <MapPin size={16} color="var(--color-primary)" />
                  <span>1. Corridor Physical Asset Inventory &amp; Boundary Specification</span>
                </h3>
                <div className="briefing-kpi-deck">
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>Signalized Intersections</span>
                    <span style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-main)', margin: '4px 0' }} className="font-mono">
                      {physicalAssets?.signalizedIntersections ?? activeStudyArea?.intersectionsCount ?? 0}
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      {intersectionShortList || 'Dynamic DB registry'}
                    </span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>Road Segments</span>
                    <span style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-main)', margin: '4px 0' }} className="font-mono">
                      {physicalAssets?.roadSegments ?? activeStudyArea?.roadSegmentsCount ?? 0}
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      {segmentShortList || 'Corridor links'}
                    </span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>Corridor Telemetry Feeds</span>
                    <span style={{ fontSize: '20px', fontWeight: 700, color: '#38BDF8', margin: '4px 0' }} className="font-mono">
                      {physicalAssets?.trafficSensors ?? 0}
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Registered sensor feeds</span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>Commercial Asset Zone</span>
                    <span style={{ fontSize: '20px', fontWeight: 700, color: '#10B981', margin: '4px 0' }} className="font-mono">
                      {physicalAssets?.commercialBuildings ?? 0}
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      {physicalAssets?.commercialBuildings ?? 0} Monitored Commercial Facilities
                    </span>
                  </div>
                </div>
              </div>

              {/* Section 2: Machine Learning Multi-Horizon Forecast Accuracy Benchmark */}
              <div className="briefing-section">
                <h3 className="briefing-section-title">
                  <TrendingUp size={16} color="var(--color-primary)" />
                  <span>2. Multi-Horizon Machine Learning Accuracy vs. Persistence Baselines</span>
                </h3>
                <p style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginBottom: '10px' }}>
                  Evaluated on the chronological {benchmarks?.splitRatioPct || 'Unavailable'} holdout. Only trained horizons are listed below.
                </p>

                <table className="briefing-table">
                  <thead>
                    <tr>
                      <th>Forecast Horizon</th>
                      <th>Target Metric</th>
                      <th>Persistence Baseline</th>
                      <th>XGBoost Model</th>
                      <th>Skill Gain (Δ%)</th>
                      <th>Conformal Coverage</th>
                      <th>Variance (R²)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {horizonEntries.map(([horizonKey, h]) => (
                      <tr key={horizonKey}>
                        <td style={{ fontWeight: 600 }}>{h?.label || `${horizonKey} Horizon`}</td>
                        <td>{h?.targetLabel || h?.targetMetric || 'Trained Horizon'}</td>
                        <td className="font-mono">
                          {typeof h?.persistenceMae === 'number' ? `${showNum(h.persistenceMae)} ${h.unit || 'km/h'}` : 'Unavailable'}
                        </td>
                        <td className="font-mono" style={{ color: 'var(--color-primary)', fontWeight: 700 }}>
                          {typeof h?.modelMae === 'number' ? `${showNum(h.modelMae)} ${h.unit || 'km/h'}` : 'Unavailable'}
                        </td>
                        <td>{renderImprovementBadge(h?.improvementPct)}</td>
                        <td className="font-mono">{showNum(cov?.target90?.empiricalCoveragePct, 1)}% (90% nominal)</td>
                        <td className="font-mono">{showNum(h?.r2Score, 3)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td style={{ fontWeight: 600 }}>{be?.horizonMinutes || 60}-Minute Horizon</td>
                      <td>{be?.facilityName || 'Commercial facility load'}</td>
                      <td className="font-mono">
                        {typeof be?.persistenceMae === 'number' ? `${showNum(be.persistenceMae)} ${be?.unit || 'kW'}` : 'Unavailable'}
                      </td>
                      <td className="font-mono" style={{ color: 'var(--color-success)', fontWeight: 700 }}>
                        {typeof be?.modelMae === 'number' ? `${showNum(be.modelMae)} ${be?.unit || 'kW'}` : 'Unavailable'}
                      </td>
                      <td>{renderImprovementBadge(be?.improvementPct)}</td>
                      <td className="font-mono">Unavailable</td>
                      <td className="font-mono">{showNum(be?.r2Score, 3)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Section 3: Data Provenance & Observability Accounting */}
              <div className="briefing-section">
                <h3 className="briefing-section-title">
                  <Layers size={16} color="var(--color-primary)" />
                  <span>3. Authoritative Telemetry Provenance Accounting</span>
                </h3>
                <div className="briefing-kpi-deck">
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>LIVE Observations</span>
                    <span style={{ fontSize: '18px', fontWeight: 700, color: 'var(--color-success)', margin: '4px 0' }} className="font-mono">
                      {sourceCount(report?.provenanceAudit?.sourceModes?.LIVE)} Feeds
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Physical sensors &amp; telemetry feed</span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>REPLAY Telemetry</span>
                    <span style={{ fontSize: '18px', fontWeight: 700, color: 'var(--color-primary)', margin: '4px 0' }} className="font-mono">
                      {sourceCount(report?.provenanceAudit?.sourceModes?.REPLAY)} Sensors
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Chronological corridor telemetry</span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>SIMULATION Feeds</span>
                    <span style={{ fontSize: '18px', fontWeight: 700, color: '#00D2D3', margin: '4px 0' }} className="font-mono">
                      {sourceCount(report?.provenanceAudit?.sourceModes?.SIMULATION)} Runs
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Isolated simulation state</span>
                  </div>
                  <div className="briefing-kpi-card">
                    <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 600 }}>PREDICTED State</span>
                    <span style={{ fontSize: '18px', fontWeight: 700, color: '#38BDF8', margin: '4px 0' }} className="font-mono">
                      {sourceCount(report?.provenanceAudit?.sourceModes?.PREDICTED)} Horizons
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>Statistical ML forecasts</span>
                  </div>
                </div>
              </div>

              {/* Section 4: Advisory Rule Interventions & Human-in-the-Loop Summary */}
              <div className="briefing-section">
                <h3 className="briefing-section-title">
                  <ShieldAlert size={16} color="var(--color-primary)" />
                  <span>4. Advisory Rule Interventions &amp; Operator Review Log</span>
                </h3>

                {error || !report ? (
                  <div
                    role="alert"
                    style={{
                      padding: '16px',
                      background: 'rgba(239, 68, 68, 0.08)',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid rgba(239, 68, 68, 0.35)',
                      color: 'var(--color-danger)',
                      fontSize: '12.5px'
                    }}
                  >
                    Unable to verify advisory intervention status because the executive briefing failed to load. Retry loading before assuming nominal corridor state.
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: '12px', marginBottom: '14px', flexWrap: 'wrap' }}>
                      <span className="advisory-status-pill status-active">
                        Active Advisories: {report.advisoryInterventions?.totalActive ?? 0}
                      </span>
                      <span className="severity-pill badge-critical">
                        Critical Attention: {report.advisoryInterventions?.criticalCount ?? 0}
                      </span>
                      <span className="severity-pill badge-warning">
                        Warning Attention: {report.advisoryInterventions?.warningCount ?? 0}
                      </span>
                    </div>

                    {report.advisoryInterventions?.advisories && report.advisoryInterventions.advisories.length > 0 ? (
                      <table className="briefing-table">
                        <thead>
                          <tr>
                            <th>Advisory ID</th>
                            <th>Domain</th>
                            <th>Severity</th>
                            <th>Triggered Rule</th>
                            <th>Observed / Threshold</th>
                            <th>Review Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.advisoryInterventions.advisories.map((adv: any) => (
                            <tr key={adv.recommendationId}>
                              <td className="font-mono" style={{ fontWeight: 600 }}>{adv.recommendationId}</td>
                              <td>
                                <span className={`domain-pill domain-${adv.domain?.toLowerCase()}`}>
                                  {adv.domain}
                                </span>
                              </td>
                              <td>
                                <span className={`severity-pill ${adv.severity === 'CRITICAL' ? 'badge-critical' : adv.severity === 'WARNING' ? 'badge-warning' : 'badge-info'}`}>
                                  {adv.severity}
                                </span>
                              </td>
                              <td className="font-mono" style={{ fontSize: '11px' }}>{adv.triggerRule || 'N/A'}</td>
                              <td className="font-mono">
                                {adv.evidence?.observedOrPredictedValue != null
                                  ? Number(adv.evidence.observedOrPredictedValue).toFixed(1)
                                  : '--'}{' '}
                                {adv.evidence?.unit || ''}{' '}
                                (Limit: {adv.evidence?.threshold != null ? Number(adv.evidence.threshold).toFixed(1) : '--'} {adv.evidence?.unit || ''})
                              </td>
                              <td>
                                <span className="advisory-status-pill status-active">
                                  {(adv.status || 'ACTIVE').replace('_', ' ')}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <div style={{ padding: '16px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: '12px' }}>
                        No active critical advisories currently triggered. System telemetry within nominal operating parameters.
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Document Sign-Off Attestation */}
              <div className="briefing-signoff-box">
                <div>
                  <span style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                    Authorizing Body
                  </span>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-main)' }}>
                    Municipal Corporation &amp; Traffic Branch, Urban Mobility Cell
                  </span>
                  <p style={{ fontSize: '11.5px', color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>
                    {corridorDisplayName} · {corridor?.city || 'Municipal Region'}
                  </p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px', background: 'rgba(21, 128, 61, 0.12)', border: '1px solid rgba(21, 128, 61, 0.35)', borderRadius: '4px', color: 'var(--color-success)', fontSize: '11.5px', fontWeight: 600 }}>
                    <CheckCircle2 size={13} />
                    <span>Hermetically Audited · Zero Actuation</span>
                  </div>
                </div>
              </div>
            </div>
            )
          ) : (
            /* Raw Markdown Source View */
            <div>
              {markdownStage === 'loading' && !markdownText ? (
                <div
                  role="status"
                  aria-busy="true"
                  aria-label="Loading markdown executive briefing"
                  style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '16px' }}
                >
                  <SkeletonBlock width="64%" height="14px" />
                  <SkeletonBlock width="94%" height="12px" />
                  <SkeletonBlock width="88%" height="12px" />
                  <SkeletonBlock width="76%" height="12px" />
                </div>
              ) : markdownText ? (
                <pre className="briefing-raw-pre">
                  {markdownText}
                </pre>
              ) : (
                <div className="empty-results-box" style={{ padding: '36px' }}>
                  <FileText size={32} color="var(--color-text-secondary)" />
                  <p style={{ marginTop: '8px', fontWeight: 600 }}>Executive Briefing Document Unavailable</p>
                  <p style={{ fontSize: '12px', color: 'var(--color-text-secondary)', maxWidth: '420px', margin: '4px auto 16px' }}>
                    The briefing text source could not be retrieved from the report generator service.
                  </p>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void loadData(true)}
                  >
                    Retry Fetching Document
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Dynamic Corridor Provenance & Asset Audit */}
      {activeTab === 'provenance' && (
        <div className="analytics-grid-two-col">
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Layers size={18} color="var(--color-primary)" />
                <span className="card-title">Telemetry Provenance Breakdown</span>
              </div>
              <span className="provenance-badge badge-live">
                {summaryStage === 'loading' && !report ? 'AUDITING' : report ? 'AUDITED' : 'UNAVAILABLE'}
              </span>
            </div>

            <div style={{ padding: '12px 0' }} aria-busy={summaryStage === 'loading' && !report}>
              {[
                { label: 'LIVE Observations', count: `${sourceCount(report?.provenanceAudit?.sourceModes?.LIVE)} FEEDS`, cls: 'badge-live' },
                { label: 'REPLAY Telemetry', count: `${sourceCount(report?.provenanceAudit?.sourceModes?.REPLAY)} SENSORS`, cls: 'badge-replay' },
                { label: 'SIMULATION Scenarios', count: `${sourceCount(report?.provenanceAudit?.sourceModes?.SIMULATION)} RUNS`, cls: 'badge-simulation' },
                { label: 'PREDICTED Machine Learning', count: `${sourceCount(report?.provenanceAudit?.sourceModes?.PREDICTED)} HORIZONS`, cls: 'badge-predicted' },
              ].map((item) => (
                <div key={item.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border-color)' }}>
                  <span style={{ fontSize: '13px', color: 'var(--text-main)' }}>{item.label}</span>
                  {summaryStage === 'loading' && !report ? (
                    <SkeletonBlock width="82px" height="20px" radius="4px" />
                  ) : (
                    <span className={`provenance-badge ${item.cls}`}>{item.count}</span>
                  )}
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0' }}>
                <span style={{ fontSize: '13px', color: 'var(--text-main)' }}>Quarantined Invalid Packets</span>
                {summaryStage === 'loading' && !report ? (
                  <SkeletonBlock width="96px" height="20px" radius="4px" />
                ) : (
                  <span className={`provenance-badge ${quarantinedCount > 0 ? 'badge-warning' : 'badge-live'}`}>
                    {quarantinedCount} QUARANTINED
                  </span>
                )}
              </div>
            </div>

            <div className="analytics-notice-box" style={{ marginTop: '16px' }}>
              <ShieldCheck size={14} color="#34D399" />
              <span>
                <strong>State Separation Invariant:</strong> Predictions and simulation trajectories are segregated into dedicated tables and never overwrite authoritative observed twin state.
              </span>
            </div>
          </div>

          <div className="analytics-card">
            <div className="analytics-card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Database size={18} color="var(--color-primary, #2F81F7)" />
                <span className="card-title">Physical Corridor Assets</span>
              </div>
              <span className="text-muted" style={{ fontSize: '12px' }}>
                {corridorDisplayName} ({corridorLengthText})
              </span>
            </div>

            {summaryStage === 'loading' && !report ? (
              <div
                role="status"
                aria-busy="true"
                aria-label="Loading physical corridor assets"
                style={{ padding: '12px 0', display: 'flex', flexDirection: 'column', gap: '12px' }}
              >
                <SkeletonBlock height="22px" />
                <SkeletonBlock width="88%" height="22px" />
                <SkeletonBlock width="72%" height="22px" />
              </div>
            ) : error || !report ? (
              <div style={{ padding: '20px 0', color: 'var(--color-danger)', fontSize: '12.5px' }}>
                Physical asset inventory could not be loaded from the executive report endpoint.
              </div>
            ) : corridorAssets.length === 0 ? (
              <div style={{ padding: '20px 0', color: 'var(--text-secondary)', fontSize: '12.5px' }}>
                No intersections, road segments, or commercial building assets registered for this corridor yet.
              </div>
            ) : (
              <div style={{ padding: '12px 0' }}>
                {corridorAssets.map((asset: any, idx: number) => {
                  const isLast = idx === corridorAssets.length - 1;
                  return (
                    <div
                      key={asset.id || `${asset.entityType}-${idx}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '8px 0',
                        borderBottom: isLast ? 'none' : '1px solid var(--border-color)'
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '13px' }}>{asset.name}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{asset.subtitle}</div>
                      </div>
                      <span className="mono-cell" style={{ fontSize: '12px' }}>{asset.spec}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
