import React, { useState, useEffect } from 'react';
import {
  TrendingUp,
  Car,
  Filter,
  Layers,
  HelpCircle,
  Sliders,
  Activity,
  Radio,
  Clock,
  CheckCircle2,
  AlertTriangle,
  ChevronDown
} from 'lucide-react';
import { RoadSegmentAsset, EntityCurrentState, SourceMode, SPaTState, IntersectionAsset } from '../../types/twin';
import { ForecastPanel } from '../ForecastPanel';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { WebsterTimingModal } from '../traffic/WebsterTimingModal';
import {
  fetchCorridorLOS,
  CorridorLOSResponse,
  SegmentLOSRecord,
  fetchIntersectionSPaT,
  fetchIntersections
} from '../../services/api';

interface TrafficAnalyticsViewProps {
  roadSegments: RoadSegmentAsset[];
  liveStates: Record<string, EntityCurrentState>;
  sourceMode: SourceMode;
}

export const TrafficAnalyticsView: React.FC<TrafficAnalyticsViewProps> = ({
  roadSegments,
  liveStates,
  sourceMode
}) => {
  const [intersections, setIntersections] = useState<IntersectionAsset[]>([]);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string>(
    roadSegments[0]?.id || 'urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01'
  );
  const [selectedIntersectionId, setSelectedIntersectionId] = useState<string>(
    'urn:ngsi-ld:Intersection:PUNE:INT-VN-01'
  );
  const [showWebsterModal, setShowWebsterModal] = useState<boolean>(false);
  const [spatData, setSpatData] = useState<SPaTState | null>(null);
  const [loadingSpat, setLoadingSpat] = useState<boolean>(false);
  const [policyStandard, setPolicyStandard] = useState<'INDO_HCM' | 'US_HCM_6TH'>('INDO_HCM');
  const [corridorLosData, setCorridorLosData] = useState<CorridorLOSResponse | null>(null);
  const [loadingLos, setLoadingLos] = useState<boolean>(false);

  // Load available intersections dynamically
  useEffect(() => {
    let isMounted = true;
    fetchIntersections()
      .then((data) => {
        if (isMounted && data && data.length > 0) {
          setIntersections(data);
          if (!selectedIntersectionId) {
            setSelectedIntersectionId(data[0].id);
          }
        }
      })
      .catch((err) => console.debug('Failed to load intersections for selector:', err));
    return () => {
      isMounted = false;
    };
  }, []);

  // Poll real-time Signal Phase and Timing (SPaT) telemetry
  useEffect(() => {
    let isMounted = true;
    const loadSPaT = async () => {
      try {
        setLoadingSpat(true);
        const data = await fetchIntersectionSPaT(selectedIntersectionId);
        if (isMounted) {
          setSpatData(data);
        }
      } catch (err) {
        console.debug('SPaT fetch notice:', err);
      } finally {
        if (isMounted) setLoadingSpat(false);
      }
    };

    loadSPaT();
    const interval = setInterval(loadSPaT, 2000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [selectedIntersectionId]);

  // Fetch canonical corridor LOS from backend engine
  useEffect(() => {
    let isMounted = true;
    const loadLOS = async () => {
      try {
        setLoadingLos(true);
        const data = await fetchCorridorLOS(policyStandard, sourceMode);
        if (isMounted) {
          setCorridorLosData(data);
        }
      } catch (err) {
        console.warn('Could not load canonical corridor LOS, using fallback:', err);
      } finally {
        if (isMounted) {
          setLoadingLos(false);
        }
      }
    };

    loadLOS();
    const interval = setInterval(loadLOS, 15000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [policyStandard, sourceMode]);

  const selectedSegment = roadSegments.find(s => s.id === selectedSegmentId) || roadSegments[0];
  const currentState = selectedSegment ? liveStates[selectedSegment.id] : null;
  const currentSpeed = currentState?.metrics?.averageSpeedKmh ?? 24.5;
  const currentFlow = currentState?.metrics?.vehicleFlowPerHour ?? 1250;

  // Find canonical segment record if available
  const canonicalRecord: SegmentLOSRecord | undefined = corridorLosData?.segments?.find(
    s => s.segmentId === selectedSegmentId || s.segmentId.endsWith(selectedSegmentId)
  );

  const fallbackComputeLos = (spd: number): string => {
    if (spd >= 42) return 'A';
    if (spd >= 38) return 'B';
    if (spd >= 32) return 'C';
    if (spd >= 25) return 'D';
    if (spd >= 18) return 'E';
    return 'F';
  };

  const activeLosGrade = canonicalRecord?.levelOfService || fallbackComputeLos(currentSpeed);
  const activeVcRatio = canonicalRecord?.volumeCapacityRatio ?? (currentFlow / 2400);
  const activeDensity = canonicalRecord?.densityVehKm ?? (currentFlow / Math.max(currentSpeed, 1));
  const activeCondition = canonicalRecord?.operationalCondition || (
    currentSpeed < 20
      ? 'Forced or breakdown flow: severe queue spillback.'
      : currentSpeed < 32
      ? 'Approaching capacity: long signal delays.'
      : 'Stable flow: maneuvers unhindered.'
  );

  // Rank segments using canonical records if available, otherwise live telemetry
  const rankedSegments = [...roadSegments].map(seg => {
    const s = liveStates[seg.id];
    const rec = corridorLosData?.segments?.find(
      r => r.segmentId === seg.id || r.segmentId.endsWith(seg.id)
    );

    const spd = rec?.speedKmh ?? (s?.metrics?.averageSpeedKmh ?? seg.speedLimitKmh);
    const flow = rec?.flowVehHr ?? (s?.metrics?.vehicleFlowPerHour ?? 1200);
    const vc = rec?.volumeCapacityRatio ?? (flow / (seg.capacityVehPerHour || 2400));
    const density = rec?.densityVehKm ?? (flow / Math.max(spd, 1));
    const los = rec?.levelOfService || fallbackComputeLos(spd);
    const condition = rec?.operationalCondition || 'Nominal operational state.';

    return {
      ...seg,
      speed: spd,
      flow,
      vc,
      density,
      los,
      condition,
      quality: s?.qualityStatus || 'VALID'
    };
  }).sort((a, b) => b.vc - a.vc); // Sort by highest V/C ratio (most congested first)

  return (
    <div className="view-container traffic-analytics-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Corridor Traffic Analytics & Mobility Forecasting</h1>
          <p className="view-subtitle">
            Near-term speed forecasting, hydrodynamic state evaluation, and Level of Service (LOS) under canonical capacity standards.
          </p>
        </div>
        <div className="view-header-badges">
          <span className={`provenance-badge badge-${sourceMode.toLowerCase()}`}>
            {sourceMode}
          </span>
          <span className="provenance-badge badge-simulation">
            {policyStandard === 'INDO_HCM' ? 'IRC:106 PROFILE' : 'HCM 6TH PROFILE'}
          </span>
          <span className="provenance-badge badge-predicted">15-MIN XGBOOST</span>
        </div>
      </div>

      {/* Segment Selector & Policy Standard Bar */}
      <div className="analytics-filter-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <Filter size={15} className="text-muted" aria-hidden="true" />
          <span className="analytics-filter-label">
            Selected Road Segment
          </span>
          <div className="analytics-select-wrap">
            <select
              className="analytics-select"
              aria-label="Selected Road Segment"
              value={selectedSegmentId}
              onChange={(e) => setSelectedSegmentId(e.target.value)}
            >
              {roadSegments.map(seg => (
                <option key={seg.id} value={seg.id}>
                  {seg.name} ({seg.direction}, {seg.lanes} lanes)
                </option>
              ))}
            </select>
            <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
          </div>
        </div>

        {/* Policy Standard Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Sliders size={14} className="text-muted" aria-hidden="true" />
            <span className="analytics-filter-muted">
              LOS Standard {loadingLos ? '(evaluating...)' : ''}
            </span>
          </div>
          <div className="analytics-mode-switch" role="group" aria-label="LOS Capacity Standard">
            <button
              type="button"
              className={`analytics-mode-btn ${policyStandard === 'INDO_HCM' ? 'active' : ''}`}
              onClick={() => setPolicyStandard('INDO_HCM')}
              title="Indian Highway Capacity Manual (IRC:106 dual criteria)"
            >
              Indo-HCM (IRC:106)
            </button>
            <button
              type="button"
              className={`analytics-mode-btn ${policyStandard === 'US_HCM_6TH' ? 'active' : ''}`}
              onClick={() => setPolicyStandard('US_HCM_6TH')}
              title="US Highway Capacity Manual 6th Edition"
            >
              US HCM 6th Ed
            </button>
          </div>

          <div className="analytics-meta-pill">
            <Layers size={13} className="text-muted" aria-hidden="true" />
            <span>Speed Limit: {selectedSegment?.speedLimitKmh || 45} km/h</span>
          </div>
        </div>
      </div>

      {/* Corridor Summary Banner */}
      {corridorLosData?.corridorSummary && (
        <div
          className="corridor-aggregate-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            padding: '12px 16px',
            background: 'var(--bg-card)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)'
          }}
        >
          <div className="analytics-card-title-group">
            <span className="analytics-heading-icon" aria-hidden="true">
              <Activity size={14} />
            </span>
            <div>
              <span className="analytics-banner-kicker">
                Corridor Aggregate Condition ({policyStandard === 'INDO_HCM' ? 'IRC:106' : 'US HCM'})
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px', flexWrap: 'wrap' }}>
                {corridorLosData.corridorSummary.corridorLevelOfService ? (
                  <>
                    <span className={`los-badge los-${corridorLosData.corridorSummary.corridorLevelOfService.toLowerCase()}`}>
                      LOS {corridorLosData.corridorSummary.corridorLevelOfService}
                    </span>
                    <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text)' }}>
                      Avg Speed: {corridorLosData.corridorSummary.averageSpeedKmh != null ? `${corridorLosData.corridorSummary.averageSpeedKmh} km/h` : 'N/A'}
                    </span>
                    <span style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                      | Avg V/C: {corridorLosData.corridorSummary.averageVolumeCapacityRatio != null ? corridorLosData.corridorSummary.averageVolumeCapacityRatio.toFixed(2) : 'N/A'}
                    </span>
                    <span style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                      | Avg Density: {corridorLosData.corridorSummary.averageDensityVehKm != null ? `${corridorLosData.corridorSummary.averageDensityVehKm} veh/km` : 'N/A'}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="los-badge" style={{ background: 'rgba(100, 116, 139, 0.2)', color: '#94A3B8' }}>
                      LOS N/A
                    </span>
                    <span style={{ fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                      No segment telemetry available for corridor evaluation
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {corridorLosData.corridorSummary.criticalSegmentId && (
            <div style={{ fontSize: '12px', color: '#F59E0B', background: 'rgba(245, 158, 11, 0.1)', padding: '6px 12px', borderRadius: '4px', border: '1px solid rgba(245, 158, 11, 0.2)' }}>
              <strong>Critical Bottleneck:</strong> {corridorLosData.corridorSummary.criticalSegmentId.split(':').pop()}
            </div>
          )}
        </div>
      )}

      {/* Real-Time Signal Phase and Timing (SPaT) Controller Monitor */}
      <div className="analytics-card">
        <div className="analytics-card-header">
          <div className="analytics-card-title-group">
            <span className="analytics-heading-icon" aria-hidden="true">
              <Radio size={14} />
            </span>
            <span className="card-title">Real-Time Signal Phase and Timing (SPaT) Controller Monitor</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {/* Intersection Selector */}
            <div className="analytics-select-wrap">
              <select
                className="analytics-select analytics-select-compact"
                aria-label="Selected Intersection Controller"
                value={selectedIntersectionId}
                onChange={(e) => setSelectedIntersectionId(e.target.value)}
              >
                {intersections.length > 0 ? (
                  intersections.map((int) => (
                    <option key={int.id} value={int.id}>
                      {int.name} ({int.id.split(':').pop()})
                    </option>
                  ))
                ) : (
                  <>
                    <option value="urn:ngsi-ld:Intersection:PUNE:INT-VN-01">Intersection 01 (INT-VN-01)</option>
                    <option value="urn:ngsi-ld:Intersection:PUNE:INT-SN-01">Intersection 02 (INT-SN-01)</option>
                  </>
                )}
              </select>
              <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
            </div>

            <button
              type="button"
              className="analytics-action-btn"
              onClick={() => setShowWebsterModal(true)}
              title="Inspect Webster optimal cycle time and green splits"
            >
              <Sliders size={12} aria-hidden="true" />
              <span>Webster Plan</span>
            </button>

            {/* Freshness SLA Badge */}
            {spatData && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '4px 9px',
                  borderRadius: '12px',
                  border: `1px solid ${
                    spatData.freshnessStatus === 'VALID'
                      ? 'rgba(16, 185, 129, 0.4)'
                      : spatData.freshnessStatus === 'STALE'
                      ? 'rgba(245, 158, 11, 0.4)'
                      : 'rgba(239, 68, 68, 0.4)'
                  }`,
                  background:
                    spatData.freshnessStatus === 'VALID'
                      ? 'rgba(16, 185, 129, 0.1)'
                      : spatData.freshnessStatus === 'STALE'
                      ? 'rgba(245, 158, 11, 0.1)'
                      : 'rgba(239, 68, 68, 0.1)',
                  color:
                    spatData.freshnessStatus === 'VALID'
                      ? '#10B981'
                      : spatData.freshnessStatus === 'STALE'
                      ? '#F59E0B'
                      : '#EF4444'
                }}
              >
                {spatData.freshnessStatus === 'VALID' ? (
                  <CheckCircle2 size={12} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={12} aria-hidden="true" />
                )}
                SLA: {spatData.freshnessStatus} ({spatData.freshnessSeconds.toFixed(1)}s)
              </span>
            )}
          </div>
        </div>

        {spatData ? (
          <div className="spat-metrics-grid">
            {/* Visual Signal Aspect */}
            <div className="spat-metric-tile">
              <div className="spat-signal-housing" aria-hidden="true">
                <div
                  className={`spat-lamp ${spatData.phaseColor === 'RED' ? 'lamp-red' : ''}`}
                />
                <div
                  className={`spat-lamp ${spatData.phaseColor === 'YELLOW' || spatData.phaseColor === 'FLASHING_YELLOW' ? 'lamp-yellow' : ''}`}
                />
                <div
                  className={`spat-lamp ${spatData.phaseColor === 'GREEN' ? 'lamp-green' : ''}`}
                />
              </div>

              <div className="spat-metric-body">
                <span className="spat-metric-label">Active Aspect</span>
                <div className="spat-metric-inline">
                  <span
                    className="spat-metric-value"
                    style={{
                      color: spatData.phaseColor === 'GREEN' ? '#10B981' : spatData.phaseColor === 'YELLOW' || spatData.phaseColor === 'FLASHING_YELLOW' ? '#F59E0B' : '#EF4444'
                    }}
                  >
                    {spatData.phaseColor}
                  </span>
                  <span className="spat-phase-pill">Phase {spatData.activePhase}</span>
                </div>
              </div>
            </div>

            {/* Active Stage Name */}
            <div className="spat-metric-tile">
              <div className="spat-metric-body">
                <span className="spat-metric-label">Controlled Movement</span>
                <div className="spat-metric-inline">
                  <span className="spat-metric-title" title={spatData.activePhaseName}>
                    {spatData.activePhaseName}
                  </span>
                  <span className="spat-phase-pill">{spatData.controllerMode}</span>
                </div>
              </div>
            </div>

            {/* Countdown Timer */}
            <div className="spat-metric-tile">
              <Clock size={16} color="#2DD4BF" style={{ flexShrink: 0 }} aria-hidden="true" />
              <div className="spat-metric-body">
                <span className="spat-metric-label">Stage Countdown</span>
                <span className="spat-metric-countdown font-mono">
                  {spatData.timeToNextPhaseSec.toFixed(1)} <small>sec</small>
                </span>
              </div>
            </div>

            {/* Cycle Progress */}
            <div className="spat-metric-tile spat-cycle-tile">
              <div className="spat-cycle-header">
                <span className="spat-metric-label">Cycle Elapsed</span>
                <span className="spat-cycle-readout font-mono">
                  {spatData.elapsedCycleSec.toFixed(0)}s / {spatData.cycleLengthSec}s
                </span>
              </div>
              <div className="spat-cycle-track">
                <div
                  className="spat-cycle-fill"
                  style={{
                    width: `${Math.min(100, Math.max(0, (spatData.elapsedCycleSec / spatData.cycleLengthSec) * 100))}%`
                  }}
                />
              </div>
            </div>
          </div>
        ) : (
          <div style={{ padding: '16px', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '12px' }}>
            {loadingSpat ? 'Connecting to controller SPaT feed...' : 'No active SPaT controller telemetry available.'}
          </div>
        )}
      </div>

      {/* Main Grid: Forecast & Overview */}
      <div className="analytics-grid-two-col">
        {/* Left Column: Current State & Forecast Panel */}
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <Car size={14} />
              </span>
              <span className="card-title">Live State & Predictive Inference</span>
            </div>
            <span className={`provenance-badge badge-${sourceMode.toLowerCase()}`}>
              {sourceMode}
            </span>
          </div>

          <div className="quick-metrics-row traffic-kpi-grid">
            <div className="metric-box">
              <span className="metric-box-label">Observed Speed</span>
              <span className="metric-box-val" style={{ color: currentSpeed < 20 ? '#EF4444' : '#10B981' }}>
                {currentSpeed.toFixed(1)}
                <small>km/h</small>
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Flow Rate</span>
              <span className="metric-box-val">
                {Math.round(Number(canonicalRecord?.flowVehHr ?? currentFlow))}
                <small>vph</small>
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Density</span>
              <span className="metric-box-val">
                {activeDensity.toFixed(1)}
                <small>veh/km</small>
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">V/C Ratio</span>
              <span className="metric-box-val" style={{ color: activeVcRatio > 0.85 ? '#EF4444' : activeVcRatio > 0.7 ? '#F59E0B' : '#10B981' }}>
                {activeVcRatio.toFixed(2)}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Level of Service</span>
              <span className="metric-box-val" style={{ color: activeLosGrade === 'F' || activeLosGrade === 'E' ? '#EF4444' : activeLosGrade === 'D' || activeLosGrade === 'C' ? '#F59E0B' : '#10B981' }}>
                LOS {activeLosGrade}
              </span>
            </div>
          </div>

          {/* Operational Condition Description */}
          <div
            className="analytics-condition-box"
            style={{
              borderLeftColor: activeLosGrade === 'F' || activeLosGrade === 'E' ? '#EF4444' : activeLosGrade === 'D' || activeLosGrade === 'C' ? '#F59E0B' : '#10B981'
            }}
          >
            <strong style={{ color: 'var(--color-text)' }}>Operational State:</strong> {activeCondition}
          </div>

          {/* Integrated 15-Minute Forecast with Conformal & TreeSHAP */}
          {selectedSegment && (
            <ErrorBoundary componentName="Traffic Analytics Forecast">
              <ForecastPanel
                entityType="RoadSegment"
                entityId={selectedSegment.id}
                currentValue={currentSpeed}
              />
            </ErrorBoundary>
          )}
        </div>

        {/* Right Column: Corridor Congestion Rankings Table */}
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <TrendingUp size={14} />
              </span>
              <span className="card-title">Corridor Segment Health & Rankings</span>
            </div>
            <span className="analytics-meta-pill">
              {policyStandard === 'INDO_HCM' ? 'Ranked by V/C (IRC:106)' : 'Ranked by V/C (US HCM)'}
            </span>
          </div>

          <div className="table-responsive analytics-table-frame">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Segment</th>
                  <th>Dir</th>
                  <th className="num-col">Speed</th>
                  <th className="num-col">Flow</th>
                  <th className="num-col">V/C</th>
                  <th className="num-col">Density</th>
                  <th className="center-col">LOS</th>
                  <th className="center-col">Action</th>
                </tr>
              </thead>
              <tbody>
                {rankedSegments.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: '24px', color: 'var(--color-text-muted)' }}>
                      No corridor road segments available in current telemetry mode.
                    </td>
                  </tr>
                )}
                {rankedSegments.map(seg => {
                  const isSelected = seg.id === selectedSegmentId;
                  return (
                    <tr
                      key={seg.id}
                      className={isSelected ? 'row-selected' : ''}
                      onClick={() => setSelectedSegmentId(seg.id)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td>
                        <div className="analytics-seg-name">{seg.name}</div>
                        <div className="analytics-seg-id font-mono">{seg.id.split(':').pop()}</div>
                      </td>
                      <td>
                        <span className="dir-tag">{seg.direction}</span>
                      </td>
                      <td className="num-col">
                        <span style={{ fontWeight: 700, color: seg.speed < 20 ? '#EF4444' : seg.speed < 32 ? '#F59E0B' : '#10B981' }}>
                          {seg.speed.toFixed(1)}
                        </span>{' '}
                        <span className="table-unit">km/h</span>
                      </td>
                      <td className="num-col">
                        <span>{Math.round(seg.flow)}</span>{' '}
                        <span className="table-unit">vph</span>
                      </td>
                      <td className="num-col">
                        <span style={{ fontWeight: 600, color: seg.vc > 0.85 ? '#EF4444' : seg.vc > 0.70 ? '#F59E0B' : '#10B981' }}>
                          {seg.vc.toFixed(2)}
                        </span>
                      </td>
                      <td className="num-col">
                        <span>{seg.density.toFixed(1)}</span>{' '}
                        <span className="table-unit">k</span>
                      </td>
                      <td className="center-col">
                        <span className={`los-badge los-${seg.los.toLowerCase()}`}>
                          {seg.los}
                        </span>
                      </td>
                      <td className="center-col">
                        <button
                          type="button"
                          className={`btn-select-sm ${isSelected ? 'active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedSegmentId(seg.id);
                          }}
                        >
                          {isSelected ? 'Active' : 'Inspect'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="analytics-notice-box">
            <HelpCircle size={14} className="text-muted" />
            <span>
              <strong>Scientific Notice:</strong> Level of Service is evaluated using the selected capacity standard ({policyStandard === 'INDO_HCM' ? 'IRC:106 Indian Highway Capacity Manual dual criteria' : 'TRB Highway Capacity Manual 6th Edition'}). Speed forecasts are produced by calibrated gradient-boosted models with conformal uncertainty bounds. Does not imply physical actuation.
            </span>
          </div>
        </div>
      </div>

      {/* Webster Delay-Minimizing Timing Plan Modal */}
      <WebsterTimingModal
        isOpen={showWebsterModal}
        intersectionId={selectedIntersectionId}
        onClose={() => setShowWebsterModal(false)}
      />
    </div>
  );
};

