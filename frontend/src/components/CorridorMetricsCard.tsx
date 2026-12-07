import React from 'react';
import { Gauge, Zap, TrendingUp, Layers, Activity } from 'lucide-react';
import { SourceMode } from '../types/twin';
import { StreamConnectionState } from '../services/api';
import { ProvenanceBadge } from './ProvenanceBadge';

interface CorridorMetricsCardProps {
  averageSpeed: number | null;
  congestionIndex: number | null;
  energyDemandKw: number | null;
  activeSensors: number;
  sourceMode: SourceMode;
  streamState?: StreamConnectionState;
}

export const CorridorMetricsCard: React.FC<CorridorMetricsCardProps> = ({
  averageSpeed,
  congestionIndex,
  energyDemandKw,
  activeSensors,
  sourceMode,
  streamState
}) => {
  const isOffline = streamState === 'disconnected';
  const missingPlaceholder = isOffline ? 'Offline' : 'Awaiting';

  // Determine overall corridor state per UI_UX_SPEC §7.6
  const corridorState = congestionIndex === null
    ? (isOffline
      ? { label: 'OFFLINE', color: '#EF4444', bg: 'rgba(239, 68, 68, 0.14)' }
      : { label: 'AWAITING', color: '#94A3B8', bg: 'rgba(148, 163, 184, 0.15)' })
    : congestionIndex > 0.6
    ? { label: 'STRESSED', color: '#F43F5E', bg: 'rgba(244, 63, 94, 0.15)' }
    : congestionIndex > 0.3
    ? { label: 'ELEVATED', color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.15)' }
    : { label: 'NOMINAL', color: '#10B981', bg: 'rgba(16, 185, 129, 0.15)' };

  return (
    <div className="corridor-metrics-card">
      <div className="card-header corridor-metrics-header">
        <div className="corridor-title-group">
          <Activity size={13} color="var(--color-primary, #2F81F7)" className="corridor-title-icon" />
          {sourceMode === 'LIVE' && (
            <span className="live-dot-ping" title="Real-time live telemetry stream active" />
          )}
          <span className="card-title corridor-heading">Corridor Telemetry</span>
        </div>
        <div className="corridor-badges-group">
          <span
            className="corridor-state-pill"
            style={{
              color: corridorState.color,
              background: corridorState.bg,
              border: `1px solid ${corridorState.color}60`
            }}
          >
            {corridorState.label}
          </span>
          <ProvenanceBadge
            mode={sourceMode}
            className="corridor-card-provenance"
          />
        </div>
      </div>

      <div className="metrics-grid">
        <div className="metric-item">
          <span className="metric-label">
            <Gauge size={11} style={{ display: 'inline', marginRight: 4, opacity: 0.8 }} />
            Avg Arterial Speed
          </span>
          <div>
            {typeof averageSpeed === 'number' ? (
              <>
                <span className="metric-value font-mono">{averageSpeed.toFixed(1)}</span>
                <span className="metric-unit">km/h</span>
              </>
            ) : (
              <span className="metric-value font-mono" style={{ fontSize: '13px', color: isOffline ? '#EF4444' : '#8B949E' }}>
                {missingPlaceholder}
              </span>
            )}
          </div>
        </div>

        <div className="metric-item">
          <span className="metric-label">
            <TrendingUp size={11} style={{ display: 'inline', marginRight: 4, opacity: 0.8 }} />
            Congestion Index
          </span>
          <div>
            {typeof congestionIndex === 'number' ? (
              <span className="metric-value font-mono" style={{
                color: congestionIndex > 0.6 ? '#F43F5E' : congestionIndex > 0.3 ? '#F59E0B' : '#10B981'
              }}>
                {(congestionIndex * 100).toFixed(0)}%
              </span>
            ) : (
              <span className="metric-value font-mono" style={{ fontSize: '13px', color: isOffline ? '#EF4444' : '#8B949E' }}>
                {missingPlaceholder}
              </span>
            )}
          </div>
        </div>

        <div className="metric-item">
          <span className="metric-label">
            <Zap size={11} style={{ display: 'inline', marginRight: 4, opacity: 0.8 }} />
            Commercial Energy
          </span>
          <div>
            {typeof energyDemandKw === 'number' ? (
              <>
                <span className="metric-value font-mono">{energyDemandKw.toFixed(0)}</span>
                <span className="metric-unit">kW</span>
              </>
            ) : (
              <span className="metric-value font-mono" style={{ fontSize: '13px', color: isOffline ? '#EF4444' : '#8B949E' }}>
                {missingPlaceholder}
              </span>
            )}
          </div>
        </div>

        <div className="metric-item">
          <span className="metric-label">
            <Layers size={11} style={{ display: 'inline', marginRight: 4, opacity: 0.8 }} />
            {sourceMode === 'PREDICTED'
              ? 'Forecast Basis'
              : sourceMode === 'STALE'
              ? 'Stale Sensors'
              : sourceMode === 'INVALID'
              ? 'Quarantined Nodes'
              : 'Active Sensors'}
          </span>
          <div>
            <span className="metric-value font-mono">{activeSensors}</span>
            <span className="metric-unit">
              {sourceMode === 'PREDICTED' ? 'model inputs' : sourceMode === 'INVALID' ? 'rejected' : 'nodes'}
            </span>
          </div>
        </div>
      </div>

      {/* Telemetric Basis & Advisory Notice per UI_UX_SPEC §7.6 */}
      <div style={{
        marginTop: '8px',
        paddingTop: '6px',
        borderTop: '1px solid var(--border-color)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        fontSize: '11px',
        color: 'var(--text-muted)'
      }}>
        <span>
          Basis:{' '}
          {sourceMode === 'LIVE'
            ? 'Real-Time Telemetry'
            : sourceMode === 'SIMULATION'
            ? 'SUMO Physics'
            : sourceMode === 'PREDICTED'
            ? 'ML Statistical Forecast'
            : sourceMode === 'STALE'
            ? 'Stale Observation'
            : sourceMode === 'INVALID'
            ? 'Invalid / Quarantined'
            : 'Replay Telemetry'}
        </span>
        <span style={{ color: '#10B981', fontWeight: 500 }}>Advisory Only</span>
      </div>
    </div>
  );
};
