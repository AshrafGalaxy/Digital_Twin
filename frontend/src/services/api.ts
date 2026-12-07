import {
  EntityCurrentState,
  IntersectionAsset,
  RoadSegmentAsset,
  TrafficSensorAsset,
  BuildingAsset,
  AdvisoryRecommendation,
  AdvisorySummary,
  AuthorizeAdvisoryPayload,
  DispatchWorkOrder,
  AdvisoryAuditLogRecord,
  AuthUser,
  EnvironmentState,
  AirQualityStationAsset,
  SPaTState,
  SPaTHistoryRecord,
  EnergyTopologyTreeResponse,
  EnergyAssetTelemetry,
  MicrogridSummary,
  WebsterTimingPlan,
  EnergyAdvisoryDossier,
  AuthorizeEnergyAdvisoryPayload,
  EnergyDispatchWorkOrder,
  StudyAreaSummary,
  StudyAreaOnboardRequest,
  StudyAreaTopology
} from '../types/twin';

export function resolveApiBase(rawBase?: string): string {
  const trimmed = (rawBase || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '/api/v1';
  }
  if (trimmed.endsWith('/api/v1')) {
    return trimmed;
  }
  return `${trimmed}/api/v1`;
}

export const API_BASE = resolveApiBase(import.meta.env?.VITE_API_BASE);

export function getWsStreamUrl(rawWsBase?: string, rawApiBase?: string): string {
  const wsExplicit = (rawWsBase ?? import.meta.env?.VITE_WS_BASE ?? '').trim().replace(/\/+$/, '');
  if (wsExplicit) {
    if (wsExplicit.endsWith('/api/v1/stream/state')) {
      return wsExplicit;
    }
    if (wsExplicit.endsWith('/api/v1')) {
      return `${wsExplicit}/stream/state`;
    }
    return `${wsExplicit}/api/v1/stream/state`;
  }

  const apiBase = resolveApiBase(rawApiBase ?? import.meta.env?.VITE_API_BASE);
  if (/^https?:\/\//i.test(apiBase)) {
    return `${apiBase.replace(/^http/i, 'ws')}/stream/state`;
  }

  if (typeof window !== 'undefined' && window.location?.host) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${apiBase}/stream/state`;
  }
  return `${apiBase}/stream/state`;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const saved = localStorage.getItem('digital_twin_auth_user');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.token) {
        headers['Authorization'] = `Bearer ${parsed.token}`;
      }
    }
  } catch {
    // Ignore localStorage parse error
  }
  return headers;
}

/**
 * Resilient fetch wrapper with automatic backoff and retry.
 * Handles transient network dropouts, 503 (backend warming up), and 502/504 gateway delays gracefully.
 */
export async function resilientFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  retries = 3,
  delayMs = 400
): Promise<Response> {
  let attempt = 0;
  while (attempt < retries) {
    try {
      const res = await fetch(input, init);
      if ((res.status === 503 || res.status === 502 || res.status === 504) && attempt < retries - 1) {
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
        continue;
      }
      return res;
    } catch (err) {
      attempt++;
      if (attempt >= retries) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
  return fetch(input, init);
}

export async function fetchStudyArea(): Promise<any> {
  const res = await resilientFetch(`${API_BASE}/study-area`);
  if (!res.ok) throw new Error('Failed to fetch study area');
  return res.json();
}

export async function fetchIntersections(): Promise<IntersectionAsset[]> {
  const res = await resilientFetch(`${API_BASE}/assets/intersections`);
  if (!res.ok) throw new Error('Failed to fetch intersections');
  return res.json();
}

export async function fetchRoadSegments(): Promise<RoadSegmentAsset[]> {
  const res = await resilientFetch(`${API_BASE}/assets/segments`);
  if (!res.ok) throw new Error('Failed to fetch road segments');
  return res.json();
}

export async function fetchSensors(): Promise<TrafficSensorAsset[]> {
  const res = await resilientFetch(`${API_BASE}/assets/sensors`);
  if (!res.ok) throw new Error('Failed to fetch sensors');
  return res.json();
}

export async function fetchEnergyEntities(studyAreaId?: string | null): Promise<BuildingAsset[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/assets/energy${query}`);
  if (!res.ok) throw new Error('Failed to fetch energy entities');
  return res.json();
}

export async function fetchCurrentState(): Promise<EntityCurrentState[]> {
  try {
    const res = await resilientFetch(`${API_BASE}/state/current`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function fetchHistoricalSnapshot(minutesAgo: number): Promise<EntityCurrentState[]> {
  try {
    const res = await resilientFetch(`${API_BASE}/state/snapshot?minutes_ago=${minutesAgo}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function fetchReplayStatus(): Promise<{
  isPlaying: boolean;
  minutesAgo: number;
  speed: number;
  targetTime: string;
  sourceMode: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/stream/replay/status`);
    if (!res.ok) return { isPlaying: false, minutesAgo: 0, speed: 1.0, targetTime: new Date().toISOString(), sourceMode: 'SIMULATION' };
    return res.json();
  } catch {
    return { isPlaying: false, minutesAgo: 0, speed: 1.0, targetTime: new Date().toISOString(), sourceMode: 'SIMULATION' };
  }
}

export async function controlReplaySession(params: {
  action: 'play' | 'pause' | 'seek' | 'speed' | 'jump_to_live';
  minutes_ago?: number;
  speed?: number;
}): Promise<any> {
  try {
    const res = await fetch(`${API_BASE}/stream/replay/control`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(params)
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export interface SegmentComparisonResult {
  segmentA: {
    id: string;
    name: string;
    direction: string;
    speedLimitKmh: number;
    freeFlowSpeedKmh?: number;
    capacityVehPerHour?: number;
    averageSpeedKmh: number | null;
    congestionIndex: number | null;
    vehicleFlowPerHour: number | null;
    queueLengthMeters: number | null;
    levelOfService: string;
    sourceMode: string;
  };
  segmentB: {
    id: string;
    name: string;
    direction: string;
    speedLimitKmh: number;
    freeFlowSpeedKmh?: number;
    capacityVehPerHour?: number;
    averageSpeedKmh: number | null;
    congestionIndex: number | null;
    vehicleFlowPerHour: number | null;
    queueLengthMeters: number | null;
    levelOfService: string;
    sourceMode: string;
  };
  deltas: {
    speedDeltaKmh: number | null;
    queueDeltaMeters: number | null;
    congestionIndexDelta: number | null;
    flowDeltaPerHour: number | null;
  };
  directionalImbalance: {
    dominantCongestionDirection?: string;
    severity: 'CRITICAL' | 'ELEVATED' | 'BALANCED' | 'UNAVAILABLE';
    summary: string;
  };
}

export async function fetchSegmentComparison(
  segmentA: string,
  segmentB: string,
  studyAreaId?: string | null
): Promise<SegmentComparisonResult | null> {
  try {
    const params = new URLSearchParams({
      segment_a: segmentA,
      segment_b: segmentB,
    });
    if (studyAreaId) params.set('study_area_id', studyAreaId);
    const res = await fetch(`${API_BASE}/state/compare?${params.toString()}`);
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}


export async function fetchScenarioTemplates(studyAreaId?: string | null): Promise<any[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/scenarios/templates${query}`);
  if (!res.ok) throw new Error('Failed to fetch scenario templates');
  return res.json();
}

export async function runScenario(params: {
  templateId: string;
  studyAreaId?: string | null;
  greenExtensionSec?: number;
  maxGreenExtensionSec?: number;
  coordinationOffsetSec?: number;
  demandMultiplier: number;
  randomSeed: number;
}): Promise<any> {
  const payload: Record<string, any> = {
    templateId: params.templateId,
    demandMultiplier: params.demandMultiplier,
    randomSeed: params.randomSeed,
  };
  if (params.studyAreaId) payload.studyAreaId = params.studyAreaId;
  if (params.greenExtensionSec !== undefined) payload.greenExtensionSec = params.greenExtensionSec;
  if (params.maxGreenExtensionSec !== undefined) payload.maxGreenExtensionSec = params.maxGreenExtensionSec;
  if (params.coordinationOffsetSec !== undefined) payload.coordinationOffsetSec = params.coordinationOffsetSec;
  const res = await fetch(`${API_BASE}/scenarios/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || 'Failed to execute simulation run');
  }
  return res.json();
}

export async function proposeAdvisoryFromScenarioRun(
  runId: string,
  reviewer: string = 'Municipal Analyst',
  notes: string = ''
): Promise<any> {
  const res = await fetch(`${API_BASE}/scenarios/runs/${encodeURIComponent(runId)}/propose-advisory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reviewer, notes })
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || 'Failed to propose advisory recommendation');
  }
  return res.json();
}

export async function fetchRecentScenarioRuns(studyAreaId?: string | null): Promise<any[]> {
  try {
    const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
    const res = await fetch(`${API_BASE}/scenarios/runs${query}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function fetchTrafficForecast(
  segmentId: string,
  currentSpeed?: number,
  horizonMinutes = 15
): Promise<any> {
  const params = new URLSearchParams();
  if (currentSpeed !== undefined) params.set('current_speed', String(currentSpeed));
  if (horizonMinutes !== 15) params.set('horizon_minutes', String(horizonMinutes));
  const qs = params.toString();
  const url = `${API_BASE}/forecasts/traffic/${encodeURIComponent(segmentId)}${qs ? `?${qs}` : ''}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to fetch traffic forecast');
  return res.json();
}

export async function fetchEnergyForecast(buildingId: string, currentKw?: number): Promise<any> {
  const url = currentKw !== undefined
    ? `${API_BASE}/forecasts/energy/${encodeURIComponent(buildingId)}?current_kw=${currentKw}`
    : `${API_BASE}/forecasts/energy/${encodeURIComponent(buildingId)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to fetch energy forecast');
  return res.json();
}

export interface QuantileHorizonForecast {
  horizonMinutes: number;
  targetTimestamp: string;
  p10Kw: number;
  p50Kw: number;
  p90Kw: number;
  conformalInterval90: [number, number];
}

export interface QuantileTopFeature {
  feature: string;
  shapValue: number;
  displayName?: string;
  impact?: string;
}

export interface QuantileForecastProvenance {
  sourceMode: string;
  modelVersion: string;
  qualityStatus: string;
}

export interface MultiHorizonLoadForecastResponse {
  buildingId: string;
  forecastGeneratedAt: string;
  capacityKw: number;
  horizons: QuantileHorizonForecast[];
  topFeatures: QuantileTopFeature[];
  provenance: QuantileForecastProvenance;
  baselineMetrics?: Record<string, unknown>;
  advisoryNotice: string;
}

export async function fetchMultiHorizonLoadForecast(
  buildingId: string,
  params?: { currentKw?: number; contractKw?: number; ambientTempC?: number }
): Promise<MultiHorizonLoadForecastResponse> {
  const query = new URLSearchParams();
  if (params?.currentKw !== undefined) {
    query.set('current_kw', String(params.currentKw));
  }
  if (params?.contractKw !== undefined) {
    query.set('contract_kw', String(params.contractKw));
  }
  if (params?.ambientTempC !== undefined) {
    query.set('ambient_temp_c', String(params.ambientTempC));
  }
  const qs = query.toString();
  const url = `${API_BASE}/energy/forecasts/load/${encodeURIComponent(buildingId)}${qs ? `?${qs}` : ''}`;
  const res = await resilientFetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch multi-horizon load forecast (${res.status})`);
  }
  return res.json();
}

export async function fetchForecastModels(): Promise<any[]> {
  try {
    const res = await fetch(`${API_BASE}/forecasts/models`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

/**
 * Establishes a resilient bidirectional WebSocket connection to the Digital Twin stream.
 * Abides by RFC 6455 and enterprise operational standards:
 * 1. Adaptive 30-second idle keep-alive: monitors traffic and only pings if silent for >= 25s.
 * 2. Exponential backoff with jitter on reconnects (1s up to 10s max).
 * 3. Ghost socket neutralization on unmount/reconnect to eliminate duplicate connection churn.
 */
export type StreamConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface StreamConnectionInfo {
  state: StreamConnectionState;
  retryCount: number;
  lastConnectedAt: string | null;
}

export function connectStateStream(
  onUpdate: (data: any) => void,
  onConnectionChange?: (connected: boolean) => void,
  onStateChange?: (info: StreamConnectionInfo) => void
): () => void {
  const wsUrl = getWsStreamUrl();

  let ws: WebSocket | null = null;
  let reconnectTimeout: any = null;
  let watchdogInterval: any = null;
  let isUnmounted = false;
  let retryCount = 0;
  let hasOpenedOnce = false;
  let lastConnectedAt: string | null = null;
  let lastTrafficTimestamp = Date.now();

  const emitState = (state: StreamConnectionState) => {
    onConnectionChange?.(state === 'connected');
    onStateChange?.({ state, retryCount, lastConnectedAt });
  };

  function startWatchdog() {
    stopWatchdog();
    // Standard 30s keep-alive check: triggers a ping frame only if no data has arrived in 25 seconds
    watchdogInterval = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        const idleDurationMs = Date.now() - lastTrafficTimestamp;
        if (idleDurationMs >= 25000) {
          try {
            ws.send('ping');
          } catch {
            // Write failure triggers onerror/onclose cycle
          }
        }
      }
    }, 15000);
  }

  function stopWatchdog() {
    if (watchdogInterval) {
      clearInterval(watchdogInterval);
      watchdogInterval = null;
    }
  }

  function scheduleReconnect() {
    if (isUnmounted || reconnectTimeout) return;
    // Standard exponential backoff: 1.0s, 1.5s, 2.25s up to 10s with random jitter
    const delayMs = Math.min(10000, 1000 * Math.pow(1.5, retryCount)) + Math.random() * 400;
    retryCount++;
    const nextState: StreamConnectionState =
      (typeof navigator !== 'undefined' && navigator.onLine === false) || retryCount >= 3
        ? 'disconnected'
        : hasOpenedOnce || retryCount > 1
        ? 'reconnecting'
        : 'connecting';
    emitState(nextState);
    reconnectTimeout = setTimeout(() => {
      reconnectTimeout = null;
      connect();
    }, delayMs);
  }

  function cleanupSocket() {
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore stale socket close errors
      }
      ws = null;
    }
  }

  function connect() {
    if (isUnmounted) return;
    cleanupSocket();

    if (retryCount === 0) {
      emitState('connecting');
    } else if (retryCount < 3) {
      emitState('reconnecting');
    }

    try {
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        retryCount = 0;
        hasOpenedOnce = true;
        lastConnectedAt = new Date().toISOString();
        lastTrafficTimestamp = Date.now();
        startWatchdog();
        emitState('connected');
      };

      ws.onmessage = (event) => {
        lastTrafficTimestamp = Date.now();
        try {
          const payload = JSON.parse(event.data);
          // If response is heartbeat pong confirmation, no state mutation required
          if (payload.eventType === 'PONG') {
            return;
          }
          onUpdate(payload);
        } catch (e) {
          console.warn('Failed parsing WS payload', e);
        }
      };

      ws.onclose = () => {
        stopWatchdog();
        scheduleReconnect();
      };

      ws.onerror = () => {
        cleanupSocket();
        scheduleReconnect();
      };
    } catch {
      scheduleReconnect();
    }
  }

  connect();

  return () => {
    isUnmounted = true;
    stopWatchdog();
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = null;
    }
    cleanupSocket();
  };
}

export async function fetchRecommendations(
  domain?: string,
  status?: string,
  studyAreaId?: string | null
): Promise<AdvisoryRecommendation[]> {
  const params = new URLSearchParams();
  if (domain) params.append('domain', domain);
  if (status) params.append('status', status);
  if (studyAreaId) params.append('study_area_id', studyAreaId);
  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await resilientFetch(`${API_BASE}/recommendations${query}`);
  if (!res.ok) throw new Error('Failed to fetch advisory recommendations');
  return res.json();
}

export async function fetchAdvisorySummary(studyAreaId?: string | null): Promise<AdvisorySummary> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/recommendations/summary${query}`);
  if (!res.ok) throw new Error('Failed to fetch advisory summary');
  return res.json();
}

export async function fetchRecommendationDetail(recId: string): Promise<AdvisoryRecommendation> {
  const res = await resilientFetch(`${API_BASE}/recommendations/${recId}`);
  if (!res.ok) throw new Error(`Failed to fetch recommendation ${recId}`);
  return res.json();
}

export async function reviewRecommendation(
  recId: string,
  newStatus: string,
  reviewer: string,
  notes?: string
): Promise<AdvisoryRecommendation> {
  const res = await fetch(`${API_BASE}/recommendations/${recId}/review`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ newStatus, reviewer, notes })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.detail || `Failed to review recommendation ${recId}`);
  }
  return res.json();
}

export async function triggerRuleEvaluation(studyAreaId?: string | null): Promise<AdvisoryRecommendation[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/recommendations/evaluate${query}`, {
    method: 'POST'
  });
  if (!res.ok) throw new Error('Failed to trigger rule evaluation');
  return res.json();
}

export async function authorizeAdvisory(
  recId: string,
  payload: AuthorizeAdvisoryPayload
): Promise<DispatchWorkOrder> {
  const res = await fetch(`${API_BASE}/recommendations/${encodeURIComponent(recId)}/authorize`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.detail || `Failed to authorize recommendation ${recId}`);
  }
  return res.json();
}

export async function fetchDispatchOrder(recId: string): Promise<DispatchWorkOrder> {
  const res = await resilientFetch(`${API_BASE}/recommendations/${encodeURIComponent(recId)}/dispatch-order`);
  if (!res.ok) throw new Error(`Failed to fetch dispatch order for recommendation ${recId}`);
  return res.json();
}

export async function fetchAdvisoryAuditLogs(
  limit: number = 50,
  studyAreaId?: string | null
): Promise<AdvisoryAuditLogRecord[]> {
  try {
    const params = new URLSearchParams({ limit: String(limit) });
    if (studyAreaId) params.set('study_area_id', studyAreaId);
    const res = await resilientFetch(`${API_BASE}/recommendations/audit/logs?${params.toString()}`);
    if (!res.ok) return [];
    return res.json();
  } catch (err) {
    console.error('Failed to fetch advisory audit logs', err);
    return [];
  }
}

export interface DatasetManifestSummary {
  id: string;
  manifestId: string;
  name: string;
  localityClassification: 'PILOT_LOCAL' | 'PUNE_NON_LOCAL' | 'REGIONAL_CONTEXT' | 'BENCHMARK_SYNTHETIC' | 'SIMULATION';
  sourceMode: string;
  license: string;
  intendedUse: string;
  prohibitedClaim?: string;
  manifestJson?: string;
  manifestMarkdown?: string;
  fieldsCount?: number;
}

export interface DatasetCatalogResponse {
  catalogVersion: string;
  updatedAt: string;
  studyArea: string;
  totalDatasets: number;
  datasets: DatasetManifestSummary[];
}

export interface DetailedDatasetManifest {
  datasetId: string;
  datasetName: string;
  version: string;
  sourceUrl: string;
  accessDate: string;
  license: string;
  attributionRequirements?: string;
  localityClassification: string;
  sourceMode: string;
  geographicBoundary?: any;
  temporalCoverage?: any;
  fields?: Array<{ name: string; unit: string; description: string }>;
  intendedUse: string;
  prohibitedClaims: string;
  knownLimitations: string;
  privacySensitivityAssessment?: string;
  status?: string;
}

async function _readApiError(res: Response, fallbackMsg: string): Promise<string> {
  const errData = await res.json().catch(() => null);
  const detail = errData && typeof errData.detail === 'string' ? errData.detail : '';
  if (res.status === 401 || res.status === 403) {
    return detail || `HTTP ${res.status}: Authentication or operational role clearance required.`;
  }
  return detail || `${fallbackMsg} (HTTP ${res.status})`;
}

export async function fetchSystemHealth(studyAreaId?: string | null): Promise<any> {
  const qs = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/health${qs}`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, 'Failed to fetch platform health'));
  }
  return res.json();
}

export async function fetchDatasetManifests(): Promise<DatasetCatalogResponse> {
  const res = await fetch(`${API_BASE}/datasets/manifests`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, 'Failed to load dataset governance catalog'));
  }
  return res.json();
}

export async function fetchDatasetManifest(id: string): Promise<DetailedDatasetManifest> {
  const res = await fetch(`${API_BASE}/datasets/manifests/${encodeURIComponent(id)}`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, `Failed to load manifest for dataset ${id}`));
  }
  return res.json();
}

export interface QuarantineRecord {
  id: number;
  quarantinedAt: string;
  entityId?: string;
  entityType?: string;
  sourceMode?: string;
  observedAt?: string;
  rejectionReason: string;
  rawPayload: Record<string, any>;
  validationDetails: Record<string, any>;
}

export interface QuarantineQueueResponse {
  totalQuarantined: number;
  reasonsBreakdown: Record<string, number>;
  lastQuarantinedAt?: string;
  dataHonestyStatus: string;
  records: QuarantineRecord[];
}

export async function fetchQuarantineQueue(
  limit: number = 50,
  offset: number = 0,
  reason?: string
): Promise<QuarantineQueueResponse> {
  const params = new URLSearchParams();
  params.append('limit', limit.toString());
  params.append('offset', offset.toString());
  if (reason) params.append('reason', reason);

  const res = await fetch(`${API_BASE}/health/quarantine?${params.toString()}`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, 'Failed to fetch ingestion quarantine queue'));
  }
  return res.json();
}

export interface TrafficRollupRecord {
  bucket15m: string;
  segmentId: string;
  sampleCount: number;
  avgSpeedKmh: number;
  p85SpeedKmh: number;
  totalFlowVeh: number;
  avgOccupancyPercent: number;
  avgQueueLengthMeters: number;
  maxQueueLengthMeters: number;
  avgCongestionIndex: number;
}

export interface TrafficRollupsResponse {
  totalRecords: number;
  segmentId?: string;
  hoursAgo: number;
  rollups: TrafficRollupRecord[];
}

export async function fetchTrafficRollups(
  segmentId?: string,
  hoursAgo: number = 12,
  limit: number = 100
): Promise<TrafficRollupsResponse> {
  const params = new URLSearchParams();
  if (segmentId) params.append('segment_id', segmentId);
  params.append('hours_ago', hoursAgo.toString());
  params.append('limit', limit.toString());

  const res = await fetch(`${API_BASE}/analytics/rollups/traffic?${params.toString()}`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, 'Failed to fetch 15-minute rollups'));
  }
  return res.json();
}

export interface StreamerStatusResponse {
  isRunning: boolean;
  isPaused: boolean;
  ticksCount: number;
  intervalSec: number;
  lastTickAt?: string;
  sourceMode: string;
}

export async function fetchStreamerStatus(): Promise<StreamerStatusResponse> {
  const res = await fetch(`${API_BASE}/stream/simulator/status`);
  if (!res.ok) {
    throw new Error(await _readApiError(res, 'Failed to fetch streamer status'));
  }
  return res.json();
}

export async function controlStreamer(params: {
  action: 'start' | 'stop' | 'pause' | 'resume' | 'tick_once' | 'set_interval';
  interval_sec?: number;
}): Promise<StreamerStatusResponse> {
  const res = await fetch(`${API_BASE}/stream/simulator/control`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(params)
  });
  if (!res.ok) {
    throw new Error(await _readApiError(res, `Failed to execute streamer action '${params.action}'`));
  }
  return res.json();
}

// Milestone 9: Evaluation, Executive Reporting & Corridor Export
export async function fetchEvaluationBenchmarks(
  studyAreaId?: string,
  recompute = false
): Promise<any> {
  const params = new URLSearchParams();
  if (recompute) params.set('recompute', 'true');
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const qs = params.toString();
  const res = await fetch(`${API_BASE}/analytics/evaluation/benchmarks${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error('Failed to fetch evaluation benchmarks');
  return res.json();
}

export async function fetchExecutiveSummary(studyAreaId?: string): Promise<any> {
  const qs = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/reports/executive-summary${qs}`);
  if (!res.ok) throw new Error('Failed to fetch executive summary');
  return res.json();
}

export async function fetchExecutiveSummaryMarkdown(studyAreaId?: string): Promise<string> {
  const qs = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/reports/executive-summary/markdown${qs}`);
  if (!res.ok) throw new Error('Failed to fetch executive markdown briefing');
  return res.text();
}

export async function fetchCorridorBundle(studyAreaId?: string): Promise<any> {
  const qs = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await fetch(`${API_BASE}/export/corridor-bundle${qs}`);
  if (!res.ok) throw new Error('Failed to export corridor bundle');
  return res.json();
}

export async function loginMunicipalUser(usernameOrEmail: string, password: string): Promise<AuthUser> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username_or_email: usernameOrEmail,
      password
    })
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Authentication failed. Please verify credentials.');
  }
  return res.json();
}

export async function registerMunicipalUser(payload: {
  name: string;
  email: string;
  password: string;
  role: string;
  department?: string;
}): Promise<AuthUser> {
  const res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Registration failed.');
  }
  return res.json();
}

export async function fetchMunicipalRoles(): Promise<{ roles: string[]; metadata: Record<string, any> }> {
  const res = await fetch(`${API_BASE}/auth/roles`);
  if (!res.ok) throw new Error('Failed to fetch municipal roles');
  return res.json();
}

export async function fetchCurrentEnvironment(
  stationId?: string,
  studyAreaId?: string | null,
  forceRefresh: boolean = false
): Promise<EnvironmentState> {
  const params = new URLSearchParams();
  if (stationId) params.set('station_id', stationId);
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  if (forceRefresh) params.set('force_refresh', 'true');
  const qs = params.toString();
  const url = qs ? `${API_BASE}/environment/current?${qs}` : `${API_BASE}/environment/current`;
  const res = await resilientFetch(url);
  if (!res.ok) throw new Error('Failed to fetch environment state');
  return res.json();
}

export async function fetchEnvironmentStations(
  studyAreaId?: string | null
): Promise<AirQualityStationAsset[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/environment/stations${query}`);
  if (!res.ok) throw new Error('Failed to fetch environment stations');
  return res.json();
}

export async function evaluateEnvironmentAnomaly(payload: {
  sensorId: string;
  pm25: number;
  pm10?: number | null;
  aqi?: number | null;
  ambientTempC?: number | null;
}): Promise<import('../types/twin').EnvironmentalAnomalyEvaluation> {
  const res = await resilientFetch(`${API_BASE}/environment/anomaly-evaluate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to evaluate environmental anomaly');
  return res.json();
}

export interface SegmentLOSRecord {
  segmentId: string;
  name: string;
  direction: string;
  speedKmh: number;
  flowVehHr: number;
  capacityVehHr: number;
  freeFlowSpeedKmh: number;
  volumeCapacityRatio: number;
  densityVehKm: number;
  speedState?: string;
  congestionIndex: number;
  speedRatio: number;
  levelOfService: string;
  operationalCondition: string;
  policyStandard: string;
  lengthMeters?: number | null;
  provenance: {
    sourceMode: string;
    observedAt: string;
    qualityScore: number;
  };
}

export interface CorridorLOSSummary {
  corridorLevelOfService: string | null;
  averageSpeedKmh: number | null;
  averageVolumeCapacityRatio: number | null;
  averageDensityVehKm: number | null;
  averageCongestionIndex: number | null;
  criticalSegmentId: string | null;
  criticalSegmentCondition: string | null;
  policyStandard: string;
  totalSegmentsEvaluated: number;
  evaluatedAt: string;
}

export interface CorridorLOSResponse {
  corridorSummary: CorridorLOSSummary;
  segments: SegmentLOSRecord[];
}

export interface PolicyStandardInfo {
  id: string;
  name: string;
  description: string;
  referenceStandard: string;
  isDefault: boolean;
}

export async function fetchCorridorLOS(
  policyStandard: string = 'INDO_HCM',
  sourceMode: string = 'REPLAY',
  studyAreaId?: string | null
): Promise<CorridorLOSResponse> {
  const query = new URLSearchParams({
    policy_standard: policyStandard,
    source_mode: sourceMode
  });
  if (studyAreaId) {
    query.set('study_area_id', studyAreaId);
  }
  const res = await resilientFetch(
    `${API_BASE}/traffic/corridor/los?${query.toString()}`
  );
  if (!res.ok) throw new Error('Failed to fetch corridor LOS analysis');
  return res.json();
}

export async function fetchTrafficPolicies(): Promise<PolicyStandardInfo[]> {
  const res = await resilientFetch(`${API_BASE}/traffic/policies`);
  if (!res.ok) throw new Error('Failed to fetch traffic policies');
  return res.json();
}

export async function fetchIntersectionSPaT(intersectionId: string): Promise<SPaTState> {
  const res = await resilientFetch(`${API_BASE}/traffic/signals/${encodeURIComponent(intersectionId)}/spat`);
  if (!res.ok) throw new Error(`Failed to fetch SPaT for ${intersectionId}: ${res.status}`);
  return res.json();
}

export async function fetchSPaTHistory(
  intersectionId: string,
  limit: number = 20
): Promise<SPaTHistoryRecord[]> {
  try {
    const res = await resilientFetch(
      `${API_BASE}/traffic/signals/${encodeURIComponent(intersectionId)}/spat/history?limit=${limit}`
    );
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function fetchTransitStops(studyAreaId?: string | null): Promise<import('../types/twin').TransitStopsListResponse> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/transit/stops${query}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch transit stops: ${res.status}`);
  }
  return res.json();
}

export async function fetchIntersectionOptimalTiming(
  intersectionId: string,
  baselineCycleSec: number = 90
): Promise<WebsterTimingPlan> {
  const res = await resilientFetch(
    `${API_BASE}/traffic/intersection/${encodeURIComponent(intersectionId)}/optimal-timing?baseline_cycle_sec=${baselineCycleSec}`
  );
  if (!res.ok) throw new Error(`Failed to fetch optimal timing for ${intersectionId}: ${res.status}`);
  return res.json();
}

export async function fetchEnergyTopology(studyAreaId?: string | null): Promise<EnergyTopologyTreeResponse> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/energy/topology${query}`);
  if (!res.ok) throw new Error('Failed to fetch electrical network topology');
  return res.json();
}

export async function fetchLiveEnergyTelemetry(studyAreaId?: string | null): Promise<EnergyAssetTelemetry[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/energy/telemetry/live${query}`);
  if (!res.ok) throw new Error('Failed to fetch live energy telemetry');
  return res.json();
}

export async function fetchMicrogridSummary(studyAreaId?: string | null): Promise<MicrogridSummary> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/energy/summary${query}`);
  if (!res.ok) throw new Error('Failed to fetch microgrid summary');
  return res.json();
}

export async function fetchEnergyHistory(assetId: string, limit: number = 40): Promise<any[]> {
  try {
    const res = await resilientFetch(`${API_BASE}/energy/telemetry/history?asset_id=${encodeURIComponent(assetId)}&limit=${limit}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function triggerEnergyTick(stepSeconds: number = 5, studyAreaId?: string | null): Promise<any[]> {
  const clampedStep = Math.max(1, Math.min(3600, Math.round(stepSeconds)));
  const params = new URLSearchParams({ step_seconds: String(clampedStep) });
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const res = await resilientFetch(
    `${API_BASE}/energy/telemetry/tick?${params.toString()}`,
    {
      method: 'POST',
      headers: getAuthHeaders()
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      throw new Error(errBody.detail || 'Operational officer authentication required to advance energy simulation.');
    }
    throw new Error(errBody.detail || `Failed to trigger energy telemetry tick (${res.status})`);
  }
  return res.json();
}

export async function advanceEnergyTelemetry(stepSeconds: number = 60, studyAreaId?: string | null): Promise<any[]> {
  return triggerEnergyTick(stepSeconds, studyAreaId);
}

export interface FeederThermalMargin {
  feederId: string;
  name: string;
  voltageKv: number;
  currentAmps: number;
  ratedCurrentAmps: number;
  thermalLoadingRatio: number;
  thermalLoadingPct: number;
  status: 'NOMINAL' | 'WARNING' | 'CRITICAL_OVERLOAD_RISK';
  availableHeadroomKw: number;
  activePowerKw: number;
  reactivePowerKvar: number;
  apparentPowerKva: number;
  powerFactor: number;
  cableLengthMeters: number;
  conductorResistanceOhm: number;
  branchLossKw: number;
}

export interface PowerBalanceResponse {
  substationId: string;
  timestamp: string;
  pccGridImportKw: number | null;
  solarGenerationKw: number;
  bessNetPowerKw: number;
  facilityTotalLoadKw: number;
  technicalLossesKw: number;
  powerBalanceResidualKw: number;
  residualShare: number;
  residualShareThreshold: number;
  gridMeterStatus: 'MEASURED' | 'MISSING';
  maxFeederLoadingRatio: number;
  criticalFeederId?: string;
  thermalAlertStatus: 'NOMINAL' | 'WARNING' | 'CRITICAL_OVERLOAD_RISK';
  feeders: FeederThermalMargin[];
  provenance: {
    sourceMode: string;
    solverMethod: string;
    qualityStatus: string;
  };
}

export async function fetchPowerBalance(substationId?: string, studyAreaId?: string | null): Promise<PowerBalanceResponse> {
  const params = new URLSearchParams();
  if (substationId) params.set('substation_id', substationId);
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const qs = params.toString();
  const url = `${API_BASE}/energy/power-balance${qs ? `?${qs}` : ''}`;
  const res = await resilientFetch(url);
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `Failed to fetch electrical power balance (${res.status})`);
  }
  return res.json();
}

export async function fetchFeederThermalMargins(substationId?: string, studyAreaId?: string | null): Promise<FeederThermalMargin[]> {
  const params = new URLSearchParams();
  if (substationId) params.set('substation_id', substationId);
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const qs = params.toString();
  const url = `${API_BASE}/energy/feeders/thermal-margins${qs ? `?${qs}` : ''}`;
  const res = await resilientFetch(url);
  if (!res.ok) throw new Error('Failed to fetch feeder thermal margins');
  return res.json();
}

export async function fetchPowerBalanceHistory(substationId?: string, limit: number = 30, studyAreaId?: string | null): Promise<any[]> {
  try {
    const params = new URLSearchParams({ limit: String(limit) });
    if (substationId) params.set('substation_id', substationId);
    if (studyAreaId) params.set('study_area_id', studyAreaId);
    const url = `${API_BASE}/energy/power-balance/history?${params.toString()}`;
    const res = await resilientFetch(url);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export interface AccessInquiryPayload {
  organization: string;
  work_email: string;
  contact_name: string;
  jurisdiction: string;
  domain?: string;
  infrastructure_scale?: string;
  message?: string;
}

export interface AccessInquiryResponse {
  inquiry_id: string;
  status: string;
  received_at: string;
  message: string;
}

export interface AccessInquiryRecord {
  id: string;
  organization: string;
  work_email: string;
  contact_name: string;
  jurisdiction: string;
  domain: string;
  infrastructure_scale?: string;
  message?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  assigned_role?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  rejection_reason?: string;
  created_at: string;
}

export interface ApproveInquiryResponse {
  inquiry_id: string;
  status: string;
  assigned_role: string;
  magic_token: string;
  magic_link: string;
  expires_at: string;
  email_payload: {
    to: string;
    subject: string;
    body: string;
  };
}

export async function submitAccessInquiry(payload: AccessInquiryPayload): Promise<AccessInquiryResponse> {
  const res = await fetch(`${API_BASE}/inquiries/request-access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Failed to submit access inquiry.');
  }
  return res.json();
}

export async function fetchAccessInquiries(statusFilter?: string): Promise<AccessInquiryRecord[]> {
  const url = statusFilter
    ? `${API_BASE}/inquiries?status_filter=${encodeURIComponent(statusFilter)}`
    : `${API_BASE}/inquiries`;
  const res = await resilientFetch(url, { headers: getAuthHeaders() });
  if (!res.ok) throw new Error('Failed to fetch access inquiries');
  return res.json();
}

export async function approveAccessInquiry(
  inquiryId: string,
  payload: { assigned_role: string; expiry_days?: number; reviewer_notes?: string }
): Promise<ApproveInquiryResponse> {
  const res = await fetch(`${API_BASE}/inquiries/${encodeURIComponent(inquiryId)}/approve`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Failed to approve inquiry.');
  }
  return res.json();
}

export async function rejectAccessInquiry(
  inquiryId: string,
  rejectionReason: string
): Promise<{ inquiry_id: string; status: string; rejection_reason: string }> {
  const res = await fetch(`${API_BASE}/inquiries/${encodeURIComponent(inquiryId)}/reject`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ rejection_reason: rejectionReason })
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Failed to reject inquiry.');
  }
  return res.json();
}

export async function redeemMagicLink(token: string): Promise<AuthUser> {
  const res = await fetch(`${API_BASE}/auth/magic-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token })
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || 'Magic link is invalid or expired.');
  }
  return res.json();
}

export async function fetchEnergyAdvisories(status?: string, studyAreaId?: string | null): Promise<EnergyAdvisoryDossier[]> {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const qs = params.toString();
  const res = await resilientFetch(`${API_BASE}/energy/advisories${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error('Failed to fetch energy demand-response advisories');
  return res.json();
}

export async function fetchEnergyAdvisoryDetail(advisoryId: string): Promise<EnergyAdvisoryDossier> {
  const res = await resilientFetch(`${API_BASE}/energy/advisories/${encodeURIComponent(advisoryId)}`);
  if (!res.ok) throw new Error(`Failed to fetch energy advisory ${advisoryId}`);
  return res.json();
}

export async function authorizeEnergyAdvisory(
  advisoryId: string,
  payload: AuthorizeEnergyAdvisoryPayload
): Promise<EnergyDispatchWorkOrder> {
  const res = await fetch(`${API_BASE}/energy/advisories/${encodeURIComponent(advisoryId)}/authorize`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || `Failed to authorize energy advisory ${advisoryId}`);
  }
  return res.json();
}

export async function fetchEnergyDispatchTicket(advisoryId: string): Promise<EnergyDispatchWorkOrder> {
  const res = await resilientFetch(`${API_BASE}/energy/advisories/${encodeURIComponent(advisoryId)}/dispatch-ticket`);
  if (!res.ok) throw new Error(`Failed to fetch dispatch ticket for advisory ${advisoryId}`);
  return res.json();
}

// ============================================================================
// Building Thermal Network & Dynamic Occupancy Setback (TASK-09 / ENERGY-09)
// ============================================================================

export interface BuildingZoneThermalState {
  zoneId: string;
  buildingId: string;
  zoneName: string;
  floorNumber: number;
  floorAreaSqm: number;
  thermalCapacitanceCin: number;
  thermalCapacitanceCenv: number;
  thermalResistanceR1: number;
  thermalResistanceR2: number;
  chillerCoolingCop: number;
  nominalSetpointC: number;
  observedAt?: string;
  occupantCount: number;
  co2Ppm: number;
  occupancyDensityPaxSqm: number;
  hvacMode: string;
  currentTempC: number;
  envelopeTempC: number;
  coolingKwTh: number;
  chillerElectricalKw: number;
  ashrae55Compliant: boolean;
  sourceMode?: string;
}

export interface DiurnalProfileHour {
  hour: number;
  timestamp: string;
  tempAmbientC: number;
  occupantCount: number;
  occupancyDensityPaxSqm: number;
  hvacMode: string;
  tempIndoorC: number;
  tempEnvelopeC: number;
  coolingDemandKwTh: number;
  chillerElectricalKw: number;
  electricityTariffInrKwh: number;
  hourlyCostInr: number;
  ashrae55Compliant: boolean;
}

export interface PrecoolingSimulationResult {
  zoneId: string;
  zoneName: string;
  generatedAt: string;
  sourceMode: string;
  baselineProfile: DiurnalProfileHour[];
  precoolingProfile: DiurnalProfileHour[];
  baselineTotalEnergyKwh: number;
  precoolingTotalEnergyKwh: number;
  baselineTotalCostInr: number;
  precoolingTotalCostInr: number;
  costSavingsInr: number;
  costSavingsPct: number;
  peakDemandReductionKw: number;
  peakDemandReductionPct: number;
  ashrae55ViolationsBaseline: number;
  ashrae55ViolationsPrecooling: number;
  nonActuationDisclaimer: string;
}

export async function fetchThermalZones(studyAreaId?: string | null): Promise<BuildingZoneThermalState[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/energy/zones${query}`);
  if (!res.ok) throw new Error('Failed to fetch building thermal zones');
  return res.json();
}

export async function fetchZoneThermalState(zoneId: string): Promise<BuildingZoneThermalState> {
  const res = await resilientFetch(`${API_BASE}/energy/zones/${encodeURIComponent(zoneId)}/thermal-state`);
  if (!res.ok) throw new Error(`Failed to fetch thermal state for zone ${zoneId}`);
  return res.json();
}

export interface ThermalSimulationStepPayload {
  zoneId: string;
  zoneName?: string;
  observedAt?: string;
  tempIndoorC?: number;
  tempEnvelopeC?: number;
  tempAmbientC?: number;
  occupantCount?: number;
  occupancyDensityPaxSqm?: number;
  co2Ppm?: number;
  internalHeatGainKw?: number;
  coolingDemandKwTh?: number;
  chillerElectricalKw?: number;
  hvacMode?: string;
  targetSetpointC?: number;
  ashrae55Compliant?: boolean;
  comfortDeviationC?: number;
  sourceMode?: string;
}

export function normalizeZoneThermalState(
  baseline: BuildingZoneThermalState,
  raw: Partial<BuildingZoneThermalState> & ThermalSimulationStepPayload
): BuildingZoneThermalState {
  return {
    ...baseline,
    zoneId: raw.zoneId || baseline.zoneId,
    buildingId: raw.buildingId ?? baseline.buildingId,
    zoneName: raw.zoneName ?? baseline.zoneName,
    floorNumber: typeof raw.floorNumber === 'number' ? raw.floorNumber : baseline.floorNumber,
    floorAreaSqm: typeof raw.floorAreaSqm === 'number' ? raw.floorAreaSqm : baseline.floorAreaSqm,
    thermalCapacitanceCin:
      typeof raw.thermalCapacitanceCin === 'number' ? raw.thermalCapacitanceCin : baseline.thermalCapacitanceCin,
    thermalCapacitanceCenv:
      typeof raw.thermalCapacitanceCenv === 'number' ? raw.thermalCapacitanceCenv : baseline.thermalCapacitanceCenv,
    thermalResistanceR1:
      typeof raw.thermalResistanceR1 === 'number' ? raw.thermalResistanceR1 : baseline.thermalResistanceR1,
    thermalResistanceR2:
      typeof raw.thermalResistanceR2 === 'number' ? raw.thermalResistanceR2 : baseline.thermalResistanceR2,
    chillerCoolingCop:
      typeof raw.chillerCoolingCop === 'number' ? raw.chillerCoolingCop : baseline.chillerCoolingCop,
    nominalSetpointC:
      typeof raw.nominalSetpointC === 'number'
        ? raw.nominalSetpointC
        : typeof raw.targetSetpointC === 'number'
        ? raw.targetSetpointC
        : baseline.nominalSetpointC,
    observedAt: raw.observedAt ?? baseline.observedAt,
    occupantCount: typeof raw.occupantCount === 'number' ? raw.occupantCount : baseline.occupantCount,
    co2Ppm: typeof raw.co2Ppm === 'number' ? raw.co2Ppm : baseline.co2Ppm,
    occupancyDensityPaxSqm:
      typeof raw.occupancyDensityPaxSqm === 'number' ? raw.occupancyDensityPaxSqm : baseline.occupancyDensityPaxSqm,
    hvacMode: raw.hvacMode ?? baseline.hvacMode,
    currentTempC:
      typeof raw.currentTempC === 'number'
        ? raw.currentTempC
        : typeof raw.tempIndoorC === 'number'
        ? raw.tempIndoorC
        : baseline.currentTempC,
    envelopeTempC:
      typeof raw.envelopeTempC === 'number'
        ? raw.envelopeTempC
        : typeof raw.tempEnvelopeC === 'number'
        ? raw.tempEnvelopeC
        : baseline.envelopeTempC,
    coolingKwTh:
      typeof raw.coolingKwTh === 'number'
        ? raw.coolingKwTh
        : typeof raw.coolingDemandKwTh === 'number'
        ? raw.coolingDemandKwTh
        : baseline.coolingKwTh,
    chillerElectricalKw:
      typeof raw.chillerElectricalKw === 'number' ? raw.chillerElectricalKw : baseline.chillerElectricalKw,
    ashrae55Compliant:
      typeof raw.ashrae55Compliant === 'boolean' ? raw.ashrae55Compliant : baseline.ashrae55Compliant,
    sourceMode: raw.sourceMode ?? baseline.sourceMode,
  };
}

export async function stepZoneSimulation(
  zoneId: string,
  payload: {
    dtSeconds?: number;
    tempAmbientC?: number;
    occupantCount?: number;
    lightingKw?: number;
    plugKw?: number;
    enableDynamicSetback?: boolean;
  } = {}
): Promise<BuildingZoneThermalState | (Partial<BuildingZoneThermalState> & ThermalSimulationStepPayload)> {
  const res = await fetch(`${API_BASE}/energy/zones/${encodeURIComponent(zoneId)}/step`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `Failed to advance thermal simulation for zone ${zoneId}`);
  }
  return res.json();
}

export async function simulateZonePrecooling(
  zoneId: string,
  payload: {
    targetPrecoolTempC?: number;
    precoolStartHour?: number;
    precoolEndHour?: number;
    peakStartHour?: number;
    peakEndHour?: number;
    offPeakTariffInrKwh?: number;
    peakTariffInrKwh?: number;
    normalTariffInrKwh?: number;
  } = {}
): Promise<PrecoolingSimulationResult> {
  const res = await fetch(`${API_BASE}/energy/zones/${encodeURIComponent(zoneId)}/simulate-precooling`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Failed to simulate pre-cooling strategy for zone ${zoneId}`);
  return res.json();
}

export interface SolarPVArrayInfo {
  arrayId: string;
  facilityId: string;
  inverterId: string;
  collectorAreaSqm: number;
  nominalEfficiency: number;
  thermalDeratingCoeff: number;
  tiltDegrees: number;
  azimuthDegrees: number;
  ratedPeakPowerKw: number;
}

export interface SolarForecastPoint {
  horizonMinutes: number;
  targetTimestamp: string;
  localHour: number;
  ghiWPerSqm: number;
  poaIrradianceWPerSqm: number;
  ambientTemperatureC: number;
  cellTemperatureC: number;
  thermalDeratingFactor: number;
  thermalDeratingLossPct: number;
  expectedPowerKw: number;
  isDaylight: boolean;
}

export interface SolarPVForecastResponse {
  arrayId: string;
  facilityId: string;
  inverterId: string;
  forecastGeneratedAt: string;
  sourceMode: string;
  qualityStatus: string;
  ratedPeakPowerKw: number;
  collectorAreaSqm: number;
  nominalEfficiency: number;
  thermalDeratingCoeff: number;
  dailyExpectedEnergyKwh: number;
  peakExpectedPowerKw: number;
  horizons: SolarForecastPoint[];
  curve24h: SolarForecastPoint[];
  advisoryNotice: string;
}

export interface SolarPerformanceEvaluationResponse {
  arrayId: string;
  facilityId: string;
  inverterId: string;
  evaluatedAt: string;
  measuredPowerKw: number;
  expectedPhysicalPowerKw: number;
  ghiWPerSqm: number;
  ambientTemperatureC: number;
  windSpeedMs: number;
  cellTemperatureC: number;
  thermalDeratingFactor: number;
  thermalDeratingLossPct: number;
  performanceRatio: number | null;
  diagnosticStatus: string;
  advisoryAction: string;
  sourceMode: string;
  nonActuationDisclaimer: string;
}

export async function fetchSolarArrays(studyAreaId?: string | null): Promise<SolarPVArrayInfo[]> {
  const query = studyAreaId ? `?study_area_id=${encodeURIComponent(studyAreaId)}` : '';
  const res = await resilientFetch(`${API_BASE}/energy/solar/arrays${query}`);
  if (!res.ok) throw new Error('Failed to fetch solar PV arrays');
  return res.json();
}

export async function fetchSolarPVForecast(
  arrayId: string,
  params?: {
    horizonHours?: number;
    ambientTempC?: number;
    windSpeedMs?: number;
    cloudCoverPct?: number;
  }
): Promise<SolarPVForecastResponse> {
  const query = new URLSearchParams();
  if (params?.horizonHours !== undefined) query.set('horizon_hours', String(params.horizonHours));
  if (params?.ambientTempC !== undefined) query.set('ambient_temp_c', String(params.ambientTempC));
  if (params?.windSpeedMs !== undefined) query.set('wind_speed_ms', String(params.windSpeedMs));
  if (params?.cloudCoverPct !== undefined) query.set('cloud_cover_pct', String(params.cloudCoverPct));
  const qs = query.toString();
  const url = `${API_BASE}/energy/solar/${encodeURIComponent(arrayId)}/forecast${qs ? `?${qs}` : ''}`;
  const res = await resilientFetch(url);
  if (!res.ok) throw new Error(`Failed to fetch solar PV forecast for ${arrayId}`);
  return res.json();
}

export async function evaluateSolarPerformance(
  arrayId: string,
  payload: {
    measuredKw: number;
    ghiWPerSqm: number;
    ambientTempC?: number;
    windSpeedMs?: number;
  }
): Promise<SolarPerformanceEvaluationResponse> {
  const res = await fetch(`${API_BASE}/energy/solar/${encodeURIComponent(arrayId)}/evaluate-performance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Failed to evaluate solar performance for ${arrayId}`);
  return res.json();
}

export async function fetchStudyAreas(): Promise<{ studyAreas: StudyAreaSummary[]; count: number }> {
  const res = await resilientFetch(`${API_BASE}/study-areas`);
  if (!res.ok) throw new Error('Failed to fetch study areas');
  return res.json();
}

export async function fetchStudyAreaDetail(studyAreaId: string): Promise<{ studyArea: StudyAreaSummary }> {
  const res = await resilientFetch(`${API_BASE}/study-areas/${encodeURIComponent(studyAreaId)}`);
  if (!res.ok) throw new Error(`Failed to fetch study area ${studyAreaId}`);
  return res.json();
}

export async function onboardStudyArea(
  payload: StudyAreaOnboardRequest
): Promise<{ studyArea: StudyAreaSummary }> {
  const res = await resilientFetch(`${API_BASE}/study-areas/onboard`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Failed to onboard study area (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) detail = String(errBody.detail);
    } catch {
      // Ignore parse fallback
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function verifyStudyAreaLayers(
  studyAreaId: string,
  layers: Record<string, boolean>
): Promise<{ studyArea: StudyAreaSummary }> {
  const res = await resilientFetch(`${API_BASE}/study-areas/${encodeURIComponent(studyAreaId)}/verify`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ layers }),
  });
  if (!res.ok) {
    let detail = `Failed to verify study area ${studyAreaId} (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) detail = String(errBody.detail);
    } catch {
      // Ignore parse fallback
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function fetchStudyAreaTopology(
  studyAreaId: string
): Promise<{ topology: StudyAreaTopology }> {
  const res = await resilientFetch(`${API_BASE}/study-areas/${encodeURIComponent(studyAreaId)}/topology`);
  if (!res.ok) throw new Error(`Failed to fetch topology for ${studyAreaId}`);
  return res.json();
}

export interface FetchOsmTopologyPayload {
  studyAreaId?: string;
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  primaryHighway?: string;
  latitude?: number;
  longitude?: number;
  radiusKm?: number;
  seedGeojson?: Record<string, unknown>;
}

export interface FetchOsmTopologyResponse {
  networkGeojson: Record<string, unknown>;
  centerLatitude: number;
  centerLongitude: number;
  resolvedLocation: string;
  summary: import('../types/twin').OsmTopologySummary;
}

export async function fetchOsmCorridorTopology(
  payload: FetchOsmTopologyPayload
): Promise<FetchOsmTopologyResponse> {
  const res = await resilientFetch(`${API_BASE}/study-areas/fetch-osm`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Failed to fetch OSM map geometry (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) detail = String(errBody.detail);
    } catch {
      // Ignore parse fallback
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function enrichStudyAreaOsm(
  studyAreaId: string,
  primaryHighway?: string
): Promise<{
  studyArea: StudyAreaSummary;
  topology: StudyAreaTopology;
  summary: import('../types/twin').OsmTopologySummary;
}> {
  const res = await resilientFetch(
    `${API_BASE}/study-areas/${encodeURIComponent(studyAreaId)}/enrich-osm`,
    {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ primaryHighway: primaryHighway || '' }),
    }
  );
  if (!res.ok) {
    let detail = `Failed to enrich study area with OSM map data (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) detail = String(errBody.detail);
    } catch {
      // Ignore parse fallback
    }
    throw new Error(detail);
  }
  return res.json();
}

export interface BessOptimizationSlot {
  hour: number;
  tariffRateInr: number;
  action: 'CHARGE' | 'DISCHARGE' | 'STANDBY';
  powerKw: number;
  targetSoCPct: number;
  loadKw: number;
  solarKw: number;
  gridImportKw: number;
  feedinKw: number;
  storedEnergyKwh: number;
  netPowerKw: number;
}

export interface BessOptimizationResult {
  recommendationId: string;
  facilityId: string;
  generatedAt: string;
  targetScheduleDate: string;
  projectedCostSavingsInr: number;
  costSavingsPct: number;
  peakShavingReductionKw: number;
  batteryCycleWearEquivalent: number;
  unmanagedPeakKw: number;
  optimizedPeakKw: number;
  unmanagedCostInr: number;
  optimizedCostInr: number;
  hourlySchedule: BessOptimizationSlot[];
  governanceNotice: string;
  provenance: Record<string, any>;
}

export interface GridSafetyGatewayStatus {
  gatewayOperational: boolean;
  currentSetpointKw: number;
  currentControlMode: number;
  currentControlModeLabel: string;
  failsafeActive: boolean;
  lastHeartbeatTimestamp: string;
  lastHeartbeatSender: string;
  heartbeatAgeSeconds: number;
  heartbeatTimeoutLimitSeconds: number;
  watchdogCounter: number;
  nominalVoltageV: number;
  voltageOperatingEnvelopeV: number[];
  rampRateSlewLimitPctPerMin: number;
  deadbandThresholdKw: number;
  statistics: Record<string, number>;
  governanceNotice: string;
}

export interface GridSafetyValidationResult {
  isSafe: boolean;
  actionTaken: string;
  approvedPowerKw: number;
  controlMode: number;
  controlModeLabel: string;
  interlockBitmask: number;
  voltageCompliant: boolean;
  rampRateCompliant: boolean;
  deadbandCompliant: boolean;
  heartbeatAlive: boolean;
  diagnosticReason?: string;
}

export async function optimizeBessSchedule(payload: {
  facilityId: string;
  targetScheduleDate?: string;
  initialSocPct?: number;
  contractDemandCeilingKw?: number;
  demandPenaltyRateInr?: number;
  capacityKwh?: number;
}): Promise<BessOptimizationResult> {
  const res = await fetch(`${API_BASE}/energy/bess/optimize`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Failed to optimize BESS schedule (${res.status})`);
  return res.json();
}

export async function fetchBessSchedule(facilityId: string, studyAreaId?: string | null): Promise<BessOptimizationResult> {
  const params = new URLSearchParams({ facility_id: facilityId });
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const res = await resilientFetch(`${API_BASE}/energy/bess/schedule?${params.toString()}`);
  if (!res.ok) throw new Error(`Failed to fetch active BESS schedule (${res.status})`);
  return res.json();
}

export async function fetchGridGatewayStatus(): Promise<GridSafetyGatewayStatus> {
  const res = await resilientFetch(`${API_BASE}/energy/dispatch/gateway-status`);
  if (!res.ok) throw new Error(`Failed to fetch grid safety gateway status (${res.status})`);
  return res.json();
}

export async function validateDispatchSafety(payload: Record<string, any>): Promise<GridSafetyValidationResult> {
  const res = await fetch(`${API_BASE}/energy/dispatch/validate-safety`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Failed to validate dispatch safety (${res.status})`);
  return res.json();
}

export async function serializeOpenAdrDispatch(payload: Record<string, any>): Promise<Record<string, any>> {
  const res = await fetch(`${API_BASE}/energy/dispatch/serialize-openadr`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Failed to serialize OpenADR dispatch (${res.status})`);
  return res.json();
}

export async function serializeModbusDispatch(payload: Record<string, any>): Promise<Record<string, any>> {
  const res = await fetch(`${API_BASE}/energy/dispatch/serialize-modbus`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Failed to serialize Modbus dispatch (${res.status})`);
  return res.json();
}

export async function sendDispatchHeartbeat(senderId = 'FACILITY-HMI-CONSOLE-01'): Promise<Record<string, any>> {
  const res = await fetch(`${API_BASE}/energy/dispatch/heartbeat`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ sender_id: senderId }),
  });
  if (!res.ok) throw new Error(`Failed to send dispatch heartbeat (${res.status})`);
  return res.json();
}

export interface FeatureDriftResponse {
  overallStatus: string;
  status?: string;
  maxPsi: number | null;
  qualityFlag?: string;
  driftedFeaturesCount: number;
  warningFeaturesCount: number;
  driftedFeatures: string[];
  warningFeatures: string[];
  recommendation?: string;
  perFeatureMetrics: Record<string, any>;
}

export interface SHMStructureSummary {
  studyAreaId?: string | null;
  structureId: string;
  structureName: string;
  totalSpans: number;
  sensorCount: number;
  latestStatus: string;
  lastObservedAt?: string | null;
  peakVibrationMms: number;
  peakStrainMicrostrain: number;
  resonantFrequencyHz: number;
  resonantDriftPct: number;
}

export async function fetchFeatureDrift(hoursAgo = 6): Promise<FeatureDriftResponse> {
  const res = await resilientFetch(`${API_BASE}/analytics/drift?hours_ago=${encodeURIComponent(String(hoursAgo))}`);
  if (!res.ok) throw new Error(`Failed to fetch feature drift diagnostics (${res.status})`);
  return res.json();
}

export async function fetchShmStructures(studyAreaId?: string | null): Promise<SHMStructureSummary[]> {
  const params = new URLSearchParams();
  if (studyAreaId) params.set('study_area_id', studyAreaId);
  const qs = params.toString();
  const res = await resilientFetch(`${API_BASE}/shm/structures${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error(`Failed to fetch SHM structures (${res.status})`);
  return res.json();
}


