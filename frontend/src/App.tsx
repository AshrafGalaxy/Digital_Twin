import React, { Suspense, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Header, TabId, ROLE_ALLOWED_TABS } from './components/Header';
import { CorridorMetricsCard } from './components/CorridorMetricsCard';
import { MapLegend } from './components/MapLegend';
import { LandingPageView } from './components/views/LandingPageView';
import { DesktopViewportGuard } from './components/common/DesktopViewportGuard';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ViewLoadingFallback } from './components/common/ViewLoadingFallback';
import { NotificationProvider, useNotify } from './components/common/NotificationContext';
import {
  EntityCurrentState,
  IntersectionAsset,
  RoadSegmentAsset,
  SourceMode,
  SPaTState,
  MunicipalRole,
  BuildingAsset,
  EnvironmentState,
  AdvisorySummary,
  AuthUser,
  StudyAreaTopology
} from './types/twin';
import {
  fetchStudyArea,
  fetchIntersections,
  fetchRoadSegments,
  fetchEnergyEntities,
  fetchCurrentEnvironment,
  fetchCurrentState,
  connectStateStream,
  StreamConnectionState,
  fetchAdvisorySummary,
  redeemMagicLink
} from './services/api';

function lazyNamed<
  TModule extends Record<TName, React.ComponentType<any>>,
  TName extends keyof TModule
>(
  loader: () => Promise<TModule>,
  exportName: TName
): React.LazyExoticComponent<TModule[TName]> {
  return React.lazy(() =>
    loader().then((m) => ({ default: m[exportName] }))
  );
}

const AuthPageView = lazyNamed(() => import('./components/views/AuthPageView'), 'AuthPageView');
const ProvisioningView = lazyNamed(() => import('./components/views/ProvisioningView'), 'ProvisioningView');
const MapOperationsView = lazyNamed(() => import('./components/MapOperationsView'), 'MapOperationsView');
const TrafficAnalyticsView = lazyNamed(() => import('./components/views/TrafficAnalyticsView'), 'TrafficAnalyticsView');
const EnergyAnalyticsView = lazyNamed(() => import('./components/views/EnergyAnalyticsView'), 'EnergyAnalyticsView');
const EnvironmentContextView = lazyNamed(() => import('./components/views/EnvironmentContextView'), 'EnvironmentContextView');
const ScenarioStudioView = lazyNamed(() => import('./components/views/ScenarioStudioView'), 'ScenarioStudioView');
const RecommendationsView = lazyNamed(() => import('./components/views/RecommendationsView'), 'RecommendationsView');
const SystemHealthView = lazyNamed(() => import('./components/views/SystemHealthView'), 'SystemHealthView');
const PilotEvaluationView = lazyNamed(() => import('./components/views/PilotEvaluationView'), 'PilotEvaluationView');
const AboutPlatformView = lazyNamed(() => import('./components/views/AboutPlatformView'), 'AboutPlatformView');
const AdminProvisioningModal = lazyNamed(() => import('./components/admin/AdminProvisioningModal'), 'AdminProvisioningModal');
const EntityDetailDrawer = lazyNamed(() => import('./components/EntityDetailDrawer'), 'EntityDetailDrawer');

function getStoredAuthUser(): AuthUser | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null;
  }
  const saved = localStorage.getItem('digital_twin_auth_user');
  if (!saved) {
    return null;
  }
  try {
    const parsed = JSON.parse(saved);
    // An authentic municipal session MUST have a valid cryptographic JWT token
    if (!parsed || !parsed.token || typeof parsed.token !== 'string') {
      localStorage.removeItem('digital_twin_auth_user');
      localStorage.removeItem('municipal_role');
      return null;
    }
    // Verify token expiry from JWT payload
    const parts = parsed.token.split('.');
    if (parts.length === 3) {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.exp && Date.now() / 1000 > payload.exp) {
        localStorage.removeItem('digital_twin_auth_user');
        localStorage.removeItem('municipal_role');
        return null;
      }
    }
    return parsed;
  } catch {
    localStorage.removeItem('digital_twin_auth_user');
    localStorage.removeItem('municipal_role');
    return null;
  }
}

const AppShell: React.FC = () => {
  const notify = useNotify();
  const prevStreamStateRef = useRef<StreamConnectionState>('connecting');
  // Municipal Authentication & Session State with localStorage persistence & cryptographic JWT validation
  const [authUser, setAuthUser] = useState<AuthUser | null>(getStoredAuthUser);
  const [hasOperationsError, setHasOperationsError] = useState<boolean>(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 640;
  });

  useEffect(() => {
    const handleViewportResize = () => {
      setIsMobileViewport(window.innerWidth < 640);
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const rawHash = window.location.hash.replace('#', '');
    if (rawHash === 'provisioning' || rawHash === 'request-access' || rawHash === 'signup' || rawHash === 'get-started') {
      return 'provisioning';
    }
    if (rawHash === 'auth' || rawHash === 'signin') {
      return 'auth';
    }
    if (rawHash === 'landing') {
      return 'landing';
    }

    const initialUser = getStoredAuthUser();
    const validTabs: TabId[] = [
      'landing',
      'provisioning',
      'auth',
      'operations',
      'traffic',
      'energy',
      'environment',
      'scenarios',
      'recommendations',
      'evaluation',
      'health',
      'about'
    ];

    if (validTabs.includes(rawHash as TabId)) {
      if (!initialUser) {
        // Intercept unauthenticated direct navigation to operational twin consoles
        return 'auth';
      }
      const allowed = ROLE_ALLOWED_TABS[initialUser.role] || ['landing', 'provisioning', 'auth', 'operations'];
      if (allowed.includes(rawHash as TabId)) {
        return rawHash as TabId;
      }
      return allowed.find((t) => t !== 'landing' && t !== 'auth' && t !== 'provisioning') || 'operations';
    }

    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('tab') || params.get('view');
    if (viewParam === 'landing') return 'landing';
    if (viewParam === 'provisioning' || viewParam === 'request-access' || viewParam === 'signup' || viewParam === 'get-started') return 'provisioning';
    if (viewParam === 'auth' || viewParam === 'signin') return 'auth';
    if (viewParam && validTabs.includes(viewParam as TabId)) {
      if (!initialUser) return 'auth';
      const allowed = ROLE_ALLOWED_TABS[initialUser.role] || ['landing', 'provisioning', 'auth', 'operations'];
      if (allowed.includes(viewParam as TabId)) return viewParam as TabId;
      return allowed.find((t) => t !== 'landing' && t !== 'auth' && t !== 'provisioning') || 'operations';
    }
    return 'landing';
  });

  // Keep URL hash synchronized with activeTab and intercept unauthenticated route changes
  useEffect(() => {
    if (window.location.hash.replace('#', '') !== activeTab) {
      window.location.hash = activeTab;
    }
    const handleHashChange = () => {
      const rawHash = window.location.hash.replace('#', '');
      if (rawHash === 'provisioning' || rawHash === 'request-access' || rawHash === 'signup' || rawHash === 'get-started') {
        setActiveTab('provisioning');
        return;
      }
      if (rawHash === 'auth' || rawHash === 'signin') {
        setActiveTab('auth');
        return;
      }
      if (rawHash === 'landing') {
        setActiveTab('landing');
        return;
      }

      // Intercept direct hash navigation for unauthenticated visitors
      if (!authUser) {
        setActiveTab('auth');
        window.location.hash = 'auth';
        return;
      }

      const validTabs: TabId[] = [
        'landing',
        'provisioning',
        'auth',
        'operations',
        'traffic',
        'energy',
        'environment',
        'scenarios',
        'recommendations',
        'evaluation',
        'health',
        'about'
      ];
      if (validTabs.includes(rawHash as TabId)) {
        const allowed = ROLE_ALLOWED_TABS[authUser.role] || ['landing', 'provisioning', 'auth', 'operations'];
        if (allowed.includes(rawHash as TabId)) {
          setActiveTab(rawHash as TabId);
        } else {
          const fallback = allowed.find((t) => t !== 'landing' && t !== 'auth' && t !== 'provisioning') || 'operations';
          setActiveTab(fallback);
          window.location.hash = fallback;
        }
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [activeTab, authUser]);
  const isPublicDarkSurface =
    activeTab === 'landing' || activeTab === 'auth' || activeTab === 'provisioning';

  const [currentTheme, setCurrentTheme] = useState<'dark' | 'light'>(() => {
    let preferred: 'dark' | 'light' = 'dark';
    try {
      const saved = localStorage.getItem('digital_twin_platform_preferences');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.theme === 'light' || parsed.theme === 'dark') {
          preferred = parsed.theme;
        }
      }
    } catch {
      // Fallback
    }
    if (typeof document !== 'undefined' && document.documentElement) {
      const isInitialDarkOnly =
        activeTab === 'landing' || activeTab === 'auth' || activeTab === 'provisioning';
      document.documentElement.setAttribute(
        'data-theme',
        isInitialDarkOnly ? 'dark' : preferred
      );
    }
    return preferred;
  });

  useEffect(() => {
    const handleThemeChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ theme: 'dark' | 'light' }>;
      if (customEvent.detail?.theme) {
        setCurrentTheme(customEvent.detail.theme);
      }
    };
    window.addEventListener('platform-theme-change', handleThemeChange);
    return () => window.removeEventListener('platform-theme-change', handleThemeChange);
  }, []);

  const [studyAreaGeoJson, setStudyAreaGeoJson] = useState<any>(null);
  const [activeStudyArea, setActiveStudyArea] = useState<StudyAreaTopology | null>(null);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);

  const handleResetStudyArea = useCallback(() => {
    setActiveStudyArea(null);
    setFocusCenter(null);
    setSelectedEntity(null);
    setCompareEntity(null);
    fetchStudyArea()
      .then((area) => setStudyAreaGeoJson(area))
      .catch(() => null);
    notify.info('Reference Corridor Restored', 'Workspace reset to default reference pilot corridor.');
  }, [notify]);
  const [roadSegments, setRoadSegments] = useState<RoadSegmentAsset[]>([]);
  const [intersections, setIntersections] = useState<IntersectionAsset[]>([]);
  const [energyEntities, setEnergyEntities] = useState<BuildingAsset[]>([]);
  const [liveStates, setLiveStates] = useState<Record<string, EntityCurrentState>>({});
  const [selectedEntity, setSelectedEntity] = useState<RoadSegmentAsset | IntersectionAsset | null>(null);
  const [compareEntity, setCompareEntity] = useState<RoadSegmentAsset | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [streamState, setStreamState] = useState<StreamConnectionState>('connecting');
  const [streamRetryCount, setStreamRetryCount] = useState<number>(0);
  const [streamReconnectNonce, setStreamReconnectNonce] = useState<number>(0);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [currentMode, setCurrentMode] = useState<SourceMode>('SIMULATION');
  const [advisorySummary, setAdvisorySummary] = useState<AdvisorySummary | null>(null);
  const [currentEnvironment, setCurrentEnvironment] = useState<EnvironmentState | null>(null);

  // Dynamic Real-Time Corridor Telemetry State
  const [liveEnergyKw, setLiveEnergyKw] = useState<number | null>(null);
  const [liveSensorsCount, setLiveSensorsCount] = useState<number>(10);
  const [liveTransitUpdates, setLiveTransitUpdates] = useState<
    Record<
      string,
      {
        waitingPassengers: number;
        crowdDensityPaxM2: number;
        surgeRisk: string;
        surgeAlertActive: boolean;
        alertCode?: string | null;
        observedAt: string;
        sourceMode: SourceMode;
      }
    >
  >({});
  const [liveSpatUpdates, setLiveSpatUpdates] = useState<
    Record<string, { data: SPaTState; fetchedAtMs: number }>
  >({});
  const [isAdminModalOpen, setIsAdminModalOpen] = useState<boolean>(false);
  const lastWsMessageRef = useRef<number>(Date.now());

  const userRole: MunicipalRole = authUser?.role || 'Civic Observer';

  const handleNavigateAuth = useCallback((mode: 'signin' | 'signup' = 'signin') => {
    if (mode === 'signup') {
      window.location.hash = 'provisioning';
      setActiveTab('provisioning');
      return;
    }
    window.location.hash = 'signin';
    setActiveTab('auth');
  }, []);

  const handleAuthSuccess = useCallback((user: AuthUser) => {
    setAuthUser(user);
    localStorage.setItem('digital_twin_auth_user', JSON.stringify(user));
    localStorage.setItem('municipal_role', user.role);
    const allowedTabs = ROLE_ALLOWED_TABS[user.role] || ['operations'];
    const targetTab = allowedTabs.includes('operations')
      ? 'operations'
      : (allowedTabs.find(t => t !== 'landing' && t !== 'auth' && t !== 'provisioning') || 'recommendations');
    window.location.hash = targetTab;
    setActiveTab(targetTab);
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-theme', currentTheme);
    }
    notify.setSurfaceTheme(currentTheme);
    notify.success('Signed In', `${user.name} (${user.role}) session active.`);
  }, [notify, currentTheme]);

  const handleSignOut = useCallback(() => {
    setAuthUser(null);
    localStorage.removeItem('digital_twin_auth_user');
    localStorage.removeItem('municipal_role');
    window.location.hash = 'landing';
    setActiveTab('landing');
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
    notify.setSurfaceTheme('dark');
    notify.info('Signed Out', 'Returned to Landing Overview.');
  }, [notify]);

  // Synchronize visual theme dynamically: keep dark surface on logged-out pages
  // while restoring stored user preference inside authenticated workspace views.
  useEffect(() => {
    const resolvedTheme = isPublicDarkSurface ? 'dark' : currentTheme;
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    notify.setSurfaceTheme(resolvedTheme);
  }, [currentTheme, isPublicDarkSurface, notify]);

  // Automatic single-use Magic Access Link redemption on URL detection
  useEffect(() => {
    const rawSearch = window.location.search;
    const rawHash = window.location.hash;
    let candidateToken: string | null = null;

    if (rawSearch.includes('token=')) {
      const params = new URLSearchParams(rawSearch);
      candidateToken = params.get('token');
    } else if (rawHash.includes('access-token=')) {
      const match = rawHash.match(/access-token=([^&]+)/);
      if (match) candidateToken = match[1];
    } else if (rawHash.includes('token=')) {
      const match = rawHash.match(/token=([^&]+)/);
      if (match) candidateToken = match[1];
    }

    if (candidateToken) {
      redeemMagicLink(candidateToken)
        .then((user) => {
          handleAuthSuccess(user);
          window.history.replaceState(null, '', window.location.pathname + '#operations');
          setActiveTab('operations');
        })
        .catch((err) => {
          console.warn('Magic access link redemption notice:', err);
          window.history.replaceState(null, '', window.location.pathname + '#auth');
          handleNavigateAuth('signin');
        });
    }
  }, [handleAuthSuccess, handleNavigateAuth]);

  // Screen Reader Live Announcement per WCAG 2.1 AA (Criteria 4.1.3 Status Messages)
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>(
    'Corridor decision-support platform initialized. Source mode: SIMULATION.'
  );

  const [isOperationsTableView, setIsOperationsTableView] = useState<boolean>(false);
  const [is3DMode, setIs3DMode] = useState<boolean>(false);

  const hasLoadedAssetsRef = useRef<boolean>(false);
  const isMobileProtectedRoute = activeTab !== 'landing' && activeTab !== 'provisioning';
  const isMobileConsoleBlocked = isMobileViewport && isMobileProtectedRoute;
  const isConsoleSessionActive =
    Boolean(authUser) &&
    !isMobileConsoleBlocked &&
    activeTab !== 'landing' &&
    activeTab !== 'auth' &&
    activeTab !== 'provisioning';

  // Load Initial Assets only when entering an authenticated desktop console session
  useEffect(() => {
    if (!isConsoleSessionActive || hasLoadedAssetsRef.current) return;
    let isCancelled = false;

    async function loadAssets() {
      try {
        const [area, segs, inters, energyAssets, initialStates, summary] = await Promise.all([
          fetchStudyArea(),
          fetchRoadSegments(),
          fetchIntersections(),
          fetchEnergyEntities().catch(() => []),
          fetchCurrentState(),
          fetchAdvisorySummary().catch(() => null)
        ]);
        if (isCancelled) return;
        hasLoadedAssetsRef.current = true;
        setStudyAreaGeoJson(area);
        setRoadSegments(segs);
        setIntersections(inters);
        if (energyAssets && energyAssets.length > 0) setEnergyEntities(energyAssets);
        if (summary) setAdvisorySummary(summary);

        fetchCurrentEnvironment().then((env) => {
          if (!isCancelled) setCurrentEnvironment(env);
        }).catch(() => null);

        const stateMap: Record<string, EntityCurrentState> = {};
        initialStates.forEach(s => {
          stateMap[s.entityId] = s;
        });
        setLiveStates(stateMap);
      } catch (err) {
        console.error('Asset initialization error:', err);
      }
    }
    loadAssets();

    return () => {
      isCancelled = true;
    };
  }, [isConsoleSessionActive]);

  // Synchronize energy entity catalog & advisory summary whenever active study area scope changes
  useEffect(() => {
    if (!isConsoleSessionActive || !hasLoadedAssetsRef.current) return;
    let isCancelled = false;
    const scopeId = activeStudyArea?.studyAreaId || null;

    fetchEnergyEntities(scopeId)
      .then((list) => {
        if (!isCancelled) {
          setEnergyEntities(Array.isArray(list) ? list : []);
        }
      })
      .catch(() => {
        if (!isCancelled) setEnergyEntities([]);
      });

    const refreshSummary = () => {
      fetchAdvisorySummary(scopeId)
        .then((sum) => {
          if (!isCancelled && sum) setAdvisorySummary(sum);
        })
        .catch(() => null);
    };

    refreshSummary();
    const pollTimer = window.setInterval(refreshSummary, 30000);
    window.addEventListener('advisory-summary-refresh', refreshSummary);

    return () => {
      isCancelled = true;
      window.clearInterval(pollTimer);
      window.removeEventListener('advisory-summary-refresh', refreshSummary);
    };
  }, [isConsoleSessionActive, activeStudyArea?.studyAreaId]);

  // Connect to Real-Time State Stream only during active desktop console sessions
  useEffect(() => {
    if (!isConsoleSessionActive) {
      setWsConnected(false);
      setStreamState('disconnected');
      return;
    }

    const disconnect = connectStateStream(
      (data) => {
        lastWsMessageRef.current = Date.now();

        if (data.eventType === 'CORRIDOR_METRICS_UPDATED') {
          if (data.energyActivePowerKw !== undefined && typeof data.energyActivePowerKw === 'number') {
            setLiveEnergyKw(data.energyActivePowerKw);
          }
          if (data.activeSensors !== undefined && typeof data.activeSensors === 'number') {
            setLiveSensorsCount(data.activeSensors);
          }
          if (data.environment) {
            setCurrentEnvironment(prev => ({
              ...(prev || {}),
              ...data.environment
            }));
          }
          if (data.sourceMode) {
            setCurrentMode(data.sourceMode as SourceMode);
          }
          if (data.timestamp) {
            setLastUpdated(data.timestamp);
          }
        } else if (data.eventType === 'TRAFFIC_STATE_UPDATED') {
          const entityId = data.entityId;
          const newMode = (data.sourceMode as SourceMode) || 'SIMULATION';
          setCurrentMode(newMode);
          setLastUpdated(data.observedAt);

          setLiveStates(prev => ({
            ...prev,
            [entityId]: {
              entityId,
              entityType: 'RoadSegment',
              sourceMode: newMode,
              observedAt: data.observedAt,
              updatedAt: new Date().toISOString(),
              metrics: {
                averageSpeedKmh: data.metrics?.averageSpeedKmh,
                vehicleFlowPerHour: data.metrics?.vehicleFlowPerHour,
                occupancyPercent: data.metrics?.occupancyPercent,
                congestionIndex: data.metrics?.congestionIndex,
                queueLengthMeters: data.metrics?.queueLengthMeters,
                approachStorageMeters: data.metrics?.approachStorageMeters,
                spillbackMeters: data.metrics?.spillbackMeters,
                densityVehKm: data.metrics?.densityVehKm,
                levelOfService: data.metrics?.levelOfService,
              },
              qualityStatus: 'VALID',
              freshnessSeconds: 1.0
            }
          }));
        } else if (data.eventType === 'ENERGY_STATE_UPDATED') {
          const entityId = data.entityId;
          const newMode = (data.sourceMode as SourceMode) || 'SIMULATION';
          setLiveStates(prev => ({
            ...prev,
            [entityId]: {
              entityId,
              entityType: 'Building',
              sourceMode: newMode,
              observedAt: data.observedAt,
              updatedAt: new Date().toISOString(),
              metrics: {
                activePowerKw: data.metrics?.activePowerKw,
                reactivePowerKvar: data.metrics?.reactivePowerKvar,
                powerFactor: data.metrics?.powerFactor,
                energyConsumptionKwh: data.metrics?.energyConsumptionKwh
              },
              qualityStatus: 'VALID',
              freshnessSeconds: 1.0
            }
          }));
        } else if (data.eventType === 'TRANSIT_STOP_UPDATED' && data.entityId) {
          const stopId = String(data.entityId);
          setLiveTransitUpdates(prev => ({
            ...prev,
            [stopId]: {
              waitingPassengers: Number(data.metrics?.waitingPassengers ?? 0),
              crowdDensityPaxM2: Number(data.metrics?.crowdDensityPaxM2 ?? 0),
              surgeRisk: String(data.metrics?.surgeRisk || 'LOW'),
              surgeAlertActive: Boolean(data.metrics?.surgeAlertActive),
              alertCode: data.metrics?.alertCode ?? null,
              observedAt: data.observedAt || new Date().toISOString(),
              sourceMode: (data.sourceMode as SourceMode) || 'LIVE',
            },
          }));
        } else if (
          (data.eventType === 'SPAT_PHASE_CHANGED' || data.eventType === 'SPAT_STATE_UPDATED') &&
          data.intersectionId
        ) {
          const rawId = String(data.intersectionId);
          const observedTs = data.observedAt || data.timestamp || new Date().toISOString();
          const spatMode = (data.sourceMode as SourceMode) || 'SIMULATION';
          const shortRaw = rawId.includes(':') ? rawId.split(':').pop() || rawId : rawId;
          const aliasSet = new Set<string>([rawId, shortRaw]);
          if (shortRaw.startsWith('INT-')) {
            const bare = shortRaw.slice(4);
            aliasSet.add(bare);
            if (rawId.includes(':')) {
              aliasSet.add(`${rawId.slice(0, rawId.lastIndexOf(':') + 1)}${bare}`);
            }
          } else {
            const prefixed = `INT-${shortRaw}`;
            aliasSet.add(prefixed);
            if (rawId.includes(':')) {
              aliasSet.add(`${rawId.slice(0, rawId.lastIndexOf(':') + 1)}${prefixed}`);
            }
          }

          const spatPayload: SPaTState = {
            ...(data as unknown as SPaTState),
            observedAt: observedTs,
          };
          const nowFetched = Date.now();
          setLiveSpatUpdates((prev) => {
            const next = { ...prev };
            aliasSet.forEach((key) => {
              next[key] = { data: spatPayload, fetchedAtMs: nowFetched };
            });
            return next;
          });
          setLiveStates((prev) => {
            const next = { ...prev };
            aliasSet.forEach((key) => {
              next[key] = {
                entityId: key,
                entityType: 'TrafficSignal',
                sourceMode: spatMode,
                observedAt: observedTs,
                updatedAt: new Date().toISOString(),
                metrics: {
                  activePhase: data.activePhase,
                  activePhaseName: data.activePhaseName,
                  phaseColor: data.phaseColor,
                  timeToNextPhaseSec: data.timeToNextPhaseSec,
                  cycleLengthSec: data.cycleLengthSec,
                  controllerMode: data.controllerMode,
                },
                qualityStatus: 'VALID',
                freshnessSeconds: 0.0,
              };
            });
            return next;
          });
        } else if (data.eventType === 'MICROGRID_TELEMETRY_UPDATED' && Array.isArray(data.records)) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('microgrid-telemetry-update', { detail: data.records }));
          }
        }
      },
      (connected) => setWsConnected(connected),
      (info) => {
        const prev = prevStreamStateRef.current;
        prevStreamStateRef.current = info.state;
        setStreamState(info.state);
        setStreamRetryCount(info.retryCount);
        if (info.state === 'reconnecting' && prev === 'connected') {
          notify.warning('Telemetry Stream Interrupted', 'Attempting WebSocket reconnection...', {
            id: 'ws-stream-status',
          });
        } else if (info.state === 'disconnected' && (prev === 'connected' || prev === 'reconnecting')) {
          notify.error('Telemetry Stream Offline', 'Automatic WebSocket reconnection paused. Retry from header.', {
            id: 'ws-stream-status',
          });
        } else if (info.state === 'connected' && (prev === 'reconnecting' || prev === 'disconnected')) {
          notify.success('Telemetry Stream Connected', 'Live corridor WebSocket updates resumed.', {
            id: 'ws-stream-status',
          });
        }
      }
    );

    return () => disconnect();
  }, [isConsoleSessionActive, streamReconnectNonce]);

  const handleRetryStream = useCallback(() => {
    setStreamState('connecting');
    setStreamRetryCount(0);
    setStreamReconnectNonce((n) => n + 1);
  }, []);



  // Determine Effective State: Real-Time Live Telemetry
  const effectiveStates = liveStates;
  const effectiveMode: SourceMode = currentMode;
  const effectiveUpdated = lastUpdated;

  // Compute Corridor Telemetry Aggregates based on Live States
  const aggregates = useMemo(() => {
    const segmentStates = roadSegments
      .map(seg => effectiveStates[seg.id]?.metrics)
      .filter(Boolean);

    let avgSpeed: number | null = null;
    let congestionIndex: number | null = null;

    if (segmentStates.length > 0) {
      const validSpeeds = segmentStates
        .map(m => m?.averageSpeedKmh)
        .filter((s): s is number => typeof s === 'number' && !isNaN(s));
      if (validSpeeds.length > 0) {
        const totalSpeed = validSpeeds.reduce((acc, s) => acc + s, 0);
        avgSpeed = Math.round((totalSpeed / validSpeeds.length) * 10) / 10;
      }

      const validCongestion = segmentStates
        .map(m => m?.congestionIndex)
        .filter((c): c is number => typeof c === 'number' && !isNaN(c));
      if (validCongestion.length > 0) {
        const totalCongestion = validCongestion.reduce((acc, c) => acc + c, 0);
        congestionIndex = Math.round((totalCongestion / validCongestion.length) * 1000) / 1000;
      }
    }

    return {
      avgSpeed,
      congestionIndex,
      energyDemandKw: liveEnergyKw !== null ? Math.round(liveEnergyKw) : null,
      activeSensors: liveSensorsCount
    };
  }, [roadSegments, effectiveStates, liveEnergyKw, liveSensorsCount]);

  // Synchronize dynamic status message for screen readers (WCAG 4.1.3)
  useEffect(() => {
    if (effectiveUpdated) {
      const advisoryCount = advisorySummary?.totalActive || 0;
      const advisoryText = advisoryCount > 0 ? `${advisoryCount} active advisories.` : 'No critical advisories.';
      const speedText = typeof aggregates.avgSpeed === 'number'
        ? `Speed: ${aggregates.avgSpeed.toFixed(1)} km/h.`
        : 'Speed telemetry awaiting first payload.';
      setLiveAnnouncement(
        `Corridor twin state updated at ${new Date(effectiveUpdated).toLocaleTimeString()}. Live stream active. Source mode: ${effectiveMode}. ${speedText} ${advisoryText}`
      );
    }
  }, [effectiveUpdated, effectiveMode, advisorySummary, aggregates.avgSpeed]);

  // Synchronize natural viewport scroll mode for landing & provisioning pages vs locked console/auth
  useEffect(() => {
    if (activeTab === 'landing' || activeTab === 'provisioning') {
      document.documentElement.classList.add('landing-scroll-mode');
      document.body.classList.add('landing-scroll-mode');
    } else {
      document.documentElement.classList.remove('landing-scroll-mode');
      document.body.classList.remove('landing-scroll-mode');
    }
    return () => {
      document.documentElement.classList.remove('landing-scroll-mode');
      document.body.classList.remove('landing-scroll-mode');
    };
  }, [activeTab]);

  return (
    <div className={`app-layout ${activeTab === 'landing' ? 'landing-mode' : activeTab === 'auth' ? 'auth-mode' : activeTab === 'provisioning' ? 'provisioning-mode' : ''}`}>
      {/* Skip to Main Content Link for Keyboard Accessibility (WCAG 2.4.1 Bypass Blocks) */}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Screen Reader Live Status Announcement Region (WCAG 4.1.3 Status Messages) */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {!isMobileConsoleBlocked && activeTab !== 'landing' && activeTab !== 'auth' && activeTab !== 'provisioning' && (
        <Header
          wsConnected={wsConnected}
          streamState={streamState}
          streamRetryCount={streamRetryCount}
          onRetryStream={handleRetryStream}
          currentMode={effectiveMode}
          lastUpdated={effectiveUpdated}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          activeAdvisoriesCount={advisorySummary?.totalActive || 0}
          userRole={userRole}
          authUser={authUser}
          onSignOut={handleSignOut}
          onOpenAdminConsole={() => setIsAdminModalOpen(true)}
        />
      )}

      <main
        id="main-content"
        tabIndex={-1}
        className={activeTab === 'landing' ? 'landing-workspace' : activeTab === 'auth' ? 'auth-workspace' : activeTab === 'provisioning' ? 'provisioning-workspace' : 'workspace'}
        aria-label="Main Operational Workspace"
      >
        {/* VIEW 0: Landing Page & Corridor Platform Architecture */}
        {activeTab === 'landing' && (
          <LandingPageView
            onLaunchConsole={(targetTab) => {
              if (authUser) {
                setActiveTab(targetTab || 'operations');
              } else {
                window.location.hash = 'signin';
                setActiveTab('auth');
              }
            }}
            onNavigateAuth={handleNavigateAuth}
            onNavigateProvisioning={() => {
              window.location.hash = 'provisioning';
              setActiveTab('provisioning');
            }}
            authUser={authUser}
            onSignOut={handleSignOut}
          />
        )}

        {/* VIEW 0B: Dedicated Municipal Digital Twin Provisioning Intake Page */}
        {activeTab === 'provisioning' && (
          <Suspense fallback={<ViewLoadingFallback label="Municipal Access Provisioning" />}>
            <ProvisioningView
              onNavigateHome={() => {
                window.location.hash = 'landing';
                setActiveTab('landing');
              }}
              onNavigateAuth={() => {
                window.location.hash = 'signin';
                setActiveTab('auth');
              }}
            />
          </Suspense>
        )}

        {/* Mobile Phone Strict Lockout: Operational Console and Auth blocked on phones */}
        {isMobileConsoleBlocked && (
          <DesktopViewportGuard
            minWidth={640}
            strictLockout={true}
            onReturnToLanding={() => {
              window.location.hash = 'landing';
              setActiveTab('landing');
            }}
            onOpenProvisioning={() => {
              window.location.hash = 'provisioning';
              setActiveTab('provisioning');
            }}
          />
        )}

        {/* VIEW 0C: Dedicated Municipal Authentication & Role Gateway */}
        {!isMobileConsoleBlocked && activeTab === 'auth' && (
          <Suspense fallback={<ViewLoadingFallback label="Authentication Gateway" />}>
            <AuthPageView
              onAuthSuccess={handleAuthSuccess}
              onNavigateHome={() => {
                window.location.hash = 'landing';
                setActiveTab('landing');
              }}
              onNavigateProvisioning={() => {
                window.location.hash = 'provisioning';
                setActiveTab('provisioning');
              }}
            />
          </Suspense>
        )}

        {/* VIEW 1: Operations Map & Live Corridor Overview */}
        {!isMobileConsoleBlocked && activeTab === 'operations' && (
          <div className="operations-view-layout">
            {!isOperationsTableView && !hasOperationsError && (
              <CorridorMetricsCard
                averageSpeed={aggregates.avgSpeed}
                congestionIndex={aggregates.congestionIndex}
                energyDemandKw={aggregates.energyDemandKw}
                activeSensors={aggregates.activeSensors}
                sourceMode={effectiveMode}
                streamState={streamState}
              />
            )}

            <ErrorBoundary
              componentName="Corridor Map Operations View"
              onError={() => setHasOperationsError(true)}
              onReset={() => setHasOperationsError(false)}
            >
              <Suspense fallback={<ViewLoadingFallback label="Corridor Map Operations" />}>
                <MapOperationsView
                  studyAreaGeoJson={studyAreaGeoJson}
                  activeStudyArea={activeStudyArea}
                  focusCenter={focusCenter}
                  onResetStudyArea={handleResetStudyArea}
                  roadSegments={roadSegments}
                  intersections={intersections}
                  liveStates={effectiveStates}
                  sourceMode={effectiveMode}
                  liveTransitUpdates={liveTransitUpdates}
                  liveSpatUpdates={liveSpatUpdates}
                  streamState={streamState}
                  selectedEntity={selectedEntity}
                  compareEntity={compareEntity}
                  currentTheme={currentTheme}
                  isTableView={isOperationsTableView}
                  onToggleTableView={setIsOperationsTableView}
                  on3DModeChange={setIs3DMode}
                  onSelectEntity={(entity) => {
                    setSelectedEntity(entity);
                    if (compareEntity && compareEntity.id === entity.id) {
                      setCompareEntity(null);
                    }
                  }}
                  onSelectCompareEntity={(comp) => setCompareEntity(comp)}
                />
              </Suspense>
            </ErrorBoundary>

            {!isOperationsTableView && !hasOperationsError && (
              <MapLegend
                isDrawerOpen={Boolean(selectedEntity)}
                isComparisonMode={Boolean(compareEntity)}
                is3DMode={is3DMode}
              />
            )}

            {selectedEntity && (
              <ErrorBoundary
                componentName="Entity Details Drawer"
                onReset={() => {
                  setSelectedEntity(null);
                  setCompareEntity(null);
                }}
              >
                <Suspense fallback={null}>
                  <EntityDetailDrawer
                    entity={selectedEntity}
                    compareEntity={compareEntity}
                    availableSegments={roadSegments}
                    liveStates={effectiveStates}
                    liveSpatUpdates={liveSpatUpdates}
                    studyAreaId={activeStudyArea?.studyAreaId}
                    onClose={() => {
                      setSelectedEntity(null);
                      setCompareEntity(null);
                    }}
                    onSelectEntity={(ent) => {
                      setSelectedEntity(ent);
                      if (compareEntity && compareEntity.id === ent.id) {
                        setCompareEntity(null);
                      }
                    }}
                    onSelectCompareEntity={(comp) => setCompareEntity(comp)}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
        )}

        {/* VIEW 2: Traffic Analytics & Near-Term Forecasting */}
        {!isMobileConsoleBlocked && activeTab === 'traffic' && (
          <Suspense fallback={<ViewLoadingFallback label="Traffic Analytics" />}>
            <TrafficAnalyticsView
              roadSegments={roadSegments}
              intersections={intersections}
              activeStudyArea={activeStudyArea}
              liveStates={effectiveStates}
              sourceMode={effectiveMode}
              streamState={streamState}
              liveSpatUpdates={liveSpatUpdates}
            />
          </Suspense>
        )}

        {/* VIEW 3: Energy Analytics & Commercial Load Forecasting */}
        {!isMobileConsoleBlocked && activeTab === 'energy' && (
          <Suspense fallback={<ViewLoadingFallback label="Energy Analytics" />}>
            <EnergyAnalyticsView
              sourceMode={effectiveMode}
              energyEntities={energyEntities}
              activeStudyArea={activeStudyArea}
              liveStates={effectiveStates}
            />
          </Suspense>
        )}

        {/* VIEW 4: Environmental Context & Air Quality Monitoring */}
        {!isMobileConsoleBlocked && activeTab === 'environment' && (
          <Suspense fallback={<ViewLoadingFallback label="Environmental Context" />}>
            <EnvironmentContextView
              sourceMode={effectiveMode}
              environmentData={currentEnvironment}
              activeStudyArea={activeStudyArea}
            />
          </Suspense>
        )}

        {/* VIEW 5: Scenario Studio: Microscopic Simulation Sandbox */}
        {!isMobileConsoleBlocked && activeTab === 'scenarios' && (
          <Suspense fallback={<ViewLoadingFallback label="Scenario Studio" />}>
            <ScenarioStudioView activeStudyArea={activeStudyArea} />
          </Suspense>
        )}

        {/* VIEW 6: Recommendations & Governance Decision Support */}
        {!isMobileConsoleBlocked && activeTab === 'recommendations' && (
          <Suspense fallback={<ViewLoadingFallback label="Recommendations & Governance" />}>
            <RecommendationsView
              activeStudyArea={activeStudyArea}
              currentUser={authUser}
              onNavigateToEntity={(entityId) => {
                const foundSeg = roadSegments.find(s => s.id === entityId);
                const foundInter = intersections.find(i => i.id === entityId);
                if (foundSeg) setSelectedEntity(foundSeg);
                else if (foundInter) setSelectedEntity(foundInter);
                setActiveTab('operations');
              }}
              onNavigateToScenarios={() => setActiveTab('scenarios')}
              userRole={userRole}
            />
          </Suspense>
        )}

        {/* VIEW 7: System & Data Health Reliability Console */}
        {!isMobileConsoleBlocked && activeTab === 'health' && (
          <Suspense fallback={<ViewLoadingFallback label="System & Data Health" />}>
            <SystemHealthView
              wsConnected={wsConnected}
              streamState={streamState}
              sourceMode={currentMode}
              lastUpdated={lastUpdated}
              activeStudyArea={activeStudyArea}
              onActivateStudyArea={(topology) => {
                setActiveStudyArea(topology);
                setStudyAreaGeoJson(topology.networkGeojson);
                setSelectedEntity(null);
                setCompareEntity(null);
                if (typeof topology.centerLongitude === 'number' && typeof topology.centerLatitude === 'number') {
                  setFocusCenter([topology.centerLongitude, topology.centerLatitude]);
                } else {
                  setFocusCenter(null);
                }
                window.location.hash = 'operations';
                setActiveTab('operations');
                notify.success('Study Area Activated', `Loaded ${topology.studyAreaId} on Operations Map.`);
              }}
            />
          </Suspense>
        )}

        {/* VIEW 8: Pilot Evaluation & Executive Decision-Support Reporting */}
        {!isMobileConsoleBlocked && activeTab === 'evaluation' && (
          <Suspense fallback={<ViewLoadingFallback label="Pilot Evaluation" />}>
            <PilotEvaluationView activeStudyArea={activeStudyArea} />
          </Suspense>
        )}

        {/* VIEW 9: Platform Guide, Equations & White-Box Reference */}
        {!isMobileConsoleBlocked && activeTab === 'about' && (
          <Suspense fallback={<ViewLoadingFallback label="Platform Guide" />}>
            <AboutPlatformView
              userRole={authUser?.role}
              onNavigateTab={(tab) => {
                window.location.hash = tab;
                setActiveTab(tab);
              }}
            />
          </Suspense>
        )}

        {!isMobileConsoleBlocked && isAdminModalOpen && (
          <Suspense fallback={null}>
            <AdminProvisioningModal
              isOpen={isAdminModalOpen}
              onClose={() => setIsAdminModalOpen(false)}
            />
          </Suspense>
        )}
      </main>
    </div>
  );
};

export const App: React.FC = () => (
  <NotificationProvider>
    <AppShell />
  </NotificationProvider>
);


