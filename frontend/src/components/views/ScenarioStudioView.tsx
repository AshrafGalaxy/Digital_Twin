import React, { useState, useEffect } from 'react';
import {
  Sliders,
  Play,
  CheckCircle2,
  AlertTriangle,
  TrendingDown,
  TrendingUp,
  Cpu,
  Info,
  History,
  HelpCircle,
  Sparkles,
  RefreshCw,
  Check,
  ShieldAlert,
  ArrowRight,
  X
} from 'lucide-react';
import { ScenarioTemplate, ScenarioRunResult } from '../../types/twin';
import {
  fetchScenarioTemplates,
  runScenario,
  fetchRecentScenarioRuns,
  proposeAdvisoryFromScenarioRun
} from '../../services/api';

export const ScenarioStudioView: React.FC = () => {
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
    fetchScenarioTemplates()
      .then(setTemplates)
      .catch(err => console.error('Failed loading templates', err));

    fetchRecentScenarioRuns()
      .then(setRecentRuns)
      .catch(err => console.error('Failed loading recent runs', err));

    // Prefill reviewer name if authenticated municipal officer session exists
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
      if (tmpl.defaultParameters.greenExtensionSec !== undefined) {
        setGreenExtension(Number(tmpl.defaultParameters.greenExtensionSec));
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
      if (run.parameters.greenExtensionSec !== undefined) {
        setGreenExtension(Number(run.parameters.greenExtensionSec));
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
    try {
      const maxAllowedGreen = selectedTemplateId === 'SCEN-TSP-01' ? 15 : 25;
      const safeGreen = Math.max(5, Math.min(maxAllowedGreen, greenExtension || 15));
      const safeOffset = Math.max(5, Math.min(90, coordinationOffset || 35));
      const safeDemand = Math.max(0.5, Math.min(2.0, demandMultiplier || 1.0));
      const safeSeed = Math.max(1, Math.min(999999, parseInt(String(randomSeed), 10) || 42));

      const result = await runScenario({
        templateId: selectedTemplateId,
        greenExtensionSec: safeGreen,
        coordinationOffsetSec: safeOffset,
        demandMultiplier: safeDemand,
        randomSeed: safeSeed
      });
      setRunResult(result);
      fetchRecentScenarioRuns().then(setRecentRuns).catch(() => null);
    } catch (err: any) {
      setError(err.message || 'Failed to complete simulation run. Please verify SUMO server connection.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleProposeAdvisory = async () => {
    if (!runResult) return;
    setIsSubmittingAdvisory(true);
    try {
      const res = await proposeAdvisoryFromScenarioRun(
        runResult.runId,
        reviewerName,
        proposalNotes
      );
      setAdvisorySuccess(res);
      setShowProposeModal(false);
    } catch (err: any) {
      setError(err.message || 'Failed to submit advisory recommendation');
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

  return (
    <div className="view-container scenario-studio-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Scenario Studio: Microscopic Simulation Sandbox</h1>
          <p className="view-subtitle">
            Controlled baseline vs. intervention simulation on arterial corridor intersections using calibrated SUMO kinematics.
          </p>
        </div>
        <div className="view-header-badges">
          <span className="provenance-badge badge-simulation">SIMULATION ONLY</span>
          <span className="provenance-badge badge-live">SUMO / TRACI PHYSICS</span>
        </div>
      </div>

      {/* Mandatory Advisory Notice Banner */}
      <div className="integrity-caveat-banner">
        <Info size={18} style={{ flexShrink: 0, color: 'var(--color-primary)' }} />
        <div>
          <strong>Advisory Decision Support Notice:</strong> All simulation models are mathematical approximations executed under calibrated arterial conditions. Outputs are strictly non-binding evidence and do not actuate physical traffic controllers or signals.
        </div>
      </div>

      {/* Main Grid: Controls + Comparative Results */}
      <div className="analytics-grid-two-col">
        {/* Left Column: Intervention Configuration Sandbox */}
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Sliders size={18} color="var(--color-primary)" />
              <span className="card-title">Intervention Configuration Sandbox</span>
            </div>
            <span className="text-muted" style={{ fontSize: '12px' }}>Predefined Safe Parameters</span>
          </div>

          {/* Template Selector */}
          <div className="control-group" style={{ marginBottom: '16px' }}>
            <label className="control-label" htmlFor="template-selector">Approved Intervention Template</label>
            <select
              id="template-selector"
              aria-label="Approved Intervention Template"
              className="control-select"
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
            {selectedTemplate && (
              <div className="template-desc" style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {selectedTemplate.description}
              </div>
            )}
          </div>

          {/* Dynamic Control depending on template */}
          {selectedTemplateId === 'SCEN-INT-01' ? (
            <div className="control-group" style={{ marginBottom: '16px' }}>
              <div className="slider-label-row">
                <span className="control-label">Arterial EB Green Extension</span>
                <span className="slider-value font-mono">+{greenExtension}s ({35 + greenExtension}s Green Split)</span>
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
            <div className="control-group" style={{ marginBottom: '16px' }}>
              <div className="slider-label-row">
                <span className="control-label">Arterial Progression Offset (Chowk 01 ↔ Chowk 02)</span>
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
            <div className="control-group" style={{ marginBottom: '16px' }}>
              <div className="slider-label-row">
                <span className="control-label">Max TSP Green Extension Cap</span>
                <span className="slider-value font-mono">+{Math.min(15, greenExtension)}s TSP Window</span>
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
              <span className="control-caption" style={{ display: 'block', marginTop: '6px' }}>
                Upstream 150m transit loop detection grants green extension (max +15s) or safe red truncation (g_min = 15s).
              </span>
            </div>
          ) : (
            <div className="control-group" style={{ marginBottom: '16px', padding: '12px 14px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-main)', marginBottom: '4px' }}>
                Reference Baseline Control Plan
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                Calibrated 4-phase fixed-time control (120s cycle, 35s arterial split). Evaluating nominal performance without dynamic signal intervention.
              </div>
            </div>
          )}

          {/* Slider 2: Demand Multiplier */}
          <div className="control-group" style={{ marginBottom: '16px' }}>
            <div className="slider-label-row">
              <span className="control-label">Peak Demand Multiplier</span>
              <span className="slider-value font-mono">{demandMultiplier.toFixed(2)}x ({(demandMultiplier * 2400).toFixed(0)} veh/hr)</span>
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

          {/* Random Seed */}
          <div className="control-group" style={{ marginBottom: '20px' }}>
            <div className="slider-label-row">
              <span className="control-label">Random Seed (Pairwise Reproducibility)</span>
              <span className="slider-value font-mono">Seed: {randomSeed}</span>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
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
                className="control-input"
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="preset-pill-btn"
                style={{ padding: '0 12px', display: 'flex', alignItems: 'center', gap: '4px' }}
                onClick={() => setRandomSeed(Math.floor(Math.random() * 900) + 100)}
                title="Randomize Seed"
              >
                <RefreshCw size={13} />
                <span>Random</span>
              </button>
            </div>
            <span className="control-caption" style={{ display: 'block', marginTop: '6px' }}>
              Identical seeds ensure pairwise mathematical comparability between baseline and intervention.
            </span>
          </div>

          {/* Run Button */}
          <button
            className="run-scenario-btn"
            onClick={handleRunSimulation}
            disabled={isRunning}
            style={{ width: '100%' }}
          >
            {isRunning ? (
              <>
                <span className="btn-spinner" />
                <span>Simulating Corridor Micro-flows...</span>
              </>
            ) : (
              <>
                <Play size={16} />
                <span>Execute Comparative SUMO Simulation</span>
              </>
            )}
          </button>

          {error && (
            <div className="run-error-box" style={{ marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={16} />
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
            <div style={{ marginTop: '24px', borderTop: '1px solid var(--border-color)', paddingTop: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '10px' }}>
                <History size={14} className="text-muted" />
                <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                  Audit Trail of Recent Runs ({recentRuns.length})
                </span>
              </div>
              <div className="recent-runs-list" style={{ maxHeight: '150px', overflowY: 'auto' }}>
                {recentRuns.map((r, idx) => {
                  const isSelected = runResult?.runId === r.runId;
                  const delaySaved = r.deltas?.delay_saved_sec;
                  return (
                    <button
                      key={idx}
                      type="button"
                      className="recent-run-item"
                      onClick={() => handleSelectRecentRun(r)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '7px 10px',
                        background: isSelected ? 'rgba(47, 129, 247, 0.16)' : 'transparent',
                        border: 'none',
                        borderBottom: '1px solid rgba(255,255,255,0.05)',
                        borderLeft: isSelected ? '3px solid #2F81F7' : '3px solid transparent',
                        borderRadius: 'var(--radius-sm, 4px)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        transition: 'all 0.15s ease'
                      }}
                      title="Click to view comparative simulation KPIs"
                    >
                      <span className="mono-cell" style={{ fontSize: '11px', color: isSelected ? '#58A6FF' : 'var(--text-main)' }}>
                        {r.runId ? r.runId.split(':').pop() : `RUN-${idx + 1}`}
                      </span>
                      <span className="provenance-badge badge-simulation" style={{ fontSize: '10px' }}>
                        {r.templateId || 'SCEN-INT-01'}
                      </span>
                      <span style={{
                        fontSize: '11px',
                        color: delaySaved !== undefined ? (delaySaved > 0 ? '#34D399' : delaySaved < 0 ? '#F87171' : 'var(--text-muted)') : '#34D399',
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 600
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
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckCircle2 size={18} color="#10B981" />
              <span className="card-title">Comparative KPI Evaluation</span>
            </div>
            <span className="provenance-badge badge-simulation">SIMULATION RESULT</span>
          </div>

          {runResult ? (
            <div className="results-content">
              {/* Top Verdict Banner */}
              <div className="verdict-banner">
                <div>
                  <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    EVALUATION VERDICT
                  </div>
                  <div style={{ fontSize: '16px', fontWeight: 700, color: getVerdictColor(runResult.deltas.overall_verdict), marginTop: '2px' }}>
                    {runResult.deltas.overall_verdict.replace(/_/g, ' ')}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    SEED / NETWORK
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: '13px', color: 'var(--text-main)', marginTop: '2px' }}>
                    {runResult.randomSeed} • v1.0
                  </div>
                </div>
              </div>

              {/* Side-by-Side KPI Cards Table */}
              <table className="kpi-compare-table">
                <thead>
                  <tr>
                    <th>Key Metric</th>
                    <th>Baseline (SCEN-BASE-01)</th>
                    <th>Intervention ({runResult.templateId})</th>
                    <th>Delta Impact</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Average Travel Time */}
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

                  {/* Average Delay */}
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

                  {/* 95th Percentile Queue Length */}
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

                  {/* Corridor Throughput */}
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
                        <div className="metric-row-sub">Scheduled PMPML coaches across signalized approaches</div>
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
                        {typeof runResult.deltas.bus_delay_delta_pct === 'number' ? (
                          <span className={`delta-badge ${runResult.deltas.bus_delay_delta_pct < 0 ? 'delta-positive' : 'delta-neutral'}`}>
                            {runResult.deltas.bus_delay_delta_pct < 0 ? <TrendingDown size={14} /> : <TrendingUp size={14} />}
                            {runResult.deltas.bus_delay_delta_pct.toFixed(1)}% ({Math.abs(runResult.deltas.bus_delay_saved_sec ?? 0).toFixed(1)}s saved)
                          </span>
                        ) : (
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
                        {typeof runResult.deltas.person_delay_delta_pct === 'number' ? (
                          <span className={`delta-badge ${runResult.deltas.person_delay_delta_pct < 0 ? 'delta-positive' : 'delta-neutral'}`}>
                            {runResult.deltas.person_delay_delta_pct < 0 ? <TrendingDown size={14} /> : <TrendingUp size={14} />}
                            {runResult.deltas.person_delay_delta_pct.toFixed(1)}% ({Math.abs(runResult.deltas.person_delay_saved_hours ?? 0).toFixed(1)}h saved)
                          </span>
                        ) : (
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

              {/* Advisory Proposal Flow */}
              <div style={{ marginTop: '20px' }}>
                {advisorySuccess ? (
                  <div className="advisory-success-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', flex: 1 }}>
                      <Check size={18} color="#34D399" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <div>
                        <strong>Intervention Advisory Registered: </strong>
                        <span style={{ fontFamily: 'var(--font-mono)' }}>{advisorySuccess.recommendationId}</span>
                        <p style={{ margin: '4px 0 0 0', fontSize: '11px', color: 'var(--text-secondary)' }}>
                          Logged to audit trail. Queued in Advisory Center for municipal officer authorization. Zero external actuation performed.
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
                  <button
                    type="button"
                    className="propose-advisory-btn"
                    style={{ width: '100%' }}
                    onClick={() => setShowProposeModal(true)}
                  >
                    <Sparkles size={15} />
                    <span>Propose Advisory Intervention from this Simulation</span>
                    <ArrowRight size={14} />
                  </button>
                ) : (
                  <div style={{
                    background: 'rgba(47, 129, 247, 0.08)',
                    border: '1px solid rgba(47, 129, 247, 0.3)',
                    borderRadius: 'var(--radius-md)',
                    padding: '16px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                      <ShieldAlert size={18} color="#2F81F7" />
                      <span style={{ fontSize: '13px', fontWeight: 700, color: '#58A6FF' }}>
                        Propose Operational Intervention to Municipal Advisory Center
                      </span>
                    </div>

                    <div style={{ marginBottom: '12px' }}>
                      <label htmlFor="reviewer-name-input" style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Authorized Reviewer Name / Identity
                      </label>
                      <input
                        id="reviewer-name-input"
                        aria-label="Authorized Reviewer Name or Identity"
                        type="text"
                        className="control-input"
                        value={reviewerName}
                        onChange={(e) => setReviewerName(e.target.value)}
                        placeholder="e.g. Traffic Cell Officer"
                        style={{ width: '100%', fontSize: '12px' }}
                      />
                    </div>

                    <div style={{ marginBottom: '12px' }}>
                      <label htmlFor="proposal-notes-textarea" style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Operational Justification Notes
                      </label>
                      <textarea
                        id="proposal-notes-textarea"
                        aria-label="Operational Justification Notes"
                        className="control-input"
                        value={proposalNotes}
                        onChange={(e) => setProposalNotes(e.target.value)}
                        placeholder="e.g. Validated against 18:30 queue spillback telemetry. Delay reduction confirmed."
                        rows={2}
                        style={{ width: '100%', fontSize: '12px', resize: 'vertical' }}
                      />
                    </div>

                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '14px', lineHeight: 1.4 }}>
                      <strong>Strict Non-Actuation Invariant:</strong> Platform recommendations are advisory decision-support only. Physical traffic controllers are not actuated.
                    </div>

                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        className="run-scenario-btn"
                        style={{ flex: 1, padding: '8px 14px', fontSize: '12px', background: 'var(--color-primary)', color: '#FFFFFF' }}
                        onClick={handleProposeAdvisory}
                        disabled={isSubmittingAdvisory}
                      >
                        {isSubmittingAdvisory ? 'Submitting Advisory...' : 'Submit to Advisory Center'}
                      </button>
                      <button
                        type="button"
                        className="preset-pill-btn"
                        style={{ padding: '8px 14px', borderRadius: 'var(--radius-md)' }}
                        onClick={() => setShowProposeModal(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Run Metadata Footer */}
              <div className="run-metadata-footer">
                <div>
                  <span className="text-muted">Run ID: </span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{runResult.runId}</span>
                </div>
                <div>
                  <span className="text-muted">Executed At: </span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>
                    {new Date(runResult.executedAt).toLocaleTimeString()}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="empty-results-box" style={{ padding: '48px 24px' }}>
              <Cpu size={42} color="var(--text-muted)" />
              <p style={{ marginTop: 'var(--space-3)', fontWeight: 600, fontSize: '15px' }}>
                Ready to Simulate Mobility Intervention
              </p>
              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-secondary)', maxWidth: '380px', marginTop: 'var(--space-1)', lineHeight: 1.5 }}>
                Configure parameters on the left panel, then click <strong>Execute Comparative SUMO Simulation</strong>.
              </p>
            </div>
          )}

          <div className="analytics-notice-box" style={{ marginTop: '16px' }}>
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
