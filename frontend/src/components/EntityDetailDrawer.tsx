import React, { useEffect, useState, useRef } from 'react';
import {
  X,
  Gauge,
  Car,
  ShieldAlert,
  ArrowRightLeft,
  GitCompare,
  TrendingDown,
  TrendingUp,
  Minus,
  Layers,
  ChevronRight
} from 'lucide-react';
import { EntityCurrentState, RoadSegmentAsset, IntersectionAsset } from '../types/twin';
import { ForecastPanel } from './ForecastPanel';
import { ErrorBoundary } from './common/ErrorBoundary';
import { fetchSegmentComparison, SegmentComparisonResult } from '../services/api';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface EntityDetailDrawerProps {
  entity: RoadSegmentAsset | IntersectionAsset | null;
  compareEntity?: RoadSegmentAsset | null;
  availableSegments?: RoadSegmentAsset[];
  liveStates?: Record<string, EntityCurrentState>;
  studyAreaId?: string | null;
  onClose: () => void;
  onSelectCompareEntity?: (segment: RoadSegmentAsset | null) => void;
}

function computeCanonicalDrawerLos(
  speed?: number,
  flow?: number,
  freeFlowSpeed?: number,
  capacity?: number
): string {
  if (speed === undefined || !Number.isFinite(speed)) return '--';
  const ff = typeof freeFlowSpeed === 'number' && freeFlowSpeed > 0 ? freeFlowSpeed : 45.0;
  const cap = typeof capacity === 'number' && capacity > 0 ? capacity : 3600.0;
  const speedRatio = speed / ff;
  const vcRatio = typeof flow === 'number' && Number.isFinite(flow) ? Math.max(0, flow) / cap : 0;

  const gradeSpeed =
    speedRatio >= 0.85
      ? 'A'
      : speedRatio >= 0.70
      ? 'B'
      : speedRatio >= 0.50
      ? 'C'
      : speedRatio >= 0.40
      ? 'D'
      : speedRatio >= 0.30
      ? 'E'
      : 'F';
  const gradeVc =
    vcRatio <= 0.35
      ? 'A'
      : vcRatio <= 0.55
      ? 'B'
      : vcRatio <= 0.75
      ? 'C'
      : vcRatio <= 0.90
      ? 'D'
      : vcRatio <= 1.0
      ? 'E'
      : 'F';

  const rank: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 };
  return (rank[gradeVc] ?? 1) >= (rank[gradeSpeed] ?? 1) ? gradeVc : gradeSpeed;
}

export const EntityDetailDrawer: React.FC<EntityDetailDrawerProps> = ({
  entity,
  compareEntity,
  availableSegments = [],
  liveStates = {},
  studyAreaId,
  onClose,
  onSelectCompareEntity
}) => {
  const drawerRef = useRef<HTMLElement>(null);
  const [comparisonResult, setComparisonResult] = useState<SegmentComparisonResult | null>(null);
  const [loadingCompare, setLoadingCompare] = useState<boolean>(false);

  // Focus trapping and Escape key closing per WCAG 2.1 AA
  useFocusTrap(drawerRef, !!entity, onClose);

  const isSegment = entity ? 'speedLimitKmh' in entity : false;
  const isComparing = isSegment && !!compareEntity;

  // Fetch backend comparison whenever compareEntity or studyAreaId changes
  useEffect(() => {
    if (entity && isSegment && compareEntity) {
      setLoadingCompare(true);
      fetchSegmentComparison(entity.id, compareEntity.id, studyAreaId)
        .then((res) => setComparisonResult(res))
        .catch(() => setComparisonResult(null))
        .finally(() => setLoadingCompare(false));
    } else {
      setComparisonResult(null);
    }
  }, [entity?.id, compareEntity, isSegment, studyAreaId]);

  if (!entity) return null;

  const liveStateA = liveStates[entity.id] || null;
  const speedA = liveStateA?.metrics?.averageSpeedKmh;
  const flowA = liveStateA?.metrics?.vehicleFlowPerHour;
  const queueA = liveStateA?.metrics?.queueLengthMeters;
  const congestionA = liveStateA?.metrics?.congestionIndex;
  const sourceModeA = liveStateA?.sourceMode || null;

  const liveStateB = compareEntity ? liveStates[compareEntity.id] || null : null;
  const speedB = liveStateB?.metrics?.averageSpeedKmh;
  const flowB = liveStateB?.metrics?.vehicleFlowPerHour;
  const queueB = liveStateB?.metrics?.queueLengthMeters;
  const congestionB = liveStateB?.metrics?.congestionIndex;

  // Find opposing bound segment for quick toggle shortcut
  const opposingSegment = isSegment
    ? availableSegments.find(s => {
        if (s.id === entity.id) return false;
        const dirA = (entity as RoadSegmentAsset).direction;
        if (dirA === 'EASTBOUND') return s.direction === 'WESTBOUND';
        if (dirA === 'WESTBOUND') return s.direction === 'EASTBOUND';
        if (dirA === 'NORTHBOUND') return s.direction === 'SOUTHBOUND';
        if (dirA === 'SOUTHBOUND') return s.direction === 'NORTHBOUND';
        return false;
      })
    : null;

  const segEntity = isSegment ? (entity as RoadSegmentAsset) : null;
  const canonicalCompareLosA = comparisonResult?.segmentA?.levelOfService;
  const canonicalCompareLosB = comparisonResult?.segmentB?.levelOfService;

  const losA =
    canonicalCompareLosA && canonicalCompareLosA !== 'UNAVAILABLE'
      ? canonicalCompareLosA
      : computeCanonicalDrawerLos(
          speedA,
          flowA,
          segEntity?.freeFlowSpeedKmh ?? segEntity?.speedLimitKmh,
          segEntity?.capacityVehPerHour
        );
  const losB =
    canonicalCompareLosB && canonicalCompareLosB !== 'UNAVAILABLE'
      ? canonicalCompareLosB
      : computeCanonicalDrawerLos(
          speedB,
          flowB,
          compareEntity?.freeFlowSpeedKmh ?? compareEntity?.speedLimitKmh,
          compareEntity?.capacityVehPerHour
        );

  // Computed live deltas (A - B)
  const speedDelta = speedA !== undefined && speedB !== undefined ? speedA - speedB : null;
  const queueDelta = queueA !== undefined && queueB !== undefined ? queueA - queueB : null;
  const flowDelta = flowA !== undefined && flowB !== undefined ? flowA - flowB : null;

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
      role="region"
      aria-label={isComparing ? 'Multi-Segment Comparative Analysis Drawer' : 'Entity Details Drawer'}
      className={`entity-drawer ${isComparing ? 'comparison-mode' : ''}`}
      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
    >
      {/* Drawer Header */}
      <div className="drawer-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-subtle)', textTransform: 'uppercase', fontWeight: 600 }}>
              {isComparing ? 'Multi-Segment Comparative Analysis' : isSegment ? 'Road Segment' : 'Intersection'}
            </span>
            {isComparing && (
              <span className="provenance-badge badge-replay" style={{ fontSize: 12, padding: '2px 8px' }}>
                COMPARISON MODE
              </span>
            )}
          </div>
          <h2 style={{ fontSize: 16, fontWeight: 700, marginTop: 2 }}>
            {isComparing ? `${entity.name} vs ${compareEntity.name}` : entity.name}
          </h2>
          <code style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {isComparing ? `${entity.id} <-> ${compareEntity.id}` : entity.id}
          </code>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {isComparing && onSelectCompareEntity && (
            <button
              onClick={() => onSelectCompareEntity(null)}
              className="comparison-clear-btn"
              title="Exit comparison and return to single entity view"
            >
              Exit Compare
            </button>
          )}
          <button
            onClick={onClose}
            className="close-btn"
            aria-label="Close entity details drawer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              padding: 0,
              lineHeight: 1,
              flexShrink: 0,
            }}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="drawer-body">
        {/* Road Segment Comparison Selector Toolbar */}
        {isSegment && onSelectCompareEntity && (
          <div className="drawer-section comparison-toolbar-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                <GitCompare size={14} color="var(--color-primary)" />
                <span>Corridor Comparison</span>
              </span>
              {opposingSegment && !isComparing && (
                <button
                  type="button"
                  className="comparison-quick-btn"
                  onClick={() => onSelectCompareEntity(opposingSegment)}
                  title={`Quick-compare with opposite direction: ${opposingSegment.name}`}
                >
                  <ArrowRightLeft size={12} />
                  <span>Compare Opposing Bound</span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <select
                className="comparison-selector-select"
                value={compareEntity?.id || ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    onSelectCompareEntity(null);
                  } else {
                    const found = availableSegments.find(s => s.id === val);
                    if (found) onSelectCompareEntity(found);
                  }
                }}
                aria-label="Select corridor segment to compare against"
              >
                <option value="">-- Select segment to compare side-by-side --</option>
                {availableSegments
                  .filter(s => s.id !== entity.id)
                  .map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.direction}) - {s.speedLimitKmh} km/h
                    </option>
                  ))}
              </select>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* COMPARISON MODE LAYOUT (P1-C) */}
        {/* ============================================================ */}
        {isComparing && compareEntity ? (
          <>
            {/* Directional Imbalance Banner */}
            {loadingCompare && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic', padding: '2px 0' }}>
                Analyzing comparative corridor telemetry...
              </div>
            )}
            {comparisonResult?.directionalImbalance && (
              <div className={`imbalance-banner imbalance-${comparisonResult.directionalImbalance.severity.toLowerCase()}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                    Directional Imbalance: {comparisonResult.directionalImbalance.severity}
                  </span>
                  {comparisonResult.directionalImbalance.dominantCongestionDirection && (
                    <span
                      className="provenance-badge"
                      style={{
                        background: 'var(--color-surface-subtle)',
                        color: 'var(--text-main)',
                        border: '1px solid var(--border-color)',
                      }}
                    >
                      Bottleneck: {comparisonResult.directionalImbalance.dominantCongestionDirection}
                    </span>
                  )}
                </div>
                <p style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                  {comparisonResult.directionalImbalance.summary}
                </p>
              </div>
            )}

            {/* Side-by-Side Comparison Grid */}
            <div className="comparison-grid-side-by-side">
              {/* Column A: Primary Selected Segment */}
              <div className="comparison-col-card segment-a">
                <div className="comp-card-header">
                  <span className="comp-tag tag-a">SEGMENT A</span>
                  <span className="comp-name">{entity.name}</span>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                    <span className="badge-subtle">{(entity as RoadSegmentAsset).direction}</span>
                    <span className="badge-subtle">{(entity as RoadSegmentAsset).speedLimitKmh} km/h limit</span>
                  </div>
                </div>

                {/* Metrics Breakdown */}
                <div className="comp-metric-row">
                  <span className="text-muted">Mean Speed:</span>
                  <span className="font-mono font-bold" style={{ fontSize: 15, color: speedA !== undefined && speedA < 25 ? '#EF4444' : '#10B981' }}>
                    {speedA !== undefined ? `${speedA.toFixed(1)} km/h` : '--'}
                  </span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Level of Service:</span>
                  <span className={`los-pill los-${losA.toLowerCase()}`}>LOS {losA}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Queue Length:</span>
                  <span className="font-mono">{queueA !== undefined ? `${queueA.toFixed(0)} m` : '--'}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Congestion:</span>
                  <span className="font-mono">{congestionA !== undefined ? `${(congestionA * 100).toFixed(0)}%` : '--'}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Vehicle Flow:</span>
                  <span className="font-mono">{flowA !== undefined ? `${flowA.toFixed(0)} veh/h` : '--'}</span>
                </div>
              </div>

              {/* Column B: Comparison Target Segment */}
              <div className="comparison-col-card segment-b">
                <div className="comp-card-header">
                  <span className="comp-tag tag-b">SEGMENT B</span>
                  <span className="comp-name">{compareEntity.name}</span>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                    <span className="badge-subtle">{compareEntity.direction}</span>
                    <span className="badge-subtle">{compareEntity.speedLimitKmh} km/h limit</span>
                  </div>
                </div>

                {/* Metrics Breakdown */}
                <div className="comp-metric-row">
                  <span className="text-muted">Mean Speed:</span>
                  <span className="font-mono font-bold" style={{ fontSize: 15, color: speedB !== undefined && speedB < 25 ? '#EF4444' : '#10B981' }}>
                    {speedB !== undefined ? `${speedB.toFixed(1)} km/h` : '--'}
                  </span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Level of Service:</span>
                  <span className={`los-pill los-${losB.toLowerCase()}`}>LOS {losB}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Queue Length:</span>
                  <span className="font-mono">{queueB !== undefined ? `${queueB.toFixed(0)} m` : '--'}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Congestion:</span>
                  <span className="font-mono">{congestionB !== undefined ? `${(congestionB * 100).toFixed(0)}%` : '--'}</span>
                </div>

                <div className="comp-metric-row">
                  <span className="text-muted">Vehicle Flow:</span>
                  <span className="font-mono">{flowB !== undefined ? `${flowB.toFixed(0)} veh/h` : '--'}</span>
                </div>
              </div>
            </div>

            {/* Differential Variance Table (A vs B) */}
            <div className="drawer-section" style={{ background: 'var(--bg-surface-elevated)', padding: 'var(--space-3)', borderRadius: 'var(--radius-md)' }}>
              <span className="drawer-section-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Layers size={13} />
                <span>Directional Variance Deltas (A - B)</span>
              </span>

              <div className="deltas-table" style={{ marginTop: 8 }}>
                <div className="delta-row">
                  <span className="delta-label">Speed Variance:</span>
                  <span className={`delta-badge ${speedDelta !== null && speedDelta > 0 ? 'delta-positive' : speedDelta !== null && speedDelta < 0 ? 'delta-negative' : 'delta-neutral'}`}>
                    {speedDelta !== null && speedDelta > 0 ? <TrendingUp size={11} /> : speedDelta !== null && speedDelta < 0 ? <TrendingDown size={11} /> : <Minus size={11} />}
                    {speedDelta !== null ? `${speedDelta > 0 ? '+' : ''}${speedDelta.toFixed(1)} km/h` : '--'}
                  </span>
                </div>

                <div className="delta-row">
                  <span className="delta-label">Queue Disparity:</span>
                  <span className={`delta-badge ${queueDelta !== null && queueDelta > 0 ? 'delta-negative' : queueDelta !== null && queueDelta < 0 ? 'delta-positive' : 'delta-neutral'}`}>
                    {queueDelta !== null ? `${queueDelta > 0 ? '+' : ''}${queueDelta.toFixed(0)} m` : '--'}
                  </span>
                </div>

                <div className="delta-row">
                  <span className="delta-label">Flow Differential:</span>
                  <span className="delta-badge delta-neutral font-mono">
                    {flowDelta !== null ? `${flowDelta > 0 ? '+' : ''}${flowDelta.toFixed(0)} veh/h` : '--'}
                  </span>
                </div>
              </div>
            </div>

            {/* Dual 15-Minute ML Near-Term Forecasts */}
            <div className="drawer-section">
              <span className="drawer-section-title">Segment A 15-Min Forecast ({entity.name})</span>
              <ErrorBoundary componentName="Segment A Forecast">
                <ForecastPanel
                  entityType="RoadSegment"
                  entityId={entity.id}
                  currentValue={speedA}
                />
              </ErrorBoundary>
            </div>

            <div className="drawer-section" style={{ marginTop: 'var(--space-3)' }}>
              <span className="drawer-section-title">Segment B 15-Min Forecast ({compareEntity.name})</span>
              <ErrorBoundary componentName="Segment B Forecast">
                <ForecastPanel
                  entityType="RoadSegment"
                  entityId={compareEntity.id}
                  currentValue={speedB}
                />
              </ErrorBoundary>
            </div>
          </>
        ) : (
          /* ============================================================ */
          /* SINGLE ENTITY DETAIL MODE */
          /* ============================================================ */
          <>
            {/* Provenance Badge & Honesty Disclosure */}
            <div className="drawer-section" style={{
              background: 'var(--bg-surface-elevated)',
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-color)'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Data Provenance</span>
                <span className={`provenance-badge ${sourceModeA ? `badge-${sourceModeA.toLowerCase()}` : 'badge-neutral'}`}>
                  {sourceModeA || 'UNAVAILABLE'}
                </span>
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.4 }}>
                {!sourceModeA && 'No live, replayed, or simulated telemetry available for this entity yet.'}
                {sourceModeA === 'SIMULATION' && 'Metrics are generated via calibrated microscopic simulation (SUMO) and do not represent empirical field sensor measurements.'}
                {sourceModeA === 'REPLAY' && 'Metrics are replayed from historical observation surveys.'}
                {sourceModeA === 'LIVE' && 'Metrics ingested directly from active corridor virtual detectors.'}
              </p>
            </div>

            {/* Dynamic Telemetry */}
            {isSegment && (
              <div className="drawer-section">
                <span className="drawer-section-title">Current Operational State</span>
                <div className="metrics-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 4 }}>
                  <div className="metric-item" style={{ background: 'var(--bg-surface-elevated)', padding: 8, borderRadius: 4 }}>
                    <span className="metric-label"><Gauge size={11} /> Mean Speed</span>
                    <div>
                      <span className="metric-value">{speedA !== undefined ? speedA.toFixed(1) : '--'}</span>
                      <span className="metric-unit">km/h</span>
                    </div>
                  </div>

                  <div className="metric-item" style={{ background: 'var(--bg-surface-elevated)', padding: 8, borderRadius: 4 }}>
                    <span className="metric-label"><Car size={11} /> Vehicle Flow</span>
                    <div>
                      <span className="metric-value">{flowA !== undefined ? flowA.toFixed(0) : '--'}</span>
                      <span className="metric-unit">veh/h</span>
                    </div>
                  </div>

                  <div className="metric-item" style={{ background: 'var(--bg-surface-elevated)', padding: 8, borderRadius: 4 }}>
                    <span className="metric-label">Queue Length</span>
                    <div>
                      <span className="metric-value">{queueA !== undefined ? queueA.toFixed(0) : '--'}</span>
                      <span className="metric-unit">m</span>
                    </div>
                  </div>

                  <div className="metric-item" style={{ background: 'var(--bg-surface-elevated)', padding: 8, borderRadius: 4 }}>
                    <span className="metric-label">Congestion</span>
                    <div>
                      <span className="metric-value">{congestionA !== undefined ? `${(congestionA * 100).toFixed(0)}%` : '--'}</span>
                    </div>
                  </div>
                </div>

                {/* 15-Minute ML Forecast Component */}
                <div style={{ marginTop: 'var(--space-3)' }}>
                  <ErrorBoundary componentName="Segment Near-Term Forecast">
                    <ForecastPanel
                      entityType="RoadSegment"
                      entityId={entity.id}
                      currentValue={speedA}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            )}

            {/* Static Asset Characteristics */}
            <div className="drawer-section">
              <span className="drawer-section-title">Physical Characteristics</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                {isSegment ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="text-muted">Lanes:</span>
                      <span style={{ fontWeight: 600 }}>
                        {(entity as RoadSegmentAsset).lanes} {(entity as RoadSegmentAsset).lanes === 1 ? 'lane' : 'lanes'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="text-muted">Speed Limit:</span>
                      <span style={{ fontWeight: 600 }}>{(entity as RoadSegmentAsset).speedLimitKmh} km/h</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="text-muted">Direction:</span>
                      <span style={{ fontWeight: 600 }}>{(entity as RoadSegmentAsset).direction}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="text-muted">Control Type:</span>
                      <span style={{ fontWeight: 600 }}>{(entity as IntersectionAsset).controlType}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="text-muted">Cycle Time:</span>
                      <span style={{ fontWeight: 600 }}>{(entity as IntersectionAsset).cycleTimeSec} seconds</span>
                    </div>
                    {(() => {
                      const rawSegs = (entity as IntersectionAsset).connectedSegments;
                      const segs = Array.isArray(rawSegs)
                        ? rawSegs
                        : typeof rawSegs === 'string'
                        ? (() => {
                            try {
                              const parsed = JSON.parse(rawSegs);
                              return Array.isArray(parsed) ? parsed : [];
                            } catch {
                              return [];
                            }
                          })()
                        : [];
                      if (segs.length === 0) return null;
                      return (
                        <div style={{ marginTop: 4 }}>
                          <span className="text-muted">Connected Segments:</span>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
                            {segs.map((segId: string) => (
                              <div key={segId} style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-main)', fontSize: 12 }}>
                                <ChevronRight size={12} color="var(--color-primary)" />
                                <code>{segId}</code>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            </div>
          </>
        )}

        {/* Safety & Advisory Notice */}
        <div style={{
          marginTop: 'auto',
          padding: 'var(--space-3)',
          borderRadius: 'var(--radius-md)',
          background: 'rgba(239, 68, 68, 0.08)',
          border: '1px solid rgba(239, 68, 68, 0.2)',
          display: 'flex',
          gap: 'var(--space-2)'
        }}>
          <ShieldAlert size={16} color="var(--color-danger)" style={{ flexShrink: 0, marginTop: 2 }} />
          <span style={{ fontSize: 12, color: 'var(--text-main)', lineHeight: 1.4 }}>
            Digital Twin Advisory Notice: Platform outputs are advisory decision support. No automated actuation or physical signal modification is permitted.
          </span>
        </div>
      </div>
    </aside>
  );
};
