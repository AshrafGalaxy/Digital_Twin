import React, { useState, useEffect, useMemo } from 'react';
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
import {
  RoadSegmentAsset,
  EntityCurrentState,
  SourceMode,
  SPaTState,
  IntersectionAsset,
  StudyAreaTopology
} from '../../types/twin';
import { ForecastPanel } from '../ForecastPanel';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { SkeletonBlock } from '../common/Skeleton';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { useNotify } from '../common/NotificationContext';
import { WebsterTimingModal } from '../traffic/WebsterTimingModal';
import { extractStudyAreaMapEntities } from '../../utils/studyAreaGeoJson';
import {
  fetchCorridorLOS,
  CorridorLOSResponse,
  SegmentLOSRecord,
  fetchIntersectionSPaT,
  fetchIntersections
} from '../../services/api';

type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface LosThresholdRow {
  grade: string;
  maxVc: number;
  minSpeedRatio: number;
  condition: string;
}

const INDO_HCM_FALLBACK_THRESHOLDS: LosThresholdRow[] = [
  { grade: 'A', maxVc: 0.35, minSpeedRatio: 0.90, condition: 'Free flow: low density, maneuvers completely unhindered.' },
  { grade: 'B', maxVc: 0.50, minSpeedRatio: 0.80, condition: 'Reasonably free flow: minor restriction on maneuvering.' },
  { grade: 'C', maxVc: 0.70, minSpeedRatio: 0.60, condition: 'Stable flow: maneuvers noticeably restricted by traffic platoons.' },
  { grade: 'D', maxVc: 0.85, minSpeedRatio: 0.45, condition: 'Approaching unstable flow: high density, queues form at signals.' },
  { grade: 'E', maxVc: 1.00, minSpeedRatio: 0.30, condition: 'Unstable flow: operation at or near corridor design capacity.' },
  { grade: 'F', maxVc: Number.POSITIVE_INFINITY, minSpeedRatio: 0.0, condition: 'Forced or breakdown flow: severe queue spillback, stop-and-go conditions.' }
];

const US_HCM_FALLBACK_THRESHOLDS: LosThresholdRow[] = [
  { grade: 'A', maxVc: 0.30, minSpeedRatio: 0.85, condition: 'Free flow: optimal arterial travel speeds.' },
  { grade: 'B', maxVc: 0.50, minSpeedRatio: 0.67, condition: 'Stable flow: slight delay at signalized intersections.' },
  { grade: 'C', maxVc: 0.75, minSpeedRatio: 0.50, condition: 'Stable flow: noticeable progression delays, acceptable travel times.' },
  { grade: 'D', maxVc: 0.90, minSpeedRatio: 0.40, condition: 'Approaching capacity: long delays at major intersections.' },
  { grade: 'E', maxVc: 1.00, minSpeedRatio: 0.30, condition: 'At capacity: unstable flow, extensive intersection queuing.' },
  { grade: 'F', maxVc: Number.POSITIVE_INFINITY, minSpeedRatio: 0.0, condition: 'Breakdown flow: demand exceeds capacity, extensive queue spillback.' }
];

const LOS_GRADE_ORDER: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 };

function evaluateDualCriteriaFallbackLos(
  speedKmh: number,
  vcRatio: number,
  freeFlowSpeedKmh: number,
  policyStandard: 'INDO_HCM' | 'US_HCM_6TH'
): { grade: string; condition: string } {
  const thresholds = policyStandard === 'US_HCM_6TH' ? US_HCM_FALLBACK_THRESHOLDS : INDO_HCM_FALLBACK_THRESHOLDS;
  const speedRatio = Math.max(0, speedKmh) / Math.max(freeFlowSpeedKmh, 1);

  const vcRow = thresholds.find((t) => vcRatio <= t.maxVc) || thresholds[thresholds.length - 1];
  const spdRow = thresholds.find((t) => speedRatio >= t.minSpeedRatio) || thresholds[thresholds.length - 1];
  const worseRow = (LOS_GRADE_ORDER[vcRow.grade] ?? 6) >= (LOS_GRADE_ORDER[spdRow.grade] ?? 6) ? vcRow : spdRow;
  return { grade: worseRow.grade, condition: worseRow.condition };
}

function getSpeedRatioColor(speedKmh: number, freeFlowSpeedKmh: number): string {
  const ratio = Math.max(0, speedKmh) / Math.max(freeFlowSpeedKmh, 1);
  if (ratio < 0.45) return 'var(--color-danger)';
  if (ratio < 0.70) return 'var(--color-warning)';
  return 'var(--color-success)';
}

interface TrafficAnalyticsViewProps {
  roadSegments: RoadSegmentAsset[];
  intersections?: IntersectionAsset[];
  activeStudyArea?: StudyAreaTopology | null;
  liveStates: Record<string, EntityCurrentState>;
  sourceMode: SourceMode;
  streamState?: ConnectionState;
  liveSpatUpdates?: Record<string, { data: SPaTState; fetchedAtMs: number }>;
}

export const TrafficAnalyticsView: React.FC<TrafficAnalyticsViewProps> = ({
  roadSegments,
  intersections: propIntersections,
  activeStudyArea = null,
  liveStates,
  sourceMode,
  streamState,
  liveSpatUpdates
}) => {
  const notify = useNotify();
  const [fetchedIntersections, setFetchedIntersections] = useState<IntersectionAsset[]>([]);

  const customAssets = useMemo(
    () => (activeStudyArea ? extractStudyAreaMapEntities(activeStudyArea) : null),
    [activeStudyArea]
  );

  const scopedSegments = useMemo(() => {
    if (customAssets && customAssets.roadSegments.length > 0) {
      return customAssets.roadSegments;
    }
    return roadSegments;
  }, [customAssets, roadSegments]);

  const scopedIntersections = useMemo(() => {
    if (customAssets && customAssets.intersections.length > 0) {
      return customAssets.intersections;
    }
    if (propIntersections && propIntersections.length > 0) {
      return propIntersections;
    }
    return fetchedIntersections;
  }, [customAssets, propIntersections, fetchedIntersections]);

  const [selectedSegmentId, setSelectedSegmentId] = useState<string>(
    () => scopedSegments[0]?.id || ''
  );
  const [selectedIntersectionId, setSelectedIntersectionId] = useState<string>(
    () => scopedIntersections[0]?.id || ''
  );
  const [showWebsterModal, setShowWebsterModal] = useState<boolean>(false);
  const [spatData, setSpatData] = useState<SPaTState | null>(null);
  const [loadingSpat, setLoadingSpat] = useState<boolean>(false);
  const [policyStandard, setPolicyStandard] = useState<'INDO_HCM' | 'US_HCM_6TH'>('INDO_HCM');
  const [corridorLosData, setCorridorLosData] = useState<CorridorLOSResponse | null>(null);
  const [loadingLos, setLoadingLos] = useState<boolean>(false);

  // Sync selected road segment whenever active study area or segment list changes
  useEffect(() => {
    if (scopedSegments.length === 0) {
      if (selectedSegmentId !== '') {
        setSelectedSegmentId('');
      }
      return;
    }
    if (!scopedSegments.some((s) => s.id === selectedSegmentId)) {
      setSelectedSegmentId(scopedSegments[0].id);
    }
  }, [scopedSegments, activeStudyArea?.studyAreaId, selectedSegmentId]);

  // Load available intersections dynamically
  useEffect(() => {
    let isMounted = true;
    fetchIntersections()
      .then((data) => {
        if (isMounted && data && data.length > 0) {
          setFetchedIntersections(data);
        }
      })
      .catch((err) => console.debug('Failed to load intersections for selector:', err));
    return () => {
      isMounted = false;
    };
  }, []);

  // Sync selected intersection whenever active study area or fetched intersection list changes
  useEffect(() => {
    if (scopedIntersections.length === 0) {
      if (selectedIntersectionId !== '') {
        setSelectedIntersectionId('');
      }
      return;
    }
    if (!scopedIntersections.some((ix) => ix.id === selectedIntersectionId)) {
      setSelectedIntersectionId(scopedIntersections[0].id);
    }
  }, [scopedIntersections, activeStudyArea?.studyAreaId, selectedIntersectionId]);

  // Poll real-time Signal Phase and Timing (SPaT) telemetry
  useEffect(() => {
    if (!selectedIntersectionId) {
      setSpatData(null);
      return;
    }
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
        if (isMounted) {
          setSpatData(null);
        }
      } finally {
        if (isMounted) setLoadingSpat(false);
      }
    };

    loadSPaT();
    // Rely on WebSocket SPAT_PHASE_CHANGED when connected; fall back to 15s visible REST polling when offline.
    const interval = streamState !== 'connected'
      ? setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          loadSPaT();
        }, 15000)
      : null;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadSPaT();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      isMounted = false;
      if (interval !== null) clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [selectedIntersectionId, streamState]);

  // Apply live WebSocket SPaT pushes to selected intersection immediately
  useEffect(() => {
    if (!selectedIntersectionId || !liveSpatUpdates) return;
    const liveEntry = liveSpatUpdates[selectedIntersectionId];
    if (!liveEntry?.data) return;
    setSpatData((prev) => ({
      ...(prev || {}),
      ...liveEntry.data,
      controllerMode: liveEntry.data.controllerMode ?? prev?.controllerMode ?? 'ACTUATED',
      freshnessSeconds: liveEntry.data.freshnessSeconds ?? 1.0,
    }));
  }, [selectedIntersectionId, liveSpatUpdates]);

  // Fetch canonical corridor LOS from backend engine scoped to active study area
  useEffect(() => {
    let isMounted = true;
    const loadLOS = async () => {
      try {
        setLoadingLos(true);
        const data = await fetchCorridorLOS(
          policyStandard,
          sourceMode,
          activeStudyArea?.studyAreaId || null
        );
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
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadLOS();
    }, 30000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadLOS();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      isMounted = false;
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [policyStandard, sourceMode, activeStudyArea?.studyAreaId]);

  const selectedSegment = scopedSegments.find(s => s.id === selectedSegmentId) || scopedSegments[0];
  const selectedIntersection = scopedIntersections.find(ix => ix.id === selectedIntersectionId);
  const currentState = selectedSegment ? liveStates[selectedSegment.id] : null;
  // Find canonical segment record if available
  const canonicalRecord: SegmentLOSRecord | undefined = corridorLosData?.segments?.find(
    s => s.segmentId === selectedSegmentId || s.segmentId.endsWith(selectedSegmentId)
  );
  const rawSpeed = canonicalRecord?.speedKmh ?? currentState?.metrics?.averageSpeedKmh ?? null;
  const rawFlow = canonicalRecord?.flowVehHr ?? currentState?.metrics?.vehicleFlowPerHour ?? null;
  const hasObservedTelemetry = typeof rawSpeed === 'number' || typeof rawFlow === 'number';
  const currentSpeed = typeof rawSpeed === 'number' ? rawSpeed : 0;
  const currentFlow = typeof rawFlow === 'number' ? rawFlow : 0;
  const segFreeFlow = canonicalRecord?.freeFlowSpeedKmh || selectedSegment?.freeFlowSpeedKmh || selectedSegment?.speedLimitKmh || 45;
  const segCapacity = canonicalRecord?.capacityVehHr || selectedSegment?.capacityVehPerHour || (selectedSegment?.lanes ? selectedSegment.lanes * 1200 : 3600);

  const activeVcRatio = hasObservedTelemetry
    ? (canonicalRecord?.volumeCapacityRatio ?? (currentFlow / Math.max(segCapacity, 1)))
    : null;
  const activeDensity = hasObservedTelemetry
    ? (canonicalRecord?.densityVehKm ?? (currentSpeed >= 1 ? currentFlow / currentSpeed : 0))
    : null;
  const fallbackEval = hasObservedTelemetry
    ? evaluateDualCriteriaFallbackLos(currentSpeed, activeVcRatio ?? 0, segFreeFlow, policyStandard)
    : null;
  const activeLosGrade = hasObservedTelemetry
    ? (canonicalRecord?.levelOfService || fallbackEval?.grade || 'F')
    : 'N/A';
  const activeCondition = !hasObservedTelemetry
    ? (streamState === 'disconnected'
      ? 'Backend telemetry offline. No active speed or flow packet.'
      : 'Awaiting telemetry payload for selected road segment.')
    : canonicalRecord?.operationalCondition || fallbackEval?.condition || 'Operational state nominal.';

  // Rank segments using canonical records if available, otherwise live telemetry
  const rankedSegments = [...scopedSegments].map(seg => {
    const s = liveStates[seg.id];
    const rec = corridorLosData?.segments?.find(
      r => r.segmentId === seg.id || r.segmentId.endsWith(seg.id)
    );

    const stateSpeed = typeof s?.metrics?.averageSpeedKmh === 'number' ? s.metrics.averageSpeedKmh : null;
    const stateFlow = typeof s?.metrics?.vehicleFlowPerHour === 'number' ? s.metrics.vehicleFlowPerHour : null;
    const segHasTelemetry = Boolean(rec || stateSpeed !== null || stateFlow !== null);
    const freeFlow = rec?.freeFlowSpeedKmh || seg.freeFlowSpeedKmh || seg.speedLimitKmh || 45;
    const capacity = rec?.capacityVehHr || seg.capacityVehPerHour || (seg.lanes ? seg.lanes * 1200 : 3600);

    if (!segHasTelemetry) {
      return {
        ...seg,
        freeFlowSpeed: freeFlow,
        speed: null as number | null,
        flow: null as number | null,
        vc: null as number | null,
        density: null as number | null,
        los: 'N/A',
        condition: streamState === 'disconnected' ? 'Backend telemetry offline.' : 'Awaiting telemetry.',
        quality: s?.qualityStatus || 'UNAVAILABLE'
      };
    }

    const spd = rec?.speedKmh ?? stateSpeed ?? 0;
    const flow = rec?.flowVehHr ?? stateFlow ?? 0;
    const vc = rec?.volumeCapacityRatio ?? (flow / Math.max(capacity, 1));
    const density = rec?.densityVehKm ?? (spd >= 1 ? flow / spd : 0);
    const fb = evaluateDualCriteriaFallbackLos(spd, vc, freeFlow, policyStandard);
    const los = rec?.levelOfService || fb.grade;
    const condition = rec?.operationalCondition || fb.condition;

    return {
      ...seg,
      freeFlowSpeed: freeFlow,
      speed: spd,
      flow,
      vc,
      density,
      los,
      condition,
      quality: s?.qualityStatus || 'VALID'
    };
  }).sort((a, b) => (b.vc ?? -1) - (a.vc ?? -1)); // Sort observed segments by highest V/C first

  return (
    <div className="view-container traffic-analytics-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Traffic &amp; Mobility</h1>
          <p className="view-subtitle">
            Corridor speeds, signal timing, and near-term traffic forecasts.
          </p>
        </div>
        <div className="view-header-badges">
          <CaveatNoticePill
            icon="info"
            label="Details"
            title="Traffic Model &amp; Policy Details"
            message={`Telemetry: ${sourceMode} | LOS Standard: ${policyStandard === 'INDO_HCM' ? 'Indo-HCM (IRC:106 dual criteria)' : 'US HCM 6th Edition'} | Forecast: 15-Min XGBoost. Outputs are advisory decision support only and do not actuate physical traffic signal controllers.`}
          />
        </div>
      </div>

      {/* Segment Selector & Policy Standard Bar */}
      <div className="analytics-filter-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <Filter size={15} className="text-muted" aria-hidden="true" />
          <span className="analytics-filter-label">
            Road Segment
          </span>
          <div className="analytics-select-wrap">
            <select
              className="analytics-select"
              aria-label="Selected Road Segment"
              value={selectedSegmentId}
              onChange={(e) => setSelectedSegmentId(e.target.value)}
            >
              {scopedSegments.map(seg => (
                <option key={seg.id} value={seg.id}>
                  {seg.name} ({seg.direction}, {seg.lanes} lanes)
                </option>
              ))}
            </select>
            <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
          </div>
        </div>

        {/* Policy Standard Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span className="analytics-filter-muted">
            LOS Standard{loadingLos ? ' (updating...)' : ':'}
          </span>
          <div
            className="analytics-mode-switch"
            role="group"
            aria-label="LOS Capacity Standard"
            style={{ height: '28px', boxSizing: 'border-box', alignItems: 'center' }}
          >
            <button
              type="button"
              className={`analytics-mode-btn ${policyStandard === 'INDO_HCM' ? 'active' : ''}`}
              style={{ height: '22px', padding: '0 9px', fontSize: '11.5px' }}
              onClick={() => {
                if (policyStandard !== 'INDO_HCM') {
                  setPolicyStandard('INDO_HCM');
                  notify.info('LOS Standard: Indo-HCM (IRC:106)', 'Evaluating arterial LOS using IRC:106-1990 dual criteria.');
                }
              }}
              title="Indian Highway Capacity Manual (IRC:106 dual criteria)"
            >
              Indo-HCM (IRC:106)
            </button>
            <button
              type="button"
              className={`analytics-mode-btn ${policyStandard === 'US_HCM_6TH' ? 'active' : ''}`}
              style={{ height: '22px', padding: '0 9px', fontSize: '11.5px' }}
              onClick={() => {
                if (policyStandard !== 'US_HCM_6TH') {
                  setPolicyStandard('US_HCM_6TH');
                  notify.info('LOS Standard: US HCM 6th Ed', 'Evaluating arterial LOS using HCM 6th Edition free-flow speed ratio.');
                }
              }}
              title="US Highway Capacity Manual 6th Edition"
            >
              US HCM 6th Ed
            </button>
          </div>

          <div className="analytics-meta-pill" style={{ height: '28px', padding: '0 10px', fontSize: '11.5px' }}>
            <Layers size={12} className="text-muted" aria-hidden="true" />
            <span>Limit: {selectedSegment?.speedLimitKmh || 45} km/h</span>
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
                Corridor Overview ({policyStandard === 'INDO_HCM' ? 'IRC:106' : 'US HCM'})
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '3px', flexWrap: 'wrap' }}>
                {corridorLosData.corridorSummary.corridorLevelOfService ? (
                  <>
                    <span className={`los-badge los-${corridorLosData.corridorSummary.corridorLevelOfService.toLowerCase()}`}>
                      LOS {corridorLosData.corridorSummary.corridorLevelOfService}
                    </span>
                    <span style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--color-text)' }}>
                      Avg Speed: <span className="font-mono">{corridorLosData.corridorSummary.averageSpeedKmh != null ? `${corridorLosData.corridorSummary.averageSpeedKmh} km/h` : 'N/A'}</span>
                    </span>
                    <span style={{ fontSize: '12.5px', color: 'var(--color-text-secondary)' }}>
                      Avg V/C: <span className="font-mono">{corridorLosData.corridorSummary.averageVolumeCapacityRatio != null ? corridorLosData.corridorSummary.averageVolumeCapacityRatio.toFixed(2) : 'N/A'}</span>
                    </span>
                    <span style={{ fontSize: '12.5px', color: 'var(--color-text-secondary)' }}>
                      Avg Density: <span className="font-mono">{corridorLosData.corridorSummary.averageDensityVehKm != null ? `${corridorLosData.corridorSummary.averageDensityVehKm} veh/km` : 'N/A'}</span>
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
            <span className="card-title">Signal Timing (SPaT) Monitor</span>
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
                {scopedIntersections.length > 0 ? (
                  scopedIntersections.map((int) => (
                    <option key={int.id} value={int.id}>
                      {int.name} ({int.id.split(':').pop()})
                    </option>
                  ))
                ) : (
                  <option value="">No intersections registered</option>
                )}
              </select>
              <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
            </div>

            <button
              type="button"
              className="analytics-action-btn"
              disabled={!selectedIntersectionId}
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
                  height: '24px',
                  lineHeight: 1,
                  boxSizing: 'border-box',
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '0 9px',
                  borderRadius: '4px',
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
        ) : loadingSpat ? (
          <div
            className="spat-metrics-grid"
            role="status"
            aria-live="polite"
            aria-busy="true"
            aria-label="Connecting to controller SPaT feed"
          >
            <div className="spat-metric-tile">
              <div className="spat-signal-housing" aria-hidden="true">
                <div className="spat-lamp" />
                <div className="spat-lamp" />
                <div className="spat-lamp" />
              </div>
              <div className="spat-metric-body">
                <span className="spat-metric-label">Active Aspect</span>
                <div className="spat-metric-inline">
                  <SkeletonBlock width="64px" height="16px" radius="4px" />
                  <SkeletonBlock width="58px" height="16px" radius="999px" />
                </div>
              </div>
            </div>
            <div className="spat-metric-tile">
              <div className="spat-metric-body">
                <span className="spat-metric-label">Controlled Movement</span>
                <div className="spat-metric-inline">
                  <SkeletonBlock width="128px" height="16px" radius="4px" />
                  <SkeletonBlock width="68px" height="16px" radius="999px" />
                </div>
              </div>
            </div>
            <div className="spat-metric-tile">
              <Clock size={16} color="#2DD4BF" style={{ flexShrink: 0 }} aria-hidden="true" />
              <div className="spat-metric-body">
                <span className="spat-metric-label">Stage Countdown</span>
                <SkeletonBlock width="58px" height="18px" radius="4px" />
              </div>
            </div>
            <div className="spat-metric-tile spat-cycle-tile">
              <div className="spat-cycle-header">
                <span className="spat-metric-label">Cycle Elapsed</span>
                <SkeletonBlock width="64px" height="13px" radius="4px" />
              </div>
              <div className="spat-cycle-track">
                <SkeletonBlock width="100%" height="6px" radius="3px" />
              </div>
            </div>
          </div>
        ) : (
          <div style={{ padding: '16px', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '12px' }}>
            {streamState === 'disconnected'
              ? 'Backend offline: controller SPaT feed unavailable.'
              : 'No active SPaT controller telemetry available.'}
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
              <span
                className="metric-box-val"
                style={{
                  color: !hasObservedTelemetry
                    ? 'var(--color-text-muted)'
                    : getSpeedRatioColor(currentSpeed, segFreeFlow)
                }}
              >
                {hasObservedTelemetry ? currentSpeed.toFixed(1) : '--'}
                {hasObservedTelemetry && <small>km/h</small>}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Flow Rate</span>
              <span className="metric-box-val">
                {hasObservedTelemetry ? Math.round(currentFlow) : '--'}
                {hasObservedTelemetry && <small>vph</small>}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Density</span>
              <span className="metric-box-val">
                {activeDensity !== null ? activeDensity.toFixed(1) : '--'}
                {activeDensity !== null && <small>veh/km</small>}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">V/C Ratio</span>
              <span
                className="metric-box-val"
                style={{
                  color: activeVcRatio === null
                    ? 'var(--color-text-muted)'
                    : activeVcRatio > 0.85
                    ? 'var(--color-danger)'
                    : activeVcRatio > 0.7
                    ? 'var(--color-warning)'
                    : 'var(--color-success)'
                }}
              >
                {activeVcRatio !== null ? activeVcRatio.toFixed(2) : '--'}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-box-label">Level of Service</span>
              <span
                className="metric-box-val"
                style={{
                  color: activeLosGrade === 'N/A'
                    ? 'var(--color-text-muted)'
                    : activeLosGrade === 'F' || activeLosGrade === 'E'
                    ? 'var(--color-danger)'
                    : activeLosGrade === 'D' || activeLosGrade === 'C'
                    ? 'var(--color-warning)'
                    : 'var(--color-success)'
                }}
              >
                {activeLosGrade === 'N/A' ? 'N/A' : `LOS ${activeLosGrade}`}
              </span>
            </div>
          </div>

          {/* Operational Condition Description */}
          <div
            className="analytics-condition-box"
            style={{
              borderLeftColor: activeLosGrade === 'N/A'
                ? 'var(--color-border-strong)'
                : activeLosGrade === 'F' || activeLosGrade === 'E'
                ? 'var(--color-danger)'
                : activeLosGrade === 'D' || activeLosGrade === 'C'
                ? 'var(--color-warning)'
                : 'var(--color-success)'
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
                currentValue={hasObservedTelemetry ? currentSpeed : undefined}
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
                        {seg.speed !== null ? (
                          <>
                            <span style={{ fontWeight: 700, color: getSpeedRatioColor(seg.speed, seg.freeFlowSpeed) }}>
                              {seg.speed.toFixed(1)}
                            </span>{' '}
                            <span className="table-unit">km/h</span>
                          </>
                        ) : (
                          <span style={{ color: 'var(--color-text-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="num-col">
                        {seg.flow !== null ? (
                          <>
                            <span>{Math.round(seg.flow)}</span>{' '}
                            <span className="table-unit">vph</span>
                          </>
                        ) : (
                          <span style={{ color: 'var(--color-text-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="num-col">
                        {seg.vc !== null ? (
                          <span style={{ fontWeight: 600, color: seg.vc > 0.85 ? 'var(--color-danger)' : seg.vc > 0.70 ? 'var(--color-warning)' : 'var(--color-success)' }}>
                            {seg.vc.toFixed(2)}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--color-text-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="num-col">
                        {seg.density !== null ? (
                          <>
                            <span>{seg.density.toFixed(1)}</span>{' '}
                            <span className="table-unit">veh/km</span>
                          </>
                        ) : (
                          <span style={{ color: 'var(--color-text-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="center-col">
                        {seg.los === 'N/A' ? (
                          <span
                            className="los-badge"
                            style={{ background: 'rgba(100, 116, 139, 0.16)', color: 'var(--color-text-muted)' }}
                          >
                            N/A
                          </span>
                        ) : (
                          <span className={`los-badge los-${seg.los.toLowerCase()}`}>
                            {seg.los}
                          </span>
                        )}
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
        intersectionName={selectedIntersection?.name}
        onClose={() => setShowWebsterModal(false)}
      />
    </div>
  );
};

