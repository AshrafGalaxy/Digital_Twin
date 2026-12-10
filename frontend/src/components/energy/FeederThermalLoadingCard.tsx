import React, { useState, useEffect } from 'react';
import {
  Flame,
  RefreshCw,
  Zap
} from 'lucide-react';
import {
  fetchPowerBalance,
  PowerBalanceResponse
} from '../../services/api';
import { SkeletonBlock } from '../common/Skeleton';

interface FeederThermalLoadingCardProps {
  substationId?: string;
  studyAreaId?: string | null;
  hasRegisteredTopology?: boolean;
  refreshTrigger?: number;
  onOpenDemandResponse?: () => void;
}

export const FeederThermalLoadingCard: React.FC<FeederThermalLoadingCardProps> = ({
  substationId,
  studyAreaId = null,
  hasRegisteredTopology = true,
  refreshTrigger,
  onOpenDemandResponse
}) => {
  const [data, setData] = useState<PowerBalanceResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [uninstrumented, setUninstrumented] = useState<boolean>(false);
  const residualBalanced = !!data
    && Math.abs(data.powerBalanceResidualKw) <= 0.05
    && data.provenance.qualityStatus === 'VALID'
    && data.gridMeterStatus === 'MEASURED';
  const residualLabel = !data
    ? ''
    : residualBalanced
      ? 'Balanced'
      : data.powerBalanceResidualKw > 0.05
        ? 'Supply exceeds load'
        : data.powerBalanceResidualKw < -0.05
          ? 'Load exceeds supply'
          : 'Not closed';

  const loadData = async () => {
    if (studyAreaId && !hasRegisteredTopology) {
      setData(null);
      setError(null);
      setUninstrumented(true);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      setUninstrumented(false);
      const res = await fetchPowerBalance(substationId, studyAreaId);
      setData(res);
    } catch (err: any) {
      const msg = String(err?.message || 'Failed to fetch feeder thermal loading metrics.');
      if (msg.toLowerCase().includes('no substation is registered')) {
        setData(null);
        setUninstrumented(true);
        setError(null);
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [substationId, studyAreaId, hasRegisteredTopology, refreshTrigger]);

  const getStatusBadge = (status: string, compact = false) => {
    const cls = compact ? 'feeder-status-chip compact' : 'feeder-status-chip';
    switch (status) {
      case 'CRITICAL_OVERLOAD_RISK':
        return (
          <span
            className={`${cls} chip-danger`}
          >
            CRITICAL OVERLOAD RISK
          </span>
        );
      case 'WARNING':
        return (
          <span
            className={`${cls} chip-warning`}
          >
            ELEVATED THERMAL LOAD
          </span>
        );
      default:
        return (
          <span
            className={`${cls} chip-success`}
          >
            NOMINAL AMPACITY
          </span>
        );
    }
  };

  const getProgressBarColor = (ratio: number) => {
    if (ratio >= 0.90) return 'var(--color-danger)';
    if (ratio >= 0.75) return 'var(--color-warning)';
    return 'var(--color-success)';
  };

  return (
    <div className="analytics-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Header */}
      <div className="analytics-card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <div className="analytics-heading-icon" aria-hidden="true">
            <Flame size={14} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 className="card-title" style={{ margin: 0, fontSize: '13px', fontWeight: 700 }}>
              Feeder Thermal Loading & Ampacity Margins
            </h3>
            <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
              Branch Line Ampacity (I / I_rated) &middot; Technical Losses (3 * I^2 * R) &middot; Kirchhoff Conservation
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {data && getStatusBadge(data.thermalAlertStatus)}
          {onOpenDemandResponse && (
            <button
              type="button"
              onClick={onOpenDemandResponse}
              className="analytics-action-btn analytics-action-btn-warn"
              title="Review Demand-Response Advisory Dossier and Dispatch Work Order"
            >
              <Zap size={12} />
              <span>Demand Response</span>
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="analytics-action-btn analytics-action-btn-neutral"
            title="Refresh power balance calculations"
          >
            <RefreshCw size={12} className={loading ? 'spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error ? (
        <div style={{ padding: '12px', borderRadius: '4px', backgroundColor: 'var(--color-danger-subtle)', color: 'var(--color-danger)', fontSize: '12px' }}>
          {error}
        </div>
      ) : uninstrumented ? (
        <div style={{ padding: '16px', borderRadius: '6px', backgroundColor: 'var(--color-surface-subtle)', border: '1px solid var(--color-border)', color: 'var(--color-text-muted)', fontSize: '12px' }}>
          No electrical substation or feeder branches are registered for {studyAreaId ? `study area ${studyAreaId}` : 'this corridor'}.
        </div>
      ) : !data ? (
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="Computing Kirchhoff power balance and branch thermal margins"
          style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '6px',
              backgroundColor: 'var(--color-surface-subtle)',
              border: '1px solid var(--color-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Kirchhoff Active Power Conservation Balance
            </span>
            <div className="kirchhoff-kpi-grid">
              {['PCC Grid Import', 'Solar Generation', 'BESS Net Power', 'Facility Total Load', 'Technical Losses'].map((label) => (
                <div key={label} className="metric-box kirchhoff-metric-box">
                  <span className="metric-box-label">{label}</span>
                  <span className="metric-box-val">
                    <SkeletonBlock width="72px" height="20px" radius="4px" />
                  </span>
                </div>
              ))}
            </div>
          </div>
          {[0, 1].map((idx) => (
            <div
              key={idx}
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--color-surface-subtle)',
                border: '1px solid var(--color-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <SkeletonBlock width="180px" height="14px" radius="4px" />
                <SkeletonBlock width="76px" height="16px" radius="999px" />
              </div>
              <SkeletonBlock width="100%" height="6px" radius="3px" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {/* Kirchhoff Power Balance Summary Strip */}
          <div
            style={{
              padding: '12px 14px',
              borderRadius: '6px',
              backgroundColor: 'var(--color-surface-subtle)',
              border: '1px solid var(--color-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Kirchhoff Active Power Conservation Balance
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontFamily: 'var(--font-mono)',
                  padding: '2px 8px',
                  borderRadius: '10px',
                  backgroundColor: residualBalanced ? 'var(--color-success-subtle)' : 'var(--color-warning-subtle)',
                  color: residualBalanced ? 'var(--color-success)' : 'var(--color-warning)',
                  fontWeight: 600
                }}
              >
                Residual: {data.powerBalanceResidualKw.toFixed(2)} kW ({residualLabel}). Share {(data.residualShare * 100).toFixed(1)}% (limit {(data.residualShareThreshold * 100).toFixed(1)}%). Quality {data.provenance.qualityStatus}.
              </span>
            </div>

            <div className="kirchhoff-kpi-grid">
              <div className="metric-box kirchhoff-metric-box">
                <span className="metric-box-label">PCC Grid Import</span>
                <span className="metric-box-val font-mono" style={{ color: 'var(--color-primary)' }}>
                  {data.pccGridImportKw == null ? 'Meter missing' : <>{data.pccGridImportKw.toLocaleString()} <small>kW</small></>}
                </span>
              </div>

              <div className="metric-box kirchhoff-metric-box">
                <span className="metric-box-label">Solar Generation</span>
                <span className="metric-box-val font-mono" style={{ color: 'var(--color-success)' }}>
                  +{data.solarGenerationKw.toLocaleString()} <small>kW</small>
                </span>
              </div>

              <div className="metric-box kirchhoff-metric-box">
                <span className="metric-box-label">BESS Net Power</span>
                <span
                  className="metric-box-val font-mono"
                  style={{
                    color: data.bessNetPowerKw > 0 ? 'var(--color-success)' : data.bessNetPowerKw < 0 ? 'var(--color-primary)' : 'var(--color-text-muted)'
                  }}
                >
                  {data.bessNetPowerKw > 0 ? `+${data.bessNetPowerKw}` : data.bessNetPowerKw} <small>kW</small>
                </span>
              </div>

              <div className="metric-box kirchhoff-metric-box">
                <span className="metric-box-label">Facility Total Load</span>
                <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
                  -{data.facilityTotalLoadKw.toLocaleString()} <small>kW</small>
                </span>
              </div>

              <div className="metric-box kirchhoff-metric-box">
                <span className="metric-box-label">Technical Losses</span>
                <span className="metric-box-val font-mono" style={{ color: 'var(--color-warning)' }}>
                  -{data.technicalLossesKw.toFixed(1)} <small>kW</small>
                </span>
              </div>
            </div>
          </div>

          {/* Feeder Thermal Loading Breakdown Table/Cards */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Distribution Branches
            </span>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {data.feeders.map((feeder) => {
                const color = getProgressBarColor(feeder.thermalLoadingRatio);
                return (
                  <div
                    key={feeder.feederId}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--color-surface-subtle)',
                      border: feeder.status === 'CRITICAL_OVERLOAD_RISK'
                        ? '1px solid var(--color-danger)'
                        : feeder.status === 'WARNING'
                        ? '1px solid var(--color-warning)'
                        : '1px solid var(--color-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}
                  >
                    {/* Feeder Header (fixed right-aligned status + percentage, never wraps to next line) */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: '10px' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                          <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '12px', color: 'var(--color-primary)', flexShrink: 0 }}>
                            {feeder.feederId}
                          </span>
                          <span
                            title={feeder.name}
                            style={{
                              fontSize: '12px',
                              fontWeight: 600,
                              color: 'var(--color-text)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            {feeder.name}
                          </span>
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                          Rated Voltage: {feeder.voltageKv} kV &bull; Cable: {feeder.cableLengthMeters}m (R: {feeder.conductorResistanceOhm} &Omega;)
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                        {feeder.status !== 'NOMINAL' && getStatusBadge(feeder.status, true)}
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '13px',
                            fontWeight: 700,
                            color: color,
                            minWidth: '46px',
                            textAlign: 'right'
                          }}
                        >
                          {feeder.thermalLoadingPct.toFixed(1)}%
                        </span>
                      </div>
                    </div>

                    {/* Progress Bar Track */}
                    <div className="progress-bar-bg" style={{ height: '6px', width: '100%' }}>
                      <div
                        className="progress-bar-fill"
                        style={{
                          width: `${Math.min(100, feeder.thermalLoadingPct)}%`,
                          backgroundColor: color
                        }}
                      />
                    </div>

                    {/* Numerical Metric Highlights (clean 2x2 single-line rows) */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: '6px 16px',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        color: 'var(--color-text-secondary)',
                        backgroundColor: 'var(--color-surface)',
                        border: '1px solid var(--color-border)',
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>Current</span>
                        <span><strong>{feeder.currentAmps.toFixed(1)} A</strong> / {feeder.ratedCurrentAmps.toFixed(0)} A</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>Headroom</span>
                        <strong style={{ color: feeder.availableHeadroomKw > 100 ? '#3FB950' : 'var(--color-warning)' }}>
                          +{feeder.availableHeadroomKw.toFixed(1)} kW
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>Active / Apparent</span>
                        <span><strong>{feeder.activePowerKw.toFixed(0)} kW</strong> / {feeder.apparentPowerKva.toFixed(0)} kVA</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>Branch Loss</span>
                        <span><strong>{feeder.branchLossKw.toFixed(1)} kW</strong> (PF {feeder.powerFactor.toFixed(2)})</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
