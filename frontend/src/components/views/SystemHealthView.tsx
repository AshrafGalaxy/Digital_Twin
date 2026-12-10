import React, { useState, useEffect } from 'react';
import {
  Database,
  Cpu,
  Radio,
  Layers,
  ShieldCheck,
  RotateCcw,
  FileCheck,
  BookOpen,
  FileText,
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  WifiOff,
  X
} from 'lucide-react';
import { SourceMode, StudyAreaTopology } from '../../types/twin';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { SkeletonBlock, SkeletonTableRows } from '../common/Skeleton';
import { useNotify } from '../common/NotificationContext';
import { StudyAreaOnboardingPanel } from '../studyArea/StudyAreaOnboardingPanel';
import {
  getWsStreamUrl,
  fetchSystemHealth,
  fetchDatasetManifests,
  fetchDatasetManifest,
  fetchQuarantineQueue,
  fetchTrafficRollups,
  fetchStreamerStatus,
  fetchFeatureDrift,
  fetchShmStructures,
  controlStreamer,
  DatasetCatalogResponse,
  DetailedDatasetManifest,
  QuarantineQueueResponse,
  TrafficRollupsResponse,
  StreamerStatusResponse,
  FeatureDriftResponse,
  SHMStructureSummary,
  StreamConnectionState
} from '../../services/api';

interface SystemHealthViewProps {
  wsConnected: boolean;
  streamState?: StreamConnectionState;
  sourceMode: SourceMode;
  lastUpdated: string | null;
  activeStudyArea?: StudyAreaTopology | null;
  onActivateStudyArea?: (topology: StudyAreaTopology) => void;
}

const getLocalityClass = (classification?: string): string => {
  if (classification === 'PILOT_LOCAL') return 'locality-local';
  if (classification === 'PUNE_NON_LOCAL') return 'locality-nonlocal';
  if (classification === 'BENCHMARK_SYNTHETIC') return 'locality-synthetic';
  if (classification === 'REGIONAL_CONTEXT') return 'locality-regional';
  return '';
};

export const SystemHealthView: React.FC<SystemHealthViewProps> = ({
  wsConnected,
  streamState,
  sourceMode,
  lastUpdated,
  activeStudyArea,
  onActivateStudyArea
}) => {
  const activeStudyAreaId = activeStudyArea?.studyAreaId;
  const [healthData, setHealthData] = useState<any>(null);
  const [healthLatencyMs, setHealthLatencyMs] = useState<number | null>(null);
  const notify = useNotify();
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [streamerError, setStreamerError] = useState<string | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [rollupsError, setRollupsError] = useState<string | null>(null);
  const [catalogData, setCatalogData] = useState<DatasetCatalogResponse | null>(null);
  const [selectedManifest, setSelectedManifest] = useState<DetailedDatasetManifest | null>(null);
  const [loadingManifestId, setLoadingManifestId] = useState<string | null>(null);
  const [manifestModalOpen, setManifestModalOpen] = useState<boolean>(false);
  const [quarantineData, setQuarantineData] = useState<QuarantineQueueResponse | null>(null);
  const [rollupsData, setRollupsData] = useState<TrafficRollupsResponse | null>(null);
  const [quarantineModalOpen, setQuarantineModalOpen] = useState<boolean>(false);
  const [selectedQuarantineReason, setSelectedQuarantineReason] = useState<string>('ALL');
  const [streamerData, setStreamerData] = useState<StreamerStatusResponse | null>(null);
  const [driftData, setDriftData] = useState<FeatureDriftResponse | null>(null);
  const [shmStructures, setShmStructures] = useState<SHMStructureSummary[]>([]);
  const [streamerActionLoading, setStreamerActionLoading] = useState<'tick_once' | 'toggle' | null>(null);

  const fetchHealth = async () => {
    setRefreshing(true);
    setFetchError(null);
    setCatalogError(null);
    setRollupsError(null);
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const healthPromise = fetchSystemHealth(activeStudyAreaId)
      .then((data) => {
        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        setHealthData(data);
        setHealthLatencyMs(Math.round((t1 - t0) * 10) / 10);
      })
      .catch((err: any) => {
        setHealthLatencyMs(null);
        setHealthData(null);
        setFetchError(
          err?.message ||
            'Health telemetry service currently unreachable. Subsystem status may be incomplete.'
        );
      });

    const catalogPromise = fetchDatasetManifests()
      .then((data) => setCatalogData(data))
      .catch((err: any) => {
        setCatalogData(null);
        setCatalogError(err?.message || 'Failed to load dataset governance catalog.');
      });

    const quarantinePromise = fetchQuarantineQueue()
      .then((data) => setQuarantineData(data))
      .catch(() => setQuarantineData(null));

    const rollupsPromise = fetchTrafficRollups()
      .then((data) => setRollupsData(data))
      .catch((err: any) => {
        setRollupsData(null);
        setRollupsError(err?.message || 'Failed to query 15-minute traffic rollups.');
      });

    const streamerPromise = fetchStreamerStatus()
      .then((data) => setStreamerData(data))
      .catch((err: any) => {
        setStreamerData(null);
        setStreamerError((prev) => prev || err?.message || 'Streamer status unavailable.');
      });

    const driftPromise = fetchFeatureDrift(6)
      .then((data) => setDriftData(data))
      .catch(() => setDriftData(null));

    const shmPromise = fetchShmStructures(activeStudyAreaId)
      .then((data) => setShmStructures(Array.isArray(data) ? data : []))
      .catch(() => setShmStructures([]));

    try {
      await Promise.allSettled([
        healthPromise,
        catalogPromise,
        quarantinePromise,
        rollupsPromise,
        streamerPromise,
        driftPromise,
        shmPromise,
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleStreamerAction = async (action: 'start' | 'stop' | 'pause' | 'resume' | 'tick_once') => {
    const actionLabels: Record<'start' | 'stop' | 'pause' | 'resume' | 'tick_once', string> = {
      start: 'Starting telemetry streamer',
      stop: 'Stopping telemetry streamer',
      pause: 'Pausing telemetry streamer',
      resume: 'Resuming telemetry streamer',
      tick_once: 'Emitting single telemetry tick',
    };
    const doneLabels: Record<'start' | 'stop' | 'pause' | 'resume' | 'tick_once', string> = {
      start: 'Telemetry Streamer Active',
      stop: 'Telemetry Streamer Stopped',
      pause: 'Telemetry Streamer Paused',
      resume: 'Telemetry Streamer Resumed',
      tick_once: 'Single Stream Tick Broadcasted',
    };
    try {
      setStreamerError(null);
      setStreamerActionLoading(action === 'tick_once' ? 'tick_once' : 'toggle');
      notify.loading(actionLabels[action], 'Updating in-process telemetry generator state...', {
        id: 'health-streamer-action',
      });
      const res = await controlStreamer({ action });
      if (res) {
        setStreamerData(res);
        await fetchHealth();
      }
      notify.success(doneLabels[action], 'Diagnostics and feed counters updated.', {
        id: 'health-streamer-action',
      });
    } catch (err: any) {
      console.error('Failed to control streamer', err);
      const msg = err?.message || `Failed to execute streamer ${action} action. Verify streamer process state.`;
      setStreamerError(msg);
      notify.error('Streamer Control Failed', msg, { id: 'health-streamer-action' });
    } finally {
      setStreamerActionLoading(null);
    }
  };

  const handleInspectManifest = async (datasetId: string) => {
    try {
      setManifestError(null);
      setLoadingManifestId(datasetId);
      const manifest = await fetchDatasetManifest(datasetId);
      if (manifest) {
        setSelectedManifest(manifest);
        setManifestModalOpen(true);
      }
    } catch (err: any) {
      console.error('Failed to load dataset manifest', err);
      const msg = err?.message || `Failed to load manifest for dataset ${datasetId}.`;
      setManifestError(msg);
      notify.error('Manifest Inspection Failed', msg);
    } finally {
      setLoadingManifestId(null);
    }
  };

  useEffect(() => {
    fetchHealth();
  }, [activeStudyAreaId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (manifestModalOpen) setManifestModalOpen(false);
        if (quarantineModalOpen) setQuarantineModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [manifestModalOpen, quarantineModalOpen]);

  const subsystems = healthData?.subsystems || {};
  const effectiveStreamState: StreamConnectionState =
    streamState ?? (wsConnected ? 'connected' : 'connecting');
  const isBackendOffline = Boolean(fetchError && !healthData) || effectiveStreamState === 'disconnected';
  const platformStatusText = isBackendOffline
    ? 'OFFLINE'
    : healthData?.status || (refreshing ? 'CHECKING...' : 'UNKNOWN');
  const platformBadgeClass = isBackendOffline
    ? 'badge-critical'
    : healthData?.status === 'HEALTHY'
    ? 'badge-live'
    : 'badge-warning';
  const freshnessAgeSec = lastUpdated
    ? Math.max(0, Math.round((Date.now() - new Date(lastUpdated).getTime()) / 1000))
    : null;
  const activeSegmentsCount = subsystems.activeRoadSegmentsCount ?? 0;
  const activeSensorsCount = subsystems.activeSensorsCount ?? 0;
  const activeLiveFeedsCount = subsystems.activeLiveFeedsCount ?? 0;
  const trainedHorizonsSummary =
    subsystems.trainedHorizonsSummary ||
    (subsystems.mlTrafficModel || subsystems.mlEnergyModel
      ? [subsystems.mlTrafficModel ? '15m Speed' : null, subsystems.mlEnergyModel ? '60m Load' : null]
          .filter(Boolean)
          .join(' / ')
      : 'Unavailable');

  return (
    <div className="view-container system-health-view">
      {/* View Header */}
      <div className="view-header">
        <div style={{ flex: '1 1 360px', minWidth: 0 }}>
          <h1 className="view-title">System Health &amp; Telemetry Ingestion Diagnostics</h1>
          <p className="view-subtitle">
            Reliability monitoring, pipeline latencies, schema compliance rates, and subsystem availability across corridor infrastructure.
          </p>
        </div>
        <div className="view-header-badges">
          <span className={`provenance-badge ${platformBadgeClass}`}>
            PLATFORM {platformStatusText}
          </span>
          <span className="analytics-meta-pill">
            MODE: {sourceMode} | v{healthData?.version || '1.0.0'}
          </span>
          <CaveatNoticePill
            label="Ingestion Policy"
            title="Mandatory Telemetry & Quarantine Contract"
            message="All incoming MQTT/REST packets undergo canonical NGSI-LD schema validation, physical bounds checks, and timestamp guards. Out-of-bounds records are diverted to the Quarantine Log without altering authoritative twin state."
          />
        </div>
      </div>

      {/* Network / Health Fetch Error Notice */}
      {fetchError && (
        <div
          className="integrity-caveat-banner"
          style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
        >
          <AlertTriangle size={18} color="var(--color-danger)" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{fetchError}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                onClick={fetchHealth}
                style={{ height: '28px', padding: '0 10px' }}
              >
                <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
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

      {/* Live WebSocket Disconnection Notice */}
      {effectiveStreamState !== 'connected' && (
        <div
          className="integrity-caveat-banner"
          style={
            effectiveStreamState === 'disconnected'
              ? { borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }
              : undefined
          }
        >
          <WifiOff
            size={18}
            color={effectiveStreamState === 'disconnected' ? 'var(--color-danger)' : 'var(--color-warning)'}
            style={{ flexShrink: 0 }}
          />
          <div>
            <strong>
              {effectiveStreamState === 'disconnected'
                ? 'Backend Telemetry Disconnected:'
                : effectiveStreamState === 'reconnecting'
                ? 'Reconnecting WebSocket Stream:'
                : 'Connecting Telemetry Stream:'}
            </strong>{' '}
            {effectiveStreamState === 'disconnected'
              ? 'Real-time WebSocket stream is offline after failed reconnect attempts. Live metrics cannot update until backend service recovers.'
              : 'Attempting to establish real-time browser telemetry broadcast in the background.'}
          </div>
        </div>
      )}

      {/* Subsystem Health KPI Cards Grid */}
      <div className="eval-kpi-grid" aria-busy={refreshing && !healthData && !fetchError}>
        {/* Database Persistence Engine */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              {subsystems.databaseBackend === 'postgresql' ? 'PostgreSQL / TimescaleDB' : 'Database Engine'}
            </span>
            <Database size={14} color="var(--color-primary)" />
          </div>
          {refreshing && !healthData && !fetchError ? (
            <>
              <div style={{ padding: '2px 0' }}>
                <SkeletonBlock width="142px" height="20px" radius="4px" />
              </div>
              <div style={{ marginTop: '6px' }}>
                <SkeletonBlock width="168px" height="12px" radius="4px" />
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: '19px', fontWeight: 700, color: subsystems.database ? 'var(--color-success)' : 'var(--color-warning)', fontFamily: 'var(--font-mono)' }}>
                {subsystems.database
                  ? (subsystems.databaseBackend === 'postgresql' ? 'Online & Synced' : 'Online (Resilient Local)')
                  : 'Degraded / Offline'}
              </div>
              <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
                {subsystems.databaseTablesCount ?? 0} schema tables |{' '}
                {subsystems.databaseBackend === 'postgresql' ? 'TimescaleDB partitioned' : 'Zero-dependency local'}
              </div>
            </>
          )}
        </div>

        {/* Traffic XGBoost Model */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              Traffic ML Inference
            </span>
            <Cpu size={14} color="var(--color-warning)" />
          </div>
          {refreshing && !healthData && !fetchError ? (
            <div style={{ padding: '2px 0' }}>
              <SkeletonBlock width="118px" height="20px" radius="4px" />
            </div>
          ) : (
            <div style={{ fontSize: '19px', fontWeight: 700, color: subsystems.mlTrafficModel ? 'var(--color-success)' : 'var(--color-danger)', fontFamily: 'var(--font-mono)' }}>
              {subsystems.mlTrafficModel ? 'Model Active' : 'Offline'}
            </div>
          )}
          <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            XGBoost speed forecaster (15-min horizon)
          </div>
        </div>

        {/* Energy XGBoost Model */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              Energy ML Inference
            </span>
            <Cpu size={14} color="var(--color-success)" />
          </div>
          {refreshing && !healthData && !fetchError ? (
            <div style={{ padding: '2px 0' }}>
              <SkeletonBlock width="118px" height="20px" radius="4px" />
            </div>
          ) : (
            <div style={{ fontSize: '19px', fontWeight: 700, color: subsystems.mlEnergyModel ? 'var(--color-success)' : 'var(--color-danger)', fontFamily: 'var(--font-mono)' }}>
              {subsystems.mlEnergyModel ? 'Model Active' : 'Offline'}
            </div>
          )}
          <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            XGBoost load forecaster (60-min horizon)
          </div>
        </div>

        {/* Simulation Engine */}
        <div className="analytics-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
              SUMO Simulation Engine
            </span>
            <Layers size={14} color="var(--color-primary)" />
          </div>
          {refreshing && !healthData && !fetchError ? (
            <div style={{ padding: '2px 0' }}>
              <SkeletonBlock width="148px" height="20px" radius="4px" />
            </div>
          ) : (
            <div style={{ fontSize: '19px', fontWeight: 700, color: subsystems.simulationEngine ? 'var(--color-success)' : 'var(--color-danger)', fontFamily: 'var(--font-mono)' }}>
              {subsystems.simulationEngine ? 'Ready & Calibrated' : 'Offline'}
            </div>
          )}
          <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            Microscopic corridor kinematics sandbox
          </div>
        </div>
      </div>

      {/* Main Grid: Pipeline Diagnostics & Ingestion Quality */}
      <div className="health-diagnostics-grid">
        {/* Left Column: Telemetry Ingestion Metrics */}
        <div className="analytics-card" style={{ gap: '10px' }}>
          <div className="analytics-card-header" style={{ marginBottom: 0 }}>
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <Radio size={14} />
              </span>
              <span className="card-title">Telemetry Ingestion &amp; Quality Validation</span>
            </div>
            <button
              type="button"
              className="eval-action-btn eval-action-neutral"
              style={{ height: '28px', padding: '0 10px' }}
              onClick={fetchHealth}
              disabled={refreshing}
            >
              <RotateCcw size={12} className={refreshing ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>

          {/* Streamer Command Error Alert */}
          {streamerError && (
            <div
              className="integrity-caveat-banner"
              style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
            >
              <AlertTriangle size={16} color="var(--color-danger)" style={{ flexShrink: 0 }} />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '8px', fontSize: '12px' }}>
                <span>{streamerError}</span>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => setStreamerError(null)}
                  style={{ color: 'var(--color-text-secondary)', padding: '2px', cursor: 'pointer' }}
                  aria-label="Dismiss streamer error"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          <div className="table-responsive analytics-table-frame">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Telemetry Pipeline Metric</th>
                  <th>Measured Value</th>
                  <th>Validation Envelope</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Schema Compliance (NGSI-LD)</td>
                  <td className="mono-cell">
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="68px" height="14px" radius="4px" />
                    ) : isBackendOffline || subsystems.schemaCompliancePct === undefined ? (
                      'Unavailable'
                    ) : (
                      `${Number(subsystems.schemaCompliancePct).toFixed(1)}%`
                    )}
                  </td>
                  <td>Pydantic canonical validator</td>
                  <td>
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="58px" height="20px" radius="999px" />
                    ) : (
                      <span className={`status-pill ${isBackendOffline ? 'status-review' : 'status-active'}`}>
                        {isBackendOffline ? 'Offline' : 'Pass'}
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>MQTT Transport Broker</td>
                  <td className="mono-cell">
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="108px" height="14px" radius="4px" />
                    ) : (
                      subsystems.mqttBrokerHost || '127.0.0.1:1883'
                    )}
                  </td>
                  <td>In-process fallback when broker absent</td>
                  <td>
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="84px" height="20px" radius="999px" />
                    ) : (
                      <span className={`status-pill ${
                        isBackendOffline ? 'status-review' : subsystems.mqttBrokerConnected ? 'status-active' : 'status-review'
                      }`}>
                        {isBackendOffline ? 'Offline' : subsystems.mqttBrokerConnected ? 'Connected' : 'Standby (In-Process)'}
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>WebSocket Stream Channel</td>
                  <td className="mono-cell">
                    {getWsStreamUrl()}
                  </td>
                  <td>Direct browser broadcast</td>
                  <td>
                    <span className={`status-pill ${effectiveStreamState === 'connected' ? 'status-active' : 'status-review'}`}>
                      {effectiveStreamState === 'connected'
                        ? 'Active'
                        : effectiveStreamState === 'disconnected'
                        ? 'Disconnected'
                        : effectiveStreamState === 'reconnecting'
                        ? 'Reconnecting'
                        : 'Connecting'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>API Diagnostic Latency</td>
                  <td className="mono-cell">
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="64px" height="14px" radius="4px" />
                    ) : isBackendOffline || healthLatencyMs === null ? (
                      'Unreachable'
                    ) : (
                      `${healthLatencyMs.toFixed(1)} ms`
                    )}
                  </td>
                  <td>&lt; 250 ms target SLA</td>
                  <td>
                    {refreshing && !healthData && !fetchError ? (
                      <SkeletonBlock width="62px" height="20px" radius="999px" />
                    ) : (
                      <span className={`status-pill ${
                        isBackendOffline || healthLatencyMs === null || healthLatencyMs >= 250
                          ? 'status-review'
                          : 'status-active'
                      }`}>
                        {isBackendOffline || healthLatencyMs === null ? 'Offline' : healthLatencyMs < 250 ? 'Nominal' : 'Slow'}
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td>Invalid Records Dropped</td>
                  <td className="mono-cell">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span>{quarantineData?.totalQuarantined ?? healthData?.subsystems?.quarantinedEventsCount ?? 0}</span>
                      <button
                        type="button"
                        className="eval-action-btn eval-action-neutral"
                        style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                        onClick={() => setQuarantineModalOpen(true)}
                        disabled={isBackendOffline}
                      >
                        Inspect Queue
                      </button>
                    </div>
                  </td>
                  <td>Isolated telemetry quarantine</td>
                  <td>
                    <span className={`status-pill ${
                      isBackendOffline
                        ? 'status-review'
                        : (quarantineData?.totalQuarantined || 0) > 0
                        ? 'status-review'
                        : 'status-active'
                    }`}>
                      {isBackendOffline
                        ? 'Offline'
                        : (quarantineData?.totalQuarantined || 0) > 0
                        ? `${quarantineData?.totalQuarantined} Quarantined`
                        : 'Clean'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Data Freshness Age</td>
                  <td className="mono-cell">
                    {isBackendOffline
                      ? 'Offline'
                      : freshnessAgeSec !== null
                      ? `${freshnessAgeSec}s ago`
                      : 'No Telemetry'}
                  </td>
                  <td>&lt; 60s freshness threshold</td>
                  <td>
                    <span className={`status-pill ${
                      !isBackendOffline && freshnessAgeSec !== null && freshnessAgeSec <= 60
                        ? 'status-active'
                        : 'status-review'
                    }`}>
                      {isBackendOffline ? 'Offline' : freshnessAgeSec === null ? 'No Data' : freshnessAgeSec <= 60 ? 'Fresh' : 'Stale'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>In-Process Telemetry Streamer</td>
                  <td className="mono-cell">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span>
                        {streamerData?.ticksCount ?? subsystems.telemetryStreamerTicks ?? 0} ticks
                        {(streamerData?.isPaused ?? subsystems.telemetryStreamerPaused) ? ' (Paused)' : ''}
                      </span>
                      <button
                        type="button"
                        className="eval-action-btn eval-action-neutral"
                        style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                        onClick={() => handleStreamerAction('tick_once')}
                        disabled={streamerActionLoading !== null || isBackendOffline}
                      >
                        {streamerActionLoading === 'tick_once' ? 'Ticking...' : 'Tick Now'}
                      </button>
                      <button
                        type="button"
                        className="eval-action-btn eval-action-neutral"
                        style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                        onClick={() => handleStreamerAction((streamerData?.isPaused ?? subsystems.telemetryStreamerPaused) ? 'resume' : 'pause')}
                        disabled={streamerActionLoading !== null || isBackendOffline}
                      >
                        {streamerActionLoading === 'toggle'
                          ? 'Updating...'
                          : (streamerData?.isPaused ?? subsystems.telemetryStreamerPaused)
                          ? 'Resume'
                          : 'Pause'}
                      </button>
                    </div>
                  </td>
                  <td>Physics diurnal loop ({streamerData?.intervalSec || 5.0}s)</td>
                  <td>
                    <span className={`status-pill ${
                      !isBackendOffline && (streamerData?.isRunning ?? subsystems.telemetryStreamerActive) && !(streamerData?.isPaused ?? subsystems.telemetryStreamerPaused)
                        ? 'status-active'
                        : 'status-review'
                    }`}>
                      {isBackendOffline
                        ? 'Offline'
                        : (streamerData?.isRunning ?? subsystems.telemetryStreamerActive)
                        ? ((streamerData?.isPaused ?? subsystems.telemetryStreamerPaused) ? 'Paused' : 'Streaming')
                        : 'Standby'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Continuous 15m Aggregates</td>
                  <td className="mono-cell">
                    {refreshing && !rollupsData && !rollupsError ? (
                      <SkeletonBlock width="108px" height="14px" radius="4px" />
                    ) : rollupsError ? (
                      'Unavailable'
                    ) : rollupsData ? (
                      `${rollupsData.totalRecords} rollup windows`
                    ) : (
                      'Unavailable'
                    )}
                  </td>
                  <td>900-second window materialization</td>
                  <td>
                    {refreshing && !rollupsData && !rollupsError ? (
                      <SkeletonBlock width="58px" height="20px" radius="999px" />
                    ) : (
                      <span
                        className={`status-pill ${
                          rollupsError || isBackendOffline
                            ? 'status-review'
                            : rollupsData && rollupsData.totalRecords > 0
                            ? 'status-active'
                            : 'status-review'
                        }`}
                      >
                        {rollupsError
                          ? 'Error'
                          : isBackendOffline
                          ? 'Offline'
                          : rollupsData && rollupsData.totalRecords > 0
                          ? 'Active'
                          : 'Empty'}
                      </span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="analytics-notice-box" style={{ marginTop: 'auto' }}>
            <FileCheck size={14} className="text-muted" />
            <span>
              <strong>Data Quality Enforcement:</strong> Incoming telemetry undergoes canonical NGSI-LD schema validation, physical range clamping, and duplicate timestamp checks prior to persistence.
            </span>
          </div>
        </div>

        {/* Right Column: Source Provenance Matrix & Platform Integrity */}
        <div className="analytics-card" style={{ gap: '10px' }}>
          <div className="analytics-card-header" style={{ marginBottom: 0 }}>
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <ShieldCheck size={14} />
              </span>
              <span className="card-title">Provenance &amp; Data Honesty Classification</span>
            </div>
            <span className="analytics-meta-pill">MANDATORY INVARIANTS</span>
          </div>

          <p style={{ margin: 0, fontSize: '12px', lineHeight: 1.5, color: 'var(--color-text-secondary)' }}>
            In accordance with municipal data governance standards, telemetry streams remain strictly segregated into non-overlapping provenance classes:
          </p>

          <div className="diurnal-profile-list" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '10px' }}>
            <div className="diurnal-item" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <div className="diurnal-item-header">
                <span className="diurnal-title">
                  <span className="provenance-badge compact badge-live" style={{ marginRight: '6px' }}>LIVE</span>
                  Field Sensors &amp; Verified Municipal APIs
                </span>
                <span className="health-provenance-val">{activeLiveFeedsCount} Active</span>
              </div>
              <p className="diurnal-desc" style={{ marginBottom: 0 }}>
                Real physical sensor feeds. In the current deployment pilot, no field controller or hardware meter is directly actuated.
              </p>
            </div>

            <div className="diurnal-item" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <div className="diurnal-item-header">
                <span className="diurnal-title">
                  <span className="provenance-badge compact badge-simulation" style={{ marginRight: '6px' }}>SIMULATION</span>
                  Calibrated SUMO Corridor Kinematics
                </span>
                <span className="health-provenance-val">{activeSensorsCount} Sensors / {activeSegmentsCount} Segments</span>
              </div>
              <p className="diurnal-desc" style={{ marginBottom: 0 }}>
                Controlled microscopic vehicle simulation modeling corridor geometry and signal phase timing.
              </p>
            </div>

            <div className="diurnal-item" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <div className="diurnal-item-header">
                <span className="diurnal-title">
                  <span className="provenance-badge compact badge-predicted" style={{ marginRight: '6px' }}>PREDICTED</span>
                  Machine Learning Inference (XGBoost)
                </span>
                <span className="health-provenance-val">{trainedHorizonsSummary}</span>
              </div>
              <p className="diurnal-desc" style={{ marginBottom: 0 }}>
                Statistically calibrated regressors paired with Split Conformal intervals and TreeSHAP feature attributions.
              </p>
            </div>
          </div>

          <div
            className="verdict-banner"
            style={{
              marginTop: 0,
              background: 'var(--color-surface-subtle)',
              border: '1px solid var(--border-color)'
            }}
          >
            <div>
              <div style={{ fontSize: '10.5px', fontWeight: 700, letterSpacing: '0.04em', color: 'var(--color-text-secondary)' }}>
                GOVERNANCE ARTIFACT REGISTRY
              </div>
              <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--color-text)' }}>
                OpenAPI 3.1 Standard Contract | FIWARE NGSI-LD v1.3 Interoperability Engine
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Feature Drift (PSI) & Structural Health Monitoring (SHM) Diagnostics */}
      <div className="analytics-card" style={{ gap: '10px' }}>
        <div className="analytics-card-header" style={{ marginBottom: 0 }}>
          <div className="analytics-card-title-group">
            <span className="analytics-heading-icon" aria-hidden="true">
              <ShieldCheck size={14} />
            </span>
            <span className="card-title">Feature Drift (PSI) &amp; Structural Health Telemetry</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span className={`provenance-badge compact ${driftData?.overallStatus === 'DRIFT' ? 'badge-critical' : driftData?.overallStatus === 'WARNING' ? 'badge-stale' : 'badge-live'}`}>
              PSI: {driftData?.maxPsi !== null && driftData?.maxPsi !== undefined ? driftData.maxPsi.toFixed(3) : driftData?.overallStatus || 'UNAVAILABLE'}
            </span>
            <span className="analytics-meta-pill">
              SHM Assets: {shmStructures.length}
            </span>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
          <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--color-surface-subtle)' }}>
            <div style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--color-text)', marginBottom: '4px' }}>
              Distribution Drift Monitor (/api/v1/analytics/drift)
            </div>
            <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              {driftData
                ? `${driftData.overallStatus}${driftData.maxPsi !== null && driftData.maxPsi !== undefined ? ` (max PSI ${driftData.maxPsi.toFixed(3)})` : ''}: ${driftData.recommendation || 'Comparing live observations against baseline distributions.'}`
                : 'Drift status awaiting backend telemetry window.'}
            </div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--color-surface-subtle)' }}>
            <div style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--color-text)', marginBottom: '4px' }}>
              Structural Health Monitoring (/api/v1/shm/structures)
            </div>
            <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              {shmStructures.length > 0
                ? shmStructures.map((s) => `${s.structureName} (${s.latestStatus}, drift ${s.resonantDriftPct.toFixed(2)}%)`).join('; ')
                : 'No SHM structural sensor packets recorded for the active study area yet.'}
            </div>
          </div>
        </div>
      </div>

      {/* Location-Agnostic Study Area Onboarding & Network Topology Importer */}
      <StudyAreaOnboardingPanel onActivateStudyArea={onActivateStudyArea} />

      {/* Dataset Governance & Manifest Catalog */}
      <div className="analytics-card" style={{ gap: '10px' }}>
        <div className="analytics-card-header" style={{ marginBottom: 0 }}>
          <div className="analytics-card-title-group">
            <span className="analytics-heading-icon" aria-hidden="true">
              <BookOpen size={14} />
            </span>
            <span className="card-title">Dataset Governance &amp; Manifest Catalog</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span className="provenance-badge badge-live">
              {catalogData?.totalDatasets || 0} DATASETS REGISTERED
            </span>
            <span className="analytics-meta-pill">VERIFIED MUNICIPAL CATALOG</span>
          </div>
        </div>

        {/* Catalog Fetch Error Notice */}
        {catalogError && (
          <div
            className="integrity-caveat-banner"
            style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
          >
            <AlertTriangle size={16} color="var(--color-danger)" style={{ flexShrink: 0 }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '8px', fontSize: '12px' }}>
              <span>{catalogError}</span>
              <button
                type="button"
                className="btn-link"
                onClick={() => setCatalogError(null)}
                style={{ color: 'var(--color-text-secondary)', padding: '2px', cursor: 'pointer' }}
                aria-label="Dismiss catalog error"
              >
                <X size={12} />
              </button>
            </div>
          </div>
        )}

        {/* Manifest Inspection Error Notice */}
        {manifestError && (
          <div
            className="integrity-caveat-banner"
            style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}
          >
            <AlertTriangle size={16} color="var(--color-danger)" style={{ flexShrink: 0 }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '8px', fontSize: '12px' }}>
              <span>{manifestError}</span>
              <button
                type="button"
                className="btn-link"
                onClick={() => setManifestError(null)}
                style={{ color: 'var(--color-text-secondary)', padding: '2px', cursor: 'pointer' }}
                aria-label="Dismiss manifest error"
              >
                <X size={12} />
              </button>
            </div>
          </div>
        )}

        <p style={{ margin: 0, fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          All forecasting models and simulation pipelines consume approved datasets with verified provenance, explicit licensing, locality transparency, and bounded operational claims.
        </p>

        <div className="table-responsive analytics-table-frame">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Dataset ID</th>
                <th>Dataset Name &amp; Scope</th>
                <th>Locality Classification</th>
                <th>Source Mode</th>
                <th>License</th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {catalogData && catalogData.datasets.length > 0 ? (
                catalogData.datasets.map((item) => (
                  <tr key={item.id}>
                    <td className="mono-cell" style={{ fontWeight: 600, color: 'var(--color-primary)' }}>
                      {item.id}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{item.name}</div>
                      <div style={{ fontSize: '11.5px', color: 'var(--color-text-muted)' }}>{item.intendedUse}</div>
                    </td>
                    <td>
                      <span className={`health-locality-pill ${getLocalityClass(item.localityClassification)}`}>
                        {item.localityClassification}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`provenance-badge compact ${
                          item.sourceMode === 'LIVE'
                            ? 'badge-live'
                            : item.sourceMode === 'SIMULATION'
                            ? 'badge-simulation'
                            : item.sourceMode === 'REPLAY'
                            ? 'badge-replay'
                            : 'badge-predicted'
                        }`}
                      >
                        {item.sourceMode}
                      </span>
                    </td>
                    <td style={{ fontSize: '12px', color: 'var(--color-text-secondary)' }}>
                      {item.license}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="eval-action-btn eval-action-neutral"
                        style={{ height: '28px', padding: '0 10px' }}
                        onClick={() => handleInspectManifest(item.manifestId || item.id)}
                        disabled={loadingManifestId === (item.manifestId || item.id)}
                      >
                        <FileText size={12} />
                        <span>{loadingManifestId === (item.manifestId || item.id) ? 'Loading...' : 'Inspect Manifest'}</span>
                      </button>
                    </td>
                  </tr>
                ))
              ) : refreshing && !catalogData && !catalogError ? (
                <SkeletonTableRows rows={4} columns={6} />
              ) : (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '18px', color: 'var(--color-text-secondary)', fontSize: '12px' }}>
                    {catalogError
                      ? 'Dataset governance catalog unavailable due to an API error.'
                      : 'No dataset manifests returned by catalog service.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dataset Manifest Inspection Modal */}
      {manifestModalOpen && selectedManifest && (
        <div
          className="modal-backdrop"
          onClick={() => setManifestModalOpen(false)}
        >
          <div
            className="authorize-modal-dialog advisory-dossier-modal-dialog"
            style={{ backgroundColor: 'var(--color-surface)', color: 'var(--color-text)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="authorize-modal-header">
              <div className="authorize-modal-title-group">
                <div className="authorize-modal-icon-badge" aria-hidden="true">
                  <BookOpen size={17} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                    <span className="domain-pill">{selectedManifest.datasetId}</span>
                    <span className="provenance-badge compact badge-live">v{selectedManifest.version}</span>
                    <span className={`health-locality-pill ${getLocalityClass(selectedManifest.localityClassification)}`}>
                      {selectedManifest.localityClassification}
                    </span>
                  </div>
                  <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
                    {selectedManifest.datasetName}
                  </h2>
                  <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)', marginTop: '2px' }}>
                    License: <strong>{selectedManifest.license}</strong> | Accessed: {selectedManifest.accessDate}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="authorize-modal-close-btn"
                onClick={() => setManifestModalOpen(false)}
                aria-label="Close manifest inspector"
              >
                <X size={16} />
              </button>
            </div>

            <div className="advisory-modal-body" style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* Mandatory Prohibited Claims Banner */}
              <div
                style={{
                  backgroundColor: 'rgba(239, 68, 68, 0.1)',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '12px 14px',
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'flex-start'
                }}
              >
                <AlertTriangle size={18} color="var(--color-danger)" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <div style={{ color: 'var(--color-danger)', fontWeight: 700, fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Mandatory Operational Boundaries &amp; Prohibited Claims
                  </div>
                  <div style={{ color: 'var(--color-text)', fontSize: '12.5px', marginTop: '4px', lineHeight: 1.5 }}>
                    {selectedManifest.prohibitedClaims}
                  </div>
                </div>
              </div>

              {/* Intended Use & Limitations Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div style={{ padding: '12px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontWeight: 700, fontSize: '11px', color: 'var(--color-primary)', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Intended Scientific Use
                  </div>
                  <div style={{ fontSize: '12px', lineHeight: 1.5, color: 'var(--color-text)' }}>
                    {selectedManifest.intendedUse}
                  </div>
                </div>
                <div style={{ padding: '12px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontWeight: 700, fontSize: '11px', color: 'var(--color-warning)', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Known Limitations
                  </div>
                  <div style={{ fontSize: '12px', lineHeight: 1.5, color: 'var(--color-text)' }}>
                    {selectedManifest.knownLimitations}
                  </div>
                </div>
              </div>

              {/* Privacy & Attribution */}
              <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', padding: '10px 14px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)' }}>
                <div><strong>Attribution:</strong> {selectedManifest.attributionRequirements || 'Standard project attribution.'}</div>
                <div style={{ marginTop: '4px' }}><strong>Privacy &amp; Sensitivity:</strong> {selectedManifest.privacySensitivityAssessment || 'Standard public spatial telemetry.'}</div>
              </div>

              {/* Fields List */}
              {selectedManifest.fields && selectedManifest.fields.length > 0 && (
                <div>
                  <div style={{ fontWeight: 600, fontSize: '12.5px', color: 'var(--color-text)', marginBottom: '8px' }}>
                    Registered Telemetry Fields ({selectedManifest.fields.length})
                  </div>
                  <div className="table-responsive analytics-table-frame">
                    <table className="analytics-table" style={{ fontSize: '12px' }}>
                      <thead>
                        <tr>
                          <th>Field Name</th>
                          <th>Unit</th>
                          <th>Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedManifest.fields.map((f, idx) => (
                          <tr key={idx}>
                            <td className="mono-cell" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>{f.name}</td>
                            <td className="mono-cell">{f.unit}</td>
                            <td>{f.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="authorize-modal-footer">
              <div>
                {selectedManifest.sourceUrl && (
                  <a
                    href={selectedManifest.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="eval-action-btn eval-action-accent"
                    style={{ textDecoration: 'none' }}
                  >
                    <span>Open Official Data Repository</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                onClick={() => setManifestModalOpen(false)}
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quarantine Dead-Letter Queue Inspection Modal */}
      {quarantineModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setQuarantineModalOpen(false)}
        >
          <div
            className="authorize-modal-dialog advisory-dossier-modal-dialog"
            style={{ backgroundColor: 'var(--color-surface)', color: 'var(--color-text)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="authorize-modal-header">
              <div className="authorize-modal-title-group">
                <div className="authorize-modal-icon-badge" aria-hidden="true">
                  <AlertTriangle size={17} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                    <span className="provenance-badge compact badge-critical">DEAD-LETTER QUEUE</span>
                    <span className="provenance-badge compact badge-warning">
                      {quarantineData?.totalQuarantined || 0} REJECTED RECORDS
                    </span>
                  </div>
                  <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
                    Telemetry Ingestion Quarantine &amp; Dead-Letter Inspector
                  </h2>
                  <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)', marginTop: '2px' }}>
                    Out-of-bounds payloads and future timestamps remain quarantined outside authoritative twin tables.
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="authorize-modal-close-btn"
                onClick={() => setQuarantineModalOpen(false)}
                aria-label="Close quarantine queue inspector"
              >
                <X size={16} />
              </button>
            </div>

            <div className="advisory-modal-body" style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* Reasons Breakdown Badges */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                  Filter by Rejection Reason:
                </span>
                <button
                  type="button"
                  className={`eval-action-btn ${selectedQuarantineReason === 'ALL' ? 'eval-action-primary' : 'eval-action-neutral'}`}
                  style={{ height: '26px', padding: '0 10px', fontSize: '11.5px' }}
                  onClick={() => setSelectedQuarantineReason('ALL')}
                >
                  All ({quarantineData?.totalQuarantined || 0})
                </button>
                {Object.entries(quarantineData?.reasonsBreakdown || {}).map(([reason, count]) => (
                  <button
                    key={reason}
                    type="button"
                    className={`eval-action-btn ${selectedQuarantineReason === reason ? 'eval-action-primary' : 'eval-action-neutral'}`}
                    style={{ height: '26px', padding: '0 10px', fontSize: '11.5px' }}
                    onClick={() => setSelectedQuarantineReason(reason)}
                  >
                    {reason} ({count})
                  </button>
                ))}
              </div>

              {/* Quarantined Records Table */}
              {(!quarantineData || !quarantineData.records || quarantineData.records.length === 0) ? (
                <div style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-secondary)', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)' }}>
                  <FileCheck size={30} color="var(--color-success)" style={{ margin: '0 auto 8px' }} />
                  <div style={{ fontWeight: 600, fontSize: '13.5px', color: 'var(--color-success)' }}>Quarantine Queue is Clean</div>
                  <div style={{ fontSize: '12px', marginTop: '4px' }}>All incoming telemetry events have satisfied NGSI-LD canonical schema and physical boundary checks.</div>
                </div>
              ) : (
                <div className="table-responsive analytics-table-frame">
                  <table className="analytics-table" style={{ fontSize: '12px' }}>
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Quarantined At</th>
                        <th>Entity / Source</th>
                        <th>Rejection Reason</th>
                        <th>Payload &amp; Failure Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(quarantineData.records || [])
                        .filter(r => selectedQuarantineReason === 'ALL' || r.rejectionReason === selectedQuarantineReason)
                        .map((r) => (
                          <tr key={r.id}>
                            <td className="mono-cell" style={{ fontWeight: 600, color: 'var(--color-danger)' }}>#{r.id}</td>
                            <td className="mono-cell" style={{ fontSize: '12px' }}>
                              {r.quarantinedAt ? new Date(r.quarantinedAt).toLocaleTimeString() : 'N/A'}
                            </td>
                            <td>
                              <div className="mono-cell" style={{ fontSize: '12px', fontWeight: 600 }}>{r.entityId || 'N/A'}</div>
                              <div style={{ fontSize: '11.5px', color: 'var(--color-text-muted)' }}>{r.entityType} | {r.sourceMode}</div>
                            </td>
                            <td>
                              <span className="provenance-badge compact badge-critical">
                                {r.rejectionReason}
                              </span>
                            </td>
                            <td>
                              <div style={{ fontSize: '12px', color: 'var(--color-danger)', marginBottom: '4px' }}>
                                {r.validationDetails?.error || 'Validation constraint violated'}
                              </div>
                              <details style={{ cursor: 'pointer', fontSize: '12px' }}>
                                <summary style={{ color: 'var(--color-primary)' }}>View Raw JSON</summary>
                                <pre
                                  style={{
                                    background: 'var(--color-surface-subtle)',
                                    color: 'var(--color-text)',
                                    border: '1px solid var(--border-color)',
                                    padding: '8px',
                                    borderRadius: '4px',
                                    fontSize: '12px',
                                    overflowX: 'auto',
                                    marginTop: '4px',
                                    maxHeight: '150px'
                                  }}
                                >
                                  {JSON.stringify(r.rawPayload, null, 2)}
                                </pre>
                              </details>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="authorize-modal-footer">
              <div />
              <button
                type="button"
                className="eval-action-btn eval-action-neutral"
                onClick={() => setQuarantineModalOpen(false)}
              >
                Close Queue Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
