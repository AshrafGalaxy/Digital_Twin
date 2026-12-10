import React, { useState, useEffect } from 'react';
import {
  Sliders,
  Play,
  CheckCircle2,
  AlertTriangle,
  TrendingDown,
  TrendingUp,
  Cpu,
  History,
  HelpCircle,
  FilePlus2,
  RefreshCw,
  Check,
  ShieldAlert,
  ArrowRight,
  X,
  ChevronDown
} from 'lucide-react';
import { SkeletonTableRows } from '../common/Skeleton';
import { ScenarioTemplate, ScenarioRunResult, StudyAreaTopology } from '../../types/twin';
import {
  fetchScenarioTemplates,
  runScenario,
  fetchRecentScenarioRuns,
  proposeAdvisoryFromScenarioRun
} from '../../services/api';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { ContextualLoadingBanner } from '../common/ContextualLoadingBanner';
import { useNotify } from '../common/NotificationContext';

interface ScenarioStudioViewProps {
  activeStudyArea?: StudyAreaTopology | null;
}

export const ScenarioStudioView: React.FC<ScenarioStudioViewProps> = ({
  activeStudyArea = null
}) => {
  const notify = useNotify();
  const activeStudyAreaId = activeStudyArea?.studyAreaId ?? null;
  const [templates, setTemplates] = useState<ScenarioTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('SCEN-INT-01');
  const [greenExtension, setGreenExtension] = useState<number>(15);
  const [coordinationOffset, setCoordinationOffset] = useState<number>(35);
  const [demandMultiplier, setDemandMultiplier] = useState<number>(1.0);
  const [randomSeed, setRandomSeed] = useState<number>(42);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [runResult, setRunResult] = useState<ScenarioRunResult | null>(null);
  const [recentRuns, setRecentRuns] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Advisory Proposal State
  const [showProposeModal, setShowProposeModal] = useState<boolean>(false);
  const [reviewerName, setReviewerName] = useState<string>('Municipal Traffic Cell Officer');
  const [proposalNotes, setProposalNotes] = useState<string>('');
  const [isSubmittingAdvisory, setIsSubmittingAdvisory] = useState<boolean>(false);
  const [advisorySuccess, setAdvisorySuccess] = useState<any | null>(null);

  useEffect(() => {
    let active = true;
    setRunResult(null);
    setAdvisorySuccess(null);
    setShowProposeModal(false);
    setError(null);

    fetchScenarioTemplates(activeStudyAreaId)
      .then((list) => {
        if (active) setTemplates(list);
      })
      .catch(err => {
        console.error('Failed loading templates', err);
        if (active) {
          setError('Unable to load scenario templates from simulation backend. Verify backend connectivity.');
        }
      });

    fetchRecentScenarioRuns(activeStudyAreaId)
      .then((list) => {
        if (active) setRecentRuns(list);
      })
      .catch(err => {
        console.error('Failed loading recent runs', err);
        if (active) {
          setError(prev => prev || 'Unable to load recent scenario runs from simulation backend.');
        }
      });

    return () => {
      active = false;
    };
  }, [activeStudyAreaId]);

  useEffect(() => {
    // Prefill reviewer name if authenticated municipal session exists
    try {
      const saved = localStorage.getItem('digital_twin_auth_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.name) {
          setReviewerName(`${parsed.name} (${parsed.role || 'Traffic Analyst'})`);
        }
      }
    } catch {
      // fallback to default
    }
  }, []);

  const handleSelectTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    setRunResult(null);
    setAdvisorySuccess(null);
    setError(null);
    const tmpl = templates.find(t => t.id === templateId);
    if (tmpl?.defaultParameters) {
      const greenDef = tmpl.defaultParameters.maxGreenExtensionSec ?? tmpl.defaultParameters.greenExtensionSec;
      if (greenDef !== undefined) {
        setGreenExtension(Number(greenDef));
      }
      if (tmpl.defaultParameters.coordinationOffsetSec !== undefined) {
        setCoordinationOffset(Number(tmpl.defaultParameters.coordinationOffsetSec));
      }
      if (tmpl.defaultParameters.demandMultiplier !== undefined) {
        setDemandMultiplier(Number(tmpl.defaultParameters.demandMultiplier));
      }
      if (tmpl.defaultParameters.randomSeed !== undefined) {
        setRandomSeed(Number(tmpl.defaultParameters.randomSeed));
      }
    }
  };

  const handleSelectRecentRun = (run: any) => {
    setRunResult(run);
    setSelectedTemplateId(run.templateId || 'SCEN-INT-01');
    if (run.parameters) {
      const runGreen = run.parameters.maxGreenExtensionSec ?? run.parameters.greenExtensionSec;
      if (runGreen !== undefined) {
        setGreenExtension(Number(runGreen));
      }
      if (run.parameters.coordinationOffsetSec !== undefined) {
        setCoordinationOffset(Number(run.parameters.coordinationOffsetSec));
      }
      if (run.parameters.demandMultiplier !== undefined) {
        setDemandMultiplier(Number(run.parameters.demandMultiplier));
      }
      if (run.parameters.randomSeed !== undefined) {
        setRandomSeed(Number(run.parameters.randomSeed));
      }
    }
    setAdvisorySuccess(null);
    setError(null);
  };

  const handleRunSimulation = async () => {
    setIsRunning(true);
    setError(null);
    setAdvisorySuccess(null);
    notify.loading(
      'Running Comparative Simulation',
      `Executing ${selectedTemplateId} baseline vs. intervention comparison (seed ${randomSeed || 42})...`,
      { id: 'scenario-run' }
    );
    try {
      const maxAllowedGreen = selectedTemplateId === 'SCEN-TSP-01' ? 15 : 25;
      const safeGreen = Math.max(5, Math.min(maxAllowedGreen, greenExtension || 15));
      const safeOffset = Math.max(10, Math.min(60, coordinationOffset || 35));
      const safeDemand = Math.max(0.5, Math.min(2.0, demandMultiplier || 1.0));
      const safeSeed = Math.max(1, Math.min(999999, parseInt(String(randomSeed), 10) || 42));

      const result = await runScenario({
        templateId: selectedTemplateId,
        studyAreaId: activeStudyAreaId,
        greenExtensionSec: safeGreen,
        maxGreenExtensionSec: selectedTemplateId === 'SCEN-TSP-01' ? safeGreen : undefined,
        coordinationOffsetSec: safeOffset,
        demandMultiplier: safeDemand,
        randomSeed: safeSeed
      });
      setRunResult(result);
      fetchRecentScenarioRuns(activeStudyAreaId).then(setRecentRuns).catch(() => null);
      const verdictText = String(result?.deltas?.overall_verdict || 'COMPLETED').replace(/_/g, ' ');
      notify.success('Simulation Complete', `${selectedTemplateId}: ${verdictText}`, {
        id: 'scenario-run',
      });
    } catch (err: any) {
      const msg = err.message || 'Failed to complete simulation run. Please verify simulation backend connection.';
      setError(msg);
      notify.error('Simulation Failed', msg, { id: 'scenario-run' });
    } finally {
      setIsRunning(false);
    }
  };

  const handleProposeAdvisory = async () => {
    if (!runResult) return;
    setIsSubmittingAdvisory(true);
    notify.loading('Submitting Advisory Proposal', 'Creating human-reviewable governance recommendation from run KPIs...', {
      id: 'scenario-advisory',
    });
    try {
      const res = await proposeAdvisoryFromScenarioRun(
        runResult.runId,
        reviewerName,
        proposalNotes
      );
      setAdvisorySuccess(res);
      setShowProposeModal(false);
      notify.success('Advisory Proposed', 'Scenario intervention queued in Recommendations for officer review.', {
        id: 'scenario-advisory',
      });
    } catch (err: any) {
      const msg = err.message || 'Failed to submit advisory recommendation';
      setError(msg);
      notify.error('Advisory Submission Failed', msg, { id: 'scenario-advisory' });
    } finally {
      setIsSubmittingAdvisory(false);
    }
  };

  // Dynamic Delta Badge Renderers
  const renderTravelTimeDelta = (deltas: any) => {
    const saved = deltas?.travel_time_saved_sec ?? 0;
    const pct = deltas?.travel_time_delta_pct ?? 0;
    if (saved > 0) {
      return (
        <span className="delta-badge delta-positive">
          <TrendingDown size={14} />
          {pct}% ({saved}s saved)
        </span>
      );
    } else if (saved < 0) {
      return (
        <span className="delta-badge delta-negative">
          <TrendingUp size={14} />
          +{Math.abs(pct)}% ({Math.abs(saved)}s added)
        </span>
      );
    }
    return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
  };

  const renderDelayDelta = (deltas: any) => {
    const saved = deltas?.delay_saved_sec ?? 0;
    const pct = deltas?.delay_delta_pct ?? 0;
    if (saved > 0) {
      return (
        <span className="delta-badge delta-positive">
          <TrendingDown size={14} />
          {pct}% ({saved}s delay saved)
        </span>
      );
    } else if (saved < 0) {
      return (
        <span className="delta-badge delta-negative">
          <TrendingUp size={14} />
          +{Math.abs(pct)}% ({Math.abs(saved)}s delay added)
        </span>
      );
    }
    return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
  };

  const renderQueueDelta = (deltas: any) => {
    const reduced = deltas?.queue_reduced_meters ?? 0;
    const pct = deltas?.queue_length_delta_pct ?? 0;
    if (reduced > 0) {
      return (
        <span className="delta-badge delta-positive">
          <TrendingDown size={14} />
          {pct}% ({reduced}m clear)
        </span>
      );
    } else if (reduced < 0) {
      return (
        <span className="delta-badge delta-negative">
          <TrendingUp size={14} />
          +{Math.abs(pct)}% ({Math.abs(reduced)}m spillback)
        </span>
      );
    }
    return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
  };

  const renderThroughputDelta = (deltas: any) => {
    const added = deltas?.additional_throughput_vph ?? 0;
    const pct = deltas?.throughput_delta_pct ?? 0;
    if (added > 0) {
      return (
        <span className="delta-badge delta-positive">
          <TrendingUp size={14} />
          +{pct}% (+{added} vph)
        </span>
      );
    } else if (added < 0) {
      return (
        <span className="delta-badge delta-negative">
          <TrendingDown size={14} />
          {pct}% ({added} vph)
        </span>
      );
    }
    return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
  };

  const getVerdictColor = (verdict: string) => {
    if (verdict?.includes('POSITIVE') || verdict?.includes('RECOMMENDED')) {
      return '#34D399';
    }
    if (verdict?.includes('DEGRAD') || verdict?.includes('NEGATIVE')) {
      return '#F87171';
    }
    return 'var(--color-primary, #388BFD)';
  };

  const selectedTemplate = templates.find(t => t.id === selectedTemplateId);

  const formatScenarioRunId = (rawId?: string, fallbackIdx?: number): string => {
    if (!rawId) return `RUN-${(fallbackIdx ?? 0) + 1}`;
    const tail = rawId.split(':').pop() || rawId;
    return tail.startsWith('RUN-') ? tail : `RUN-${tail}`;
  };

  return (
    <div className="view-container scenario-studio-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Scenario Studio: Microscopic Simulation Sandbox</h1>
          <p className="view-subtitle">
            Controlled baseline vs. intervention simulation on arterial corridor intersections{activeStudyAreaId ? ` (${activeStudyAreaId})` : ''}.
          </p>
        </div>
        <div className="view-header-badges">
          <span className="provenance-badge badge-simulation">SIMULATION ONLY</span>
          {runResult?.engineUsed === 'SUMO_TRACI' ? (
            <span className="provenance-badge badge-live">SUMO / TRACI PHYSICS</span>
          ) : runResult ? (
            <span className="provenance-badge badge-simulation">CALIBRATED KINEMATIC MODEL</span>
          ) : (
            <span className="provenance-badge badge-simulation">SIMULATION ENGINE READY</span>
          )}
          <CaveatNoticePill
            label="Decision Notice"
            title="Advisory Decision Support Notice"
            message="All simulation models are mathematical approximations executed under calibrated arterial conditions. Outputs are strictly non-binding evidence and do not actuate physical traffic controllers or signals."
          />
        </div>
      </div>

      {/* Variant A Top Simulator Transport Bar */}
      <div className="simulator-transport-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: '1 1 320px' }}>
          <label className="analytics-filter-label" htmlFor="template-selector">
            Template
          </label>
          <div className="analytics-select-wrap" style={{ flex: '1 1 260px', maxWidth: '460px' }}>
            <select
              id="template-selector"
              aria-label="Approved Intervention Template"
              className="analytics-select"
              style={{ width: '100%' }}
              value={selectedTemplateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
            >
              {templates.length > 0 ? (
                templates.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.id}: {t.name}
                  </option>
                ))
              ) : (
                <option value="SCEN-INT-01">SCEN-INT-01: Arterial Green Wave Extension (Default)</option>
              )}
            </select>
            <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <label className="analytics-filter-label" htmlFor="random-seed-input" title="Pairwise reproducibility seed">
            Seed
          </label>
          <input
            type="number"
            id="random-seed-input"
            aria-label="Random Seed Value"
            min="1"
            max="999999"
            value={randomSeed}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              setRandomSeed(isNaN(val) ? 42 : Math.max(1, Math.min(999999, val)));
            }}
            className="simulator-seed-input"
          />
          <button
            type="button"
            className="btn-sim-secondary"
            onClick={() => setRandomSeed(Math.floor(Math.random() * 900) + 100)}
            title="Randomize pairwise simulation seed"
          >
            <RefreshCw size={12} />
            <span>Random</span>
          </button>
          <button
            type="button"
            className="btn-sim-primary"
            onClick={handleRunSimulation}
            disabled={isRunning}
          >
            {isRunning ? (
              <>
                <span className="btn-spinner" />
                <span>Simulating...</span>
              </>
            ) : (
              <>
                <Play size={13} />
                <span>Execute Simulation</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main Variant A 38% / 62% Grid */}
      <div className="simulator-grid-38-62">
        {/* Left Column: Intervention Parameters & Audit History */}
        <div className="analytics-card" style={{ gap: '10px' }}>
          <div className="analytics-card-header" style={{ marginBottom: 0 }}>
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <Sliders size={14} />
              </span>
              <span className="card-title">Intervention Parameters</span>
            </div>
            <span className="analytics-meta-pill" style={{ height: '24px', fontSize: '11px' }}>
              {runResult?.engineUsed === 'SUMO_TRACI' ? 'SUMO TRACI' : 'KINEMATIC / TRACI'}
            </span>
          </div>

          {selectedTemplate?.description && (
            <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              {selectedTemplate.description}
            </div>
          )}

          {/* Dynamic Control depending on template */}
          {selectedTemplateId === 'SCEN-INT-01' ? (
            <div className="simulator-slider-card">
              <div className="slider-label-row">
                <span className="control-label">Arterial EB Green Extension</span>
                <span className="slider-value font-mono">+{greenExtension}s ({35 + greenExtension}s split)</span>
              </div>
              <input
                type="range"
                min="5"
                max="25"
                step="1"
                value={greenExtension}
                onChange={(e) => setGreenExtension(Number(e.target.value))}
                className="control-slider"
                aria-label="Eastbound Arterial Green Extension"
              />
              <div className="preset-pills-row">
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension === 5 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(5)}
                >
                  +5s Conservative
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension === 15 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(15)}
                >
                  +15s Calibrated
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension === 25 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(25)}
                >
                  +25s Aggressive
                </button>
              </div>
            </div>
          ) : selectedTemplateId === 'SCEN-INT-02' ? (
            <div className="simulator-slider-card">
              <div className="slider-label-row">
                <span className="control-label">Arterial Progression Offset (INT-01 to INT-02)</span>
                <span className="slider-value font-mono">{coordinationOffset}s Offset</span>
              </div>
              <input
                type="range"
                min="10"
                max="60"
                step="1"
                value={coordinationOffset}
                onChange={(e) => setCoordinationOffset(Number(e.target.value))}
                className="control-slider"
                aria-label="Arterial Progression Offset"
              />
              <div className="preset-pills-row">
                <button
                  type="button"
                  className={`preset-pill-btn ${coordinationOffset === 25 ? 'active' : ''}`}
                  onClick={() => setCoordinationOffset(25)}
                >
                  25s Tight
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${coordinationOffset === 35 ? 'active' : ''}`}
                  onClick={() => setCoordinationOffset(35)}
                >
                  35s Optimal Wave
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${coordinationOffset === 50 ? 'active' : ''}`}
                  onClick={() => setCoordinationOffset(50)}
                >
                  50s Wide
                </button>
              </div>
            </div>
          ) : selectedTemplateId === 'SCEN-TSP-01' ? (
            <div className="simulator-slider-card">
              <div className="slider-label-row">
                <span className="control-label">Max TSP Green Extension Cap</span>
                <span className="slider-value font-mono">+{Math.min(15, greenExtension)}s TSP</span>
              </div>
              <input
                type="range"
                min="5"
                max="15"
                step="1"
                value={Math.min(15, Math.max(5, greenExtension))}
                onChange={(e) => setGreenExtension(Number(e.target.value))}
                className="control-slider"
                aria-label="Maximum TSP Green Extension"
              />
              <div className="preset-pills-row">
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension === 5 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(5)}
                >
                  +5s Guarded
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension === 10 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(10)}
                >
                  +10s Balanced
                </button>
                <button
                  type="button"
                  className={`preset-pill-btn ${greenExtension >= 15 ? 'active' : ''}`}
                  onClick={() => setGreenExtension(15)}
                >
                  +15s Full TSP
                </button>
              </div>
              <span className="control-caption">
                Upstream 150m transit loop grants green extension (max +15s) or safe red truncation (g_min = 15s).
              </span>
            </div>
          ) : (
            <div className="simulator-slider-card">
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-main)' }}>
                Reference Baseline Control Plan
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                Calibrated 4-phase fixed-time control (120s cycle, 35s arterial split). Evaluating nominal performance without dynamic intervention.
              </div>
            </div>
          )}

          {/* Slider 2: Demand Multiplier */}
          <div className="simulator-slider-card">
            <div className="slider-label-row">
              <span className="control-label">Peak Demand Multiplier</span>
              <span className="slider-value font-mono">{demandMultiplier.toFixed(2)}x ({(demandMultiplier * 2400).toFixed(0)} vph)</span>
            </div>
            <input
              type="range"
              min="0.8"
              max="1.5"
              step="0.05"
              value={demandMultiplier}
              onChange={(e) => setDemandMultiplier(Number(e.target.value))}
              className="control-slider"
              aria-label="Peak Demand Multiplier"
            />
            <div className="preset-pills-row">
              <button
                type="button"
                className={`preset-pill-btn ${demandMultiplier === 0.8 ? 'active' : ''}`}
                onClick={() => setDemandMultiplier(0.8)}
              >
                0.80x Off-Peak
              </button>
              <button
                type="button"
                className={`preset-pill-btn ${demandMultiplier === 1.0 ? 'active' : ''}`}
                onClick={() => setDemandMultiplier(1.0)}
              >
                1.00x Evening Peak
              </button>
              <button
                type="button"
                className={`preset-pill-btn ${demandMultiplier === 1.3 ? 'active' : ''}`}
                onClick={() => setDemandMultiplier(1.3)}
              >
                1.30x Severe Surge
              </button>
            </div>
          </div>

          <span className="control-caption">
            Seed {randomSeed} ensures pairwise baseline vs. intervention comparability across identical vehicle arrivals.
          </span>

          {error && (
            <div className="run-error-box" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={15} />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px', display: 'flex' }}
                aria-label="Dismiss error notification"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Recent Runs History Subpanel */}
          {recentRuns.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                  <History size={13} />
                  Recent Runs ({recentRuns.length})
                </span>
              </div>
              <div className="recent-runs-list" style={{ maxHeight: '168px', overflowY: 'auto' }}>
                {recentRuns.map((r, idx) => {
                  const isSelected = runResult?.runId === r.runId;
                  const delaySaved = r.deltas?.delay_saved_sec;
                  return (
                    <button
                      key={idx}
                      type="button"
                      className={`simulator-recent-row ${isSelected ? 'selected' : ''}`}
                      disabled={isRunning}
                      onClick={() => handleSelectRecentRun(r)}
                      title={r.runId ? `Select simulation run ${r.runId}` : 'Click to inspect comparative KPIs'}
                    >
                      <span className="mono-cell" style={{ fontSize: '11.5px', color: isSelected ? 'var(--color-primary)' : 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatScenarioRunId(r.runId, idx)}
                      </span>
                      <span className="analytics-meta-pill" style={{ height: '20px', fontSize: '10px', padding: '0 6px', width: '100%', justifyContent: 'center' }}>
                        {r.templateId || 'SCEN-INT-01'}
                      </span>
                      <span style={{
                        fontSize: '11px',
                        color: delaySaved !== undefined ? (delaySaved > 0 ? 'var(--color-success)' : delaySaved < 0 ? 'var(--color-danger)' : 'var(--text-muted)') : 'var(--color-success)',
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 600,
                        textAlign: 'right',
                        whiteSpace: 'nowrap'
                      }}>
                        {delaySaved !== undefined
                          ? (delaySaved > 0 ? `-${delaySaved}s delay` : delaySaved < 0 ? `+${Math.abs(delaySaved)}s delay` : 'Baseline')
                          : 'Completed'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Comparative KPI Evaluation */}
        <div className="analytics-card" style={{ gap: '10px' }}>
          <div className="analytics-card-header" style={{ marginBottom: 0 }}>
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <CheckCircle2 size={14} />
              </span>
              <span className="card-title">Comparative KPI Evaluation</span>
            </div>
            <span className="provenance-badge compact badge-simulation">SIMULATION RESULT</span>
          </div>

          {isRunning && (
            <ContextualLoadingBanner
              title="Executing Paired Baseline & Intervention Simulation"
              description={`Evaluating ${selectedTemplateId} under ${demandMultiplier.toFixed(2)}x demand multiplier with paired seed ${randomSeed}...`}
            />
          )}

          {runResult ? (
            <div className="results-content" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {/* Top Verdict Banner */}
              <div className="verdict-banner" style={{ padding: '10px 14px' }}>
                <div>
                  <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    EVALUATION VERDICT
                  </div>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: getVerdictColor(runResult.deltas.overall_verdict), marginTop: '2px' }}>
                    {runResult.deltas.overall_verdict.replace(/_/g, ' ')}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    RUN IDENTIFIER
                  </div>
                  <div
                    style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: '12.5px', color: 'var(--color-text)', marginTop: '2px' }}
                    title={runResult.runId}
                  >
                    {formatScenarioRunId(runResult.runId)} | Seed {runResult.randomSeed}
                  </div>
                </div>
              </div>

              {/* Side-by-Side KPI Comparison Table */}
              <div className="table-responsive analytics-table-frame">
                <table className="kpi-compare-table" style={{ marginTop: 0 }}>
                  <thead>
                    <tr>
                      <th>Key Metric</th>
                      <th>Baseline (SCEN-BASE-01)</th>
                      <th>Intervention ({runResult.templateId})</th>
                      <th>Delta Impact</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <div className="metric-row-name">Arterial Travel Time</div>
                        <div className="metric-row-sub">1.25 km Arterial EB Corridor</div>
                      </td>
                      <td className="mono-cell">
                        {runResult.baseline.kpis.average_travel_time_sec.toFixed(1)} s
                      </td>
                      <td className="mono-cell">
                        {runResult.intervention.kpis.average_travel_time_sec.toFixed(1)} s
                      </td>
                      <td>
                        {renderTravelTimeDelta(runResult.deltas)}
                      </td>
                    </tr>

                    <tr>
                      <td>
                        <div className="metric-row-name">Average Delay</div>
                        <div className="metric-row-sub">Per vehicle stopping delay at junctions</div>
                      </td>
                      <td className="mono-cell">
                        {runResult.baseline.kpis.average_delay_sec.toFixed(1)} s
                      </td>
                      <td className="mono-cell">
                        {runResult.intervention.kpis.average_delay_sec.toFixed(1)} s
                      </td>
                      <td>
                        {renderDelayDelta(runResult.deltas)}
                      </td>
                    </tr>

                    <tr>
                      <td>
                        <div className="metric-row-name">p95 Queue Length</div>
                        <div className="metric-row-sub">Arterial EB Approach (SEG-NR-EB-01)</div>
                      </td>
                      <td className="mono-cell">
                        {runResult.baseline.kpis.p95_queue_length_meters.toFixed(1)} m
                      </td>
                      <td className="mono-cell">
                        {runResult.intervention.kpis.p95_queue_length_meters.toFixed(1)} m
                      </td>
                      <td>
                        {renderQueueDelta(runResult.deltas)}
                      </td>
                    </tr>

                    <tr>
                      <td>
                        <div className="metric-row-name">Corridor Throughput</div>
                        <div className="metric-row-sub">Discharged vehicles / hour</div>
                      </td>
                      <td className="mono-cell">
                        {runResult.baseline.kpis.throughput_veh_per_hour.toFixed(0)} vph
                      </td>
                      <td className="mono-cell">
                        {runResult.intervention.kpis.throughput_veh_per_hour.toFixed(0)} vph
                      </td>
                      <td>
                        {renderThroughputDelta(runResult.deltas)}
                      </td>
                    </tr>

                    {typeof runResult.intervention.kpis.bus_average_delay_sec === 'number' && (
                      <tr>
                        <td>
                          <div className="metric-row-name">Public Transit Bus Delay</div>
                          <div className="metric-row-sub">Scheduled coaches across signalized approaches</div>
                        </td>
                        <td className="mono-cell">
                          {typeof runResult.baseline.kpis.bus_average_delay_sec === 'number'
                            ? `${runResult.baseline.kpis.bus_average_delay_sec.toFixed(1)} s`
                            : '--'}
                        </td>
                        <td className="mono-cell">
                          {runResult.intervention.kpis.bus_average_delay_sec.toFixed(1)} s
                        </td>
                        <td>
                          {typeof runResult.deltas.bus_delay_delta_pct === 'number' ? (() => {
                            const busSaved = runResult.deltas.bus_delay_saved_sec ?? 0;
                            const busPct = runResult.deltas.bus_delay_delta_pct;
                            if (busSaved > 0) {
                              return (
                                <span className="delta-badge delta-positive">
                                  <TrendingDown size={14} />
                                  {busPct.toFixed(1)}% ({busSaved.toFixed(1)}s saved)
                                </span>
                              );
                            }
                            if (busSaved < 0) {
                              return (
                                <span className="delta-badge delta-negative">
                                  <TrendingUp size={14} />
                                  +{Math.abs(busPct).toFixed(1)}% (+{Math.abs(busSaved).toFixed(1)}s added)
                                </span>
                              );
                            }
                            return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
                          })() : (
                            <span className="delta-badge delta-neutral">Transit Feed</span>
                          )}
                        </td>
                      </tr>
                    )}

                    {typeof runResult.intervention.kpis.total_person_delay_hours === 'number' && (
                      <tr>
                        <td>
                          <div className="metric-row-name">Corridor Person-Delay</div>
                          <div className="metric-row-sub">Occupancy-weighted delay (O_bus=42, O_car=1.3, O_2w=1.1)</div>
                        </td>
                        <td className="mono-cell">
                          {typeof runResult.baseline.kpis.total_person_delay_hours === 'number'
                            ? `${runResult.baseline.kpis.total_person_delay_hours.toFixed(1)} hrs`
                            : '--'}
                        </td>
                        <td className="mono-cell">
                          {runResult.intervention.kpis.total_person_delay_hours.toFixed(1)} hrs
                        </td>
                        <td>
                          {typeof runResult.deltas.person_delay_delta_pct === 'number' ? (() => {
                            const personSaved = runResult.deltas.person_delay_saved_hours ?? 0;
                            const personPct = runResult.deltas.person_delay_delta_pct;
                            if (personSaved > 0) {
                              return (
                                <span className="delta-badge delta-positive">
                                  <TrendingDown size={14} />
                                  {personPct.toFixed(1)}% ({personSaved.toFixed(1)}h saved)
                                </span>
                              );
                            }
                            if (personSaved < 0) {
                              return (
                                <span className="delta-badge delta-negative">
                                  <TrendingUp size={14} />
                                  +{Math.abs(personPct).toFixed(1)}% (+{Math.abs(personSaved).toFixed(1)}h added)
                                </span>
                              );
                            }
                            return <span className="delta-badge delta-neutral">0.0% (baseline)</span>;
                          })() : (
                            <span className="delta-badge delta-neutral">Occupancy Weighted</span>
                          )}
                        </td>
                      </tr>
                    )}

                    {typeof runResult.intervention.kpis.transit_punctuality_score === 'number' && (
                      <tr>
                        <td>
                          <div className="metric-row-name">Transit Punctuality Score</div>
                          <div className="metric-row-sub">On-schedule bus adherence within TSP priority corridor</div>
                        </td>
                        <td className="mono-cell">
                          {typeof runResult.baseline.kpis.transit_punctuality_score === 'number'
                            ? `${(runResult.baseline.kpis.transit_punctuality_score * 100).toFixed(1)}%`
                            : '--'}
                        </td>
                        <td className="mono-cell">
                          {(runResult.intervention.kpis.transit_punctuality_score * 100).toFixed(1)}%
                        </td>
                        <td>
                          <span className="delta-badge delta-positive">
                            Schedule Adherence
                          </span>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Advisory Proposal Flow + Run Footer Combined */}
              {advisorySuccess ? (
                <div className="advisory-success-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', flex: 1 }}>
                    <Check size={16} color="var(--color-success)" style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div>
                      <strong>Intervention Advisory Registered: </strong>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{advisorySuccess.recommendationId}</span>
                      <p style={{ margin: '4px 0 0 0', fontSize: '11px', color: 'var(--text-secondary)' }}>
                        Logged to audit trail. Queued in Advisory Center for operator authorization. Zero external actuation performed.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAdvisorySuccess(null)}
                    style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px', display: 'flex' }}
                    aria-label="Dismiss advisory confirmation"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : !showProposeModal ? (
                <div className="run-metadata-footer" style={{ marginTop: 0, paddingTop: '10px', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <span title={runResult.runId}>
                      <span className="text-muted">Run ID: </span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{formatScenarioRunId(runResult.runId)}</span>
                    </span>
                    <span>
                      <span className="text-muted">Executed: </span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>
                        {new Date(runResult.executedAt).toLocaleTimeString()}
                      </span>
                    </span>
                  </div>
                  {runResult.templateId === 'SCEN-BASE-01' ? (
                    <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                      Baseline reference runs (SCEN-BASE-01) have zero intervention deltas and cannot be proposed as advisories.
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="analytics-action-btn"
                      style={{ height: '30px', padding: '0 12px', fontSize: '12px' }}
                      onClick={() => setShowProposeModal(true)}
                    >
                      <FilePlus2 size={13} />
                      <span>Propose Advisory Intervention</span>
                      <ArrowRight size={13} />
                    </button>
                  )}
                </div>
              ) : (
                <div className="propose-panel">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--color-primary)' }}>
                      <ShieldAlert size={15} />
                      Propose Operational Intervention ({formatScenarioRunId(runResult.runId)})
                    </span>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Advisory Review Queue
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) minmax(220px, 1.5fr)', gap: '10px' }}>
                    <div>
                      <label htmlFor="reviewer-name-input" style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Authorized Reviewer Identity
                      </label>
                      <input
                        id="reviewer-name-input"
                        aria-label="Authorized Reviewer Name or Identity"
                        type="text"
                        className="control-input"
                        value={reviewerName}
                        onChange={(e) => setReviewerName(e.target.value)}
                        placeholder="e.g. Traffic Cell Officer"
                        style={{ width: '100%', fontSize: '12px', height: '32px' }}
                      />
                    </div>
                    <div>
                      <label htmlFor="proposal-notes-textarea" style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Operational Justification Notes
                      </label>
                      <input
                        id="proposal-notes-textarea"
                        aria-label="Operational Justification Notes"
                        type="text"
                        className="control-input"
                        value={proposalNotes}
                        onChange={(e) => setProposalNotes(e.target.value)}
                        placeholder="e.g. Validated against peak queue spillback telemetry."
                        style={{ width: '100%', fontSize: '12px', height: '32px' }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', paddingTop: '4px' }}>
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Non-actuating advisory only. Physical controllers are not actuated.
                    </span>
                    <div className="propose-actions-row">
                      <button
                        type="button"
                        className="btn-sim-secondary"
                        onClick={() => setShowProposeModal(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn-sim-primary"
                        onClick={handleProposeAdvisory}
                        disabled={isSubmittingAdvisory}
                      >
                        {isSubmittingAdvisory ? 'Submitting...' : 'Submit to Advisory Center'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : isRunning ? (
            <div
              role="status"
              aria-live="polite"
              aria-busy="true"
              aria-label="Running microscopic simulation comparison"
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div className="table-responsive analytics-table-frame">
                <table className="kpi-compare-table">
                  <thead>
                    <tr>
                      <th>Corridor Mobility KPI</th>
                      <th>Baseline</th>
                      <th>Intervention</th>
                      <th>Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    <SkeletonTableRows rows={5} columns={4} />
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div className="simulator-baseline-box">
                <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                  Reference Comparison Baseline (SCEN-BASE-01)
                </div>
                <div className="simulator-baseline-grid">
                  <div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Fixed Signal Cycle</div>
                    <div className="font-mono" style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text)', marginTop: '2px' }}>
                      120s / 35s Split
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Queued Demand</div>
                    <div className="font-mono" style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text)', marginTop: '2px' }}>
                      {(demandMultiplier * 2400).toFixed(0)} vph ({demandMultiplier.toFixed(2)}x)
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Pairwise Control</div>
                    <div className="font-mono" style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text)', marginTop: '2px' }}>
                      Seed {randomSeed} | {selectedTemplateId}
                    </div>
                  </div>
                </div>
              </div>

              <div className="simulator-readiness-box">
                <Cpu size={30} color="var(--text-muted)" />
                <div style={{ fontWeight: 600, fontSize: '14px', color: 'var(--color-text)' }}>
                  Ready to Simulate Mobility Intervention
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', maxWidth: '420px', lineHeight: 1.5 }}>
                  Adjust parameters on the left or choose a template in the transport bar above, then click <strong>Execute Simulation</strong>.
                </div>
              </div>
            </div>
          )}

          <div className="analytics-notice-box" style={{ marginTop: 0 }}>
            <HelpCircle size={14} className="text-muted" />
            <span>
              <strong>Scientific Notice:</strong> Simulated performance reflects microscopic car-following behavior within the calibrated corridor network model. Real-world commuter route diversion and driver non-compliance are not fully captured.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
