import React, { useEffect, useState, useRef } from 'react';
import {
  TrendingUp,
  Zap,
  AlertTriangle,
  CheckCircle,
  HelpCircle,
  Clock,
  ShieldAlert
} from 'lucide-react';
import { TrafficForecast, EnergyForecast, ConformalIntervalsPayload, ConformalInterval } from '../types/twin';
import { fetchTrafficForecast, fetchEnergyForecast } from '../services/api';
import { SkeletonBlock } from './common/Skeleton';

interface ConformalCalibrationBoxProps {
  conformalIntervals?: ConformalIntervalsPayload;
  unit: string;
  decimals: number;
}

const ConformalCalibrationBox: React.FC<ConformalCalibrationBoxProps> = ({
  conformalIntervals,
  unit,
  decimals,
}) => {
  if (!conformalIntervals) {
    return null;
  }

  if (!conformalIntervals.available) {
    return (
      <div className="forecast-conformal-box">
        <div className="conformal-header">
          <span className="conformal-badge">CONFORMAL CALIBRATION</span>
          <span className="conformal-target">Unavailable</span>
        </div>
        <div className="conformal-margin">
          {conformalIntervals.reason || 'Model artifact lacks holdout conformal calibration data.'}
        </div>
      </div>
    );
  }

  const levels: Array<{ label: string; band: ConformalInterval | null }> = [
    { label: '80% Marginal', band: conformalIntervals.interval80 },
    { label: '90% Marginal', band: conformalIntervals.interval90 },
  ];

  return (
    <div className="forecast-conformal-box">
      <div className="conformal-header">
        <span className="conformal-badge">CONFORMAL CALIBRATION</span>
        <span className="conformal-target">Marginal Test Coverage</span>
      </div>
      {levels.map(({ label, band }) => {
        if (!band) {
          return null;
        }
        const lowerText = typeof band.lower === 'number' ? band.lower.toFixed(decimals) : '--';
        const upperText = typeof band.upper === 'number' ? band.upper.toFixed(decimals) : '--';
        const marginText = typeof band.margin === 'number' ? `+/-${band.margin.toFixed(decimals)} ${unit}` : '';
        const covPct = typeof band.empiricalTestCoverage === 'number'
          ? `${(band.empiricalTestCoverage * 100).toFixed(1)}% holdout test coverage`
          : 'holdout coverage unrecorded';
        return (
          <div key={label} className="conformal-range">
            <span className="conformal-margin">{label}: </span>
            [{lowerText} - {upperText} {unit}]
            <span className="conformal-margin">
              {' '}({marginText ? `${marginText}, ` : ''}{covPct})
            </span>
          </div>
        );
      })}
      <div className="conformal-margin" style={{ fontSize: '11px', marginTop: '2px' }}>
        Calibrated on validation residuals ({conformalIntervals.calibrationSamples ?? 0} val / {conformalIntervals.testSamples ?? 0} test); marginal empirical rate, not a per-step guarantee.
      </div>
    </div>
  );
};

interface ForecastPanelProps {
  entityType: 'RoadSegment' | 'Building';
  entityId: string;
  currentValue?: number;
  contractDemandKw?: number;
}

export const ForecastPanel: React.FC<ForecastPanelProps> = ({
  entityType,
  entityId,
  currentValue,
  contractDemandKw
}) => {
  const [trafficForecast, setTrafficForecast] = useState<TrafficForecast | null>(null);
  const [energyForecast, setEnergyForecast] = useState<EnergyForecast | null>(null);
  const [selectedHorizon, setSelectedHorizon] = useState<15 | 30 | 60>(15);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);
  const [isPulsing, setIsPulsing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const prevEntityIdRef = useRef<string>(entityId);
  const prevPredictedRef = useRef<number | null>(null);

  useEffect(() => {
    let isSubscribed = true;

    // Reset initial loading only if the selected entity changed
    if (prevEntityIdRef.current !== entityId) {
      prevEntityIdRef.current = entityId;
      prevPredictedRef.current = null;
      setIsInitialLoading(true);
      setTrafficForecast(null);
      setEnergyForecast(null);
    }
    setError(null);

    const needsImmediateFetch =
      (!trafficForecast && !energyForecast) || prevEntityIdRef.current !== entityId;

    const runFetch = () => {
      if (entityType === 'RoadSegment') {
        fetchTrafficForecast(entityId, currentValue, selectedHorizon)
          .then((data) => {
            if (!isSubscribed) return;
            setTrafficForecast(data);
            if (prevPredictedRef.current !== null && prevPredictedRef.current !== data.predictedValue) {
              setIsPulsing(true);
              setTimeout(() => setIsPulsing(false), 700);
            }
            prevPredictedRef.current = data.predictedValue;
          })
          .catch((err) => {
            if (isSubscribed) setError(err.message || 'Failed loading traffic forecast');
          })
          .finally(() => {
            if (isSubscribed) setIsInitialLoading(false);
          });
      } else if (entityType === 'Building') {
        fetchEnergyForecast(entityId, currentValue)
          .then((data) => {
            if (!isSubscribed) return;
            setEnergyForecast(data);
            if (prevPredictedRef.current !== null && prevPredictedRef.current !== data.predictedValue) {
              setIsPulsing(true);
              setTimeout(() => setIsPulsing(false), 700);
            }
            prevPredictedRef.current = data.predictedValue;
          })
          .catch((err) => {
            if (isSubscribed) setError(err.message || 'Failed loading energy forecast');
          })
          .finally(() => {
            if (isSubscribed) setIsInitialLoading(false);
          });
      }
    };

    const debounceTimer = needsImmediateFetch
      ? undefined
      : setTimeout(runFetch, 250);
    if (needsImmediateFetch) {
      runFetch();
    }

    return () => {
      isSubscribed = false;
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [entityType, entityId, currentValue, selectedHorizon]);

  if (isInitialLoading && !trafficForecast && !energyForecast) {
    return (
      <div
        className="forecast-container forecast-panel-loading"
        role="status"
        aria-live="polite"
        aria-busy="true"
        aria-label="Loading predictive inference"
      >
        <div className="forecast-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <TrendingUp size={16} color="#2DD4BF" />
            <span className="forecast-title">
              {entityType === 'RoadSegment' ? `${selectedHorizon}-Min Speed Forecast` : '60-Min Load Forecast'}
            </span>
          </div>
          <span className="provenance-badge badge-predicted">PREDICTED</span>
        </div>
        <div className="forecast-hero-card">
          <div className="forecast-metric-row">
            <div>
              <div className="forecast-label">
                {entityType === 'RoadSegment' ? `Projected Speed (t + ${selectedHorizon}m)` : 'Projected Load (t + 60m)'}
              </div>
              <div style={{ marginTop: '4px' }}>
                <SkeletonBlock width="110px" height="28px" radius="4px" />
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="forecast-label">Quantile Band (p10 - p90)</div>
              <div style={{ marginTop: '4px', display: 'flex', justifyContent: 'flex-end' }}>
                <SkeletonBlock width="124px" height="18px" radius="4px" />
              </div>
            </div>
          </div>
          <div className="forecast-sub-meta">
            <SkeletonBlock width="140px" height="12px" radius="4px" />
            <SkeletonBlock width="108px" height="12px" radius="4px" />
          </div>
        </div>
      </div>
    );
  }

  if (error && !trafficForecast && !energyForecast) {
    return (
      <div className="forecast-error-box">
        <AlertTriangle size={14} />
        <span>{error}</span>
      </div>
    );
  }

  // Road Segment Traffic Speed Forecast View
  if (entityType === 'RoadSegment' && trafficForecast) {
    const delta = currentValue !== undefined
      ? trafficForecast.predictedValue - currentValue
      : 0;

    return (
      <div className="forecast-container">
        {/* Header */}
        <div className="forecast-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <TrendingUp size={16} color="#2DD4BF" />
            <span className="forecast-title">{selectedHorizon}-Min Speed Forecast</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <div role="group" aria-label="Speed forecast horizon" style={{ display: 'inline-flex', borderRadius: 4, border: '1px solid var(--border-color)', overflow: 'hidden' }}>
              {([15, 30, 60] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setSelectedHorizon(h)}
                  style={{
                    padding: '2px 7px',
                    fontSize: '11px',
                    fontWeight: 600,
                    border: 'none',
                    cursor: 'pointer',
                    background: selectedHorizon === h ? 'var(--color-primary)' : 'var(--bg-surface)',
                    color: selectedHorizon === h ? '#FFFFFF' : 'var(--text-muted)'
                  }}
                >
                  {h}m
                </button>
              ))}
            </div>
            <span className="provenance-badge badge-predicted">PREDICTED</span>
          </div>
        </div>

        {/* Prediction Hero Card */}
        <div className="forecast-hero-card">
          <div className="forecast-metric-row">
            <div>
              <div className="forecast-label">Projected Speed (t + {selectedHorizon}m)</div>
              <div className={`forecast-main-val ${isPulsing ? 'metric-pulse' : ''}`}>
                {typeof trafficForecast.predictedValue === 'number' ? trafficForecast.predictedValue.toFixed(1) : '--'}
                <span className="forecast-unit"> km/h</span>
              </div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div
                className="forecast-label"
                title="Uncalibrated p10-p90 quantile regression bounds; see Conformal Calibration below for validation-calibrated marginal intervals."
              >
                Quantile Band (p10 - p90)
              </div>
              <div className="forecast-interval-val">
                [{typeof trafficForecast.confidenceLower === 'number' ? trafficForecast.confidenceLower.toFixed(1) : '--'} - {typeof trafficForecast.confidenceUpper === 'number' ? trafficForecast.confidenceUpper.toFixed(1) : '--'}]
                <span className="forecast-unit"> km/h</span>
              </div>
            </div>
          </div>

          <div className="forecast-sub-meta">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Clock size={12} /> Target: {trafficForecast.targetTimestamp ? new Date(trafficForecast.targetTimestamp).toLocaleTimeString() : '--:--'}
            </span>
            {currentValue !== undefined && typeof delta === 'number' && (
              <span className={`forecast-delta ${delta >= 0 ? 'text-positive' : 'text-negative'}`}>
                {delta >= 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1)} km/h vs. current
              </span>
            )}
          </div>
        </div>

        {/* Conformal Prediction Uncertainty Calibration */}
        <ConformalCalibrationBox
          conformalIntervals={trafficForecast.conformalIntervals}
          unit="km/h"
          decimals={1}
        />

        {/* TreeSHAP Local Feature Explainability */}
        {trafficForecast.explanation?.topContributors && trafficForecast.explanation.topContributors.length > 0 && (
          <div className="forecast-explanation-box">
            <div className="explanation-header">
              <span className="explanation-title">Local Feature Attributions (TreeSHAP)</span>
              <span className="explanation-subtitle font-mono">Top contributors</span>
            </div>
            <div className="explanation-chips">
              {trafficForecast.explanation.topContributors.map((c, i) => (
                <div key={i} className={`explanation-chip ${c.contribution >= 0 ? 'contrib-pos' : 'contrib-neg'}`}>
                  <div className="chip-left">
                    <span className="chip-indicator" />
                    <span className="chip-name">{c.displayName}</span>
                  </div>
                  <span className="chip-val font-mono">{c.contribution >= 0 ? `+${c.contribution.toFixed(1)}` : c.contribution.toFixed(1)} km/h</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Baseline vs Model Comparison */}
        {trafficForecast.baselineComparison && (trafficForecast.baselineComparison.persistenceMae != null || trafficForecast.baselineComparison.modelTestMae != null) && (
          <div className="forecast-baseline-box">
            <div className="baseline-header">
              <CheckCircle size={12} color="#10B981" />
              <span>Model vs. Baseline Evaluation</span>
            </div>
            <div className="baseline-grid">
              <div className="baseline-item">
                <span className="baseline-label">Persistence MAE</span>
                <span className="baseline-val">{trafficForecast.baselineComparison.persistenceMae != null ? `${trafficForecast.baselineComparison.persistenceMae} km/h` : '--'}</span>
              </div>
              <div className="baseline-item">
                <span className="baseline-label">XGBoost MAE</span>
                <span className="baseline-val">{trafficForecast.baselineComparison.modelTestMae != null ? `${trafficForecast.baselineComparison.modelTestMae} km/h` : '--'}</span>
              </div>
              <div className="baseline-item">
                <span className="baseline-label">Accuracy Gain</span>
                <span className="baseline-gain">{trafficForecast.baselineComparison.accuracyGainPct != null ? `+${trafficForecast.baselineComparison.accuracyGainPct}%` : '--'}</span>
              </div>
            </div>
          </div>
        )}

        {/* Model Version & Locality Caveat */}
        <div className="forecast-footer-info">
          <div className="model-tag">
            <span>Model: </span>
            <code>{trafficForecast.modelVersion || 'traffic-xgb-v1'}</code>
          </div>
          <div className="locality-caveat">
            <HelpCircle size={12} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{trafficForecast.localityNotice || 'Operational arterial corridor calibration model'}</span>
          </div>
        </div>
      </div>
    );
  }

  // Commercial Building Energy Demand Forecast View
  if (entityType === 'Building' && energyForecast) {
    return (
      <div className="forecast-container">
        {/* Header */}
        <div className="forecast-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Zap size={16} color="#FBBF24" />
            <span className="forecast-title">60-Min Demand Forecast</span>
          </div>
          <span className="provenance-badge badge-predicted">PREDICTED</span>
        </div>

        {/* Peak Demand Advisory Alert if applicable */}
        {energyForecast.isPeakDemandAlert && (
          <div className="peak-alert-banner">
            <ShieldAlert size={16} />
            <div>
              <strong>Peak Load Advisory:</strong> Projected demand exceeds {energyForecast.peakThresholdKw ?? 'contract'} kW threshold. Recommend precooling HVAC staging.
            </div>
          </div>
        )}

        {/* Prediction Hero Card */}
        <div className="forecast-hero-card">
          <div className="forecast-metric-row">
            <div>
              <div className="forecast-label">Projected Demand (t + 60m)</div>
              <div className={`forecast-main-val ${isPulsing ? 'metric-pulse' : ''}`}>
                {typeof energyForecast.predictedValue === 'number' ? energyForecast.predictedValue.toFixed(0) : '--'}
                <span className="forecast-unit"> kW</span>
              </div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div
                className="forecast-label"
                title="Uncalibrated p10-p90 quantile regression bounds; see Conformal Calibration below for validation-calibrated marginal intervals."
              >
                Quantile Band (p10 - p90)
              </div>
              <div className="forecast-interval-val">
                [{typeof energyForecast.confidenceLower === 'number' ? energyForecast.confidenceLower.toFixed(0) : '--'} - {typeof energyForecast.confidenceUpper === 'number' ? energyForecast.confidenceUpper.toFixed(0) : '--'}]
                <span className="forecast-unit"> kW</span>
              </div>
            </div>
          </div>

          <div className="forecast-sub-meta">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Clock size={12} /> Target: {energyForecast.targetTimestamp ? new Date(energyForecast.targetTimestamp).toLocaleTimeString() : '--:--'}
            </span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: '#10B981' }}>
              Contracted: {(contractDemandKw ?? energyForecast.contractDemandKw) != null ? `${((contractDemandKw ?? energyForecast.contractDemandKw) as number).toLocaleString()} kW` : 'Unregistered'}
            </span>
          </div>
        </div>

        {/* Conformal Prediction Uncertainty Calibration */}
        <ConformalCalibrationBox
          conformalIntervals={energyForecast.conformalIntervals}
          unit="kW"
          decimals={0}
        />

        {/* TreeSHAP Local Feature Explainability */}
        {energyForecast.explanation?.topContributors && energyForecast.explanation.topContributors.length > 0 && (
          <div className="forecast-explanation-box">
            <div className="explanation-header">
              <span className="explanation-title">Local Feature Attributions (TreeSHAP)</span>
              <span className="explanation-subtitle font-mono">Top contributors</span>
            </div>
            <div className="explanation-chips">
              {energyForecast.explanation.topContributors.map((c, i) => (
                <div key={i} className={`explanation-chip ${c.contribution >= 0 ? 'contrib-pos' : 'contrib-neg'}`}>
                  <div className="chip-left">
                    <span className="chip-indicator" />
                    <span className="chip-name">{c.displayName}</span>
                  </div>
                  <span className="chip-val font-mono">{c.contribution >= 0 ? `+${c.contribution.toFixed(0)}` : c.contribution.toFixed(0)} kW</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Baseline Comparison */}
        {energyForecast.baselineComparison && (energyForecast.baselineComparison.persistenceMae != null || energyForecast.baselineComparison.modelTestMae != null) && (
          <div className="forecast-baseline-box">
            <div className="baseline-header">
              <CheckCircle size={12} color="#10B981" />
              <span>Model vs. Baseline Evaluation</span>
            </div>
            <div className="baseline-grid">
              <div className="baseline-item">
                <span className="baseline-label">Persistence MAE</span>
                <span className="baseline-val">{energyForecast.baselineComparison.persistenceMae != null ? `${energyForecast.baselineComparison.persistenceMae} kW` : '--'}</span>
              </div>
              <div className="baseline-item">
                <span className="baseline-label">XGBoost MAE</span>
                <span className="baseline-val">{energyForecast.baselineComparison.modelTestMae != null ? `${energyForecast.baselineComparison.modelTestMae} kW` : '--'}</span>
              </div>
              <div className="baseline-item">
                <span className="baseline-label">Accuracy Gain</span>
                <span className="baseline-gain">{energyForecast.baselineComparison.accuracyGainPct != null ? `+${energyForecast.baselineComparison.accuracyGainPct}%` : '--'}</span>
              </div>
            </div>
          </div>
        )}

        {/* Source Limitation Footer */}
        <div className="forecast-footer-info">
          <div className="model-tag">
            <span>Model: </span>
            <code>{energyForecast.modelVersion || 'energy-xgb-v1'}</code>
          </div>
          <div className="locality-caveat">
            <HelpCircle size={12} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{energyForecast.sourceLimitation || 'Demonstration commercial facility calibration'}</span>
          </div>
        </div>
      </div>
    );
  }

  return null;
};
