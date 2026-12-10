import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Zap,
  Clock,
  Building,
  ShieldAlert,
  Gauge,
  Activity,
  Sun,
  BatteryCharging,
  Car,
  GitFork,
  RefreshCw,
  Layers,
  Thermometer,
  ChevronDown
} from 'lucide-react';
import {
  SourceMode,
  BuildingAsset,
  EntityCurrentState,
  EnergyTopologyTreeResponse,
  EnergyNodeAsset,
  EnergyAssetTelemetry,
  MicrogridSummary,
  EnergyAdvisoryDossier,
  StudyAreaTopology
} from '../../types/twin';
import { ForecastPanel } from '../ForecastPanel';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { SkeletonBlock } from '../common/Skeleton';
import { useNotify } from '../common/NotificationContext';
import { ElectricalTopologyTree } from '../energy/ElectricalTopologyTree';
import { ThreePhaseTelemetryCard } from '../energy/ThreePhaseTelemetryCard';
import { FeederThermalLoadingCard } from '../energy/FeederThermalLoadingCard';
import { DemandResponseDossierModal } from '../energy/DemandResponseDossierModal';
import { MicrogridSLDCanvas } from '../energy/MicrogridSLDCanvas';
import { ThermalComfortHeatmap } from '../energy/ThermalComfortHeatmap';
import { QuantileLoadForecastPanel } from '../energy/QuantileLoadForecastPanel';
import { SolarPVForecastPanel } from '../energy/SolarPVForecastPanel';
import {
  fetchEnergyTopology,
  fetchLiveEnergyTelemetry,
  fetchMicrogridSummary,
  advanceEnergyTelemetry,
  fetchEnergyAdvisories,
  fetchFeederThermalMargins,
  FeederThermalMargin
} from '../../services/api';

interface EnergyAnalyticsViewProps {
  sourceMode: SourceMode;
  energyEntities?: BuildingAsset[];
  activeStudyArea?: StudyAreaTopology | null;
  liveStates?: Record<string, EntityCurrentState>;
}

export const EnergyAnalyticsView: React.FC<EnergyAnalyticsViewProps> = ({
  sourceMode,
  energyEntities,
  activeStudyArea = null,
  liveStates
}) => {
  const notify = useNotify();
  const activeStudyAreaId = activeStudyArea?.studyAreaId ?? null;
  const activeTimezone = activeStudyArea?.timezone ?? null;
  // Navigation Sub-tab
  const [activeSubTab, setActiveSubTab] = useState<'TOPOLOGY' | 'THERMAL_ZONES' | 'FORECASTING'>('TOPOLOGY');

  // Topology & Multi-Asset Telemetry State
  const [topologyViewMode, setTopologyViewMode] = useState<'SCHEMATIC' | 'TREE'>('SCHEMATIC');
  const [topology, setTopology] = useState<EnergyTopologyTreeResponse | null>(null);
  const [liveTelemetryMap, setLiveTelemetryMap] = useState<Record<string, EnergyAssetTelemetry>>({});
  const [microgridSummary, setMicrogridSummary] = useState<MicrogridSummary | null>(null);
  const [feederThermalMargins, setFeederThermalMargins] = useState<FeederThermalMargin[]>([]);
  const [selectedNode, setSelectedNode] = useState<EnergyNodeAsset | null>(null);
  const [isTopologyLoading, setIsTopologyLoading] = useState<boolean>(true);
  const [isAdvancing, setIsAdvancing] = useState<boolean>(false);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(false);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Demand Response Advisory State
  const [selectedAdvisory, setSelectedAdvisory] = useState<EnergyAdvisoryDossier | null>(null);
  const [showDossierModal, setShowDossierModal] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showSimClockMenu, setShowSimClockMenu] = useState<boolean>(false);

  const handleOpenDemandResponse = useCallback(async () => {
    try {
      setActionError(null);
      const list = await fetchEnergyAdvisories(undefined, activeStudyAreaId);
      if (list && list.length > 0) {
        setSelectedAdvisory(list[0]);
        setShowDossierModal(true);
      } else {
        const msg = 'No active demand-response advisory dossiers found for this study area.';
        setActionError(msg);
        notify.warning('No Active DR Advisories', msg);
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load energy demand-response advisory dossiers.';
      setActionError(msg);
      notify.error('Demand-Response Load Failed', msg);
    }
  }, [activeStudyAreaId, notify]);

  // Facility Forecasting State (sourced strictly from registered catalog entities)
  const facilities = useMemo(() => {
    return (energyEntities && energyEntities.length > 0) ? energyEntities : [];
  }, [energyEntities]);

  const [selectedFacilityId, setSelectedFacilityId] = useState<string>(
    () => facilities[0]?.id || ''
  );

  useEffect(() => {
    if (facilities.length === 0) {
      if (selectedFacilityId !== '') setSelectedFacilityId('');
      return;
    }
    if (!facilities.some((f) => f.id === selectedFacilityId)) {
      setSelectedFacilityId(facilities[0].id);
    }
  }, [facilities, selectedFacilityId]);

  // Reset scoped energy selection state whenever activeStudyArea switches
  useEffect(() => {
    setSelectedNode(null);
    setTopology(null);
    setLiveTelemetryMap({});
    setMicrogridSummary(null);
    setFeederThermalMargins([]);
    setSelectedAdvisory(null);
    setShowDossierModal(false);
    setActionError(null);
    setIsTopologyLoading(true);
  }, [activeStudyAreaId]);

  // Load Topology and Telemetry (scoped by activeStudyAreaId when active)
  const loadNetworkData = useCallback(async () => {
    try {
      const [topoData, telemData, summaryData, marginsData] = await Promise.all([
        fetchEnergyTopology(activeStudyAreaId).catch(() => null),
        fetchLiveEnergyTelemetry(activeStudyAreaId).catch(() => [] as EnergyAssetTelemetry[]),
        fetchMicrogridSummary(activeStudyAreaId).catch(() => null),
        fetchFeederThermalMargins(undefined, activeStudyAreaId).catch(() => [] as FeederThermalMargin[])
      ]);

      if (topoData) {
        setTopology(topoData);
        if (!topoData.substation) {
          setSelectedNode(null);
        } else {
          setSelectedNode((prev) => {
            if (prev) return prev;
            const solarNode = topoData.substation?.children?.[0]?.children?.find(c => c.nodeType === 'SOLAR_PV');
            return solarNode || topoData.substation?.children?.[0] || topoData.substation;
          });
        }
      }
      if (telemData && Array.isArray(telemData)) {
        const mapping: Record<string, EnergyAssetTelemetry> = {};
        for (const item of telemData) {
          mapping[item.assetId] = item;
        }
        setLiveTelemetryMap(mapping);
      }
      setMicrogridSummary(summaryData || null);
      if (marginsData && Array.isArray(marginsData)) {
        setFeederThermalMargins(marginsData);
      }
    } catch {
      // Keep resilient fallback
    } finally {
      setIsTopologyLoading(false);
    }
  }, [activeStudyAreaId]);

  // Initial load & study area change reload
  useEffect(() => {
    loadNetworkData();
  }, [loadNetworkData]);

  // Periodic Telemetry Refresh (every 15 seconds while tab is visible)
  useEffect(() => {
    const pollEnergyTelemetry = () => {
      fetchLiveEnergyTelemetry(activeStudyAreaId).then((list) => {
        if (Array.isArray(list)) {
          const mapping: Record<string, EnergyAssetTelemetry> = {};
          for (const item of list) {
            mapping[item.assetId] = item;
          }
          setLiveTelemetryMap(mapping);
        }
      }).catch(() => {});
      fetchMicrogridSummary(activeStudyAreaId).then(setMicrogridSummary).catch(() => {});
      fetchFeederThermalMargins(undefined, activeStudyAreaId).then((margins) => {
        if (Array.isArray(margins)) setFeederThermalMargins(margins);
      }).catch(() => {});
      setRefreshTick((t) => t + 1);
    };

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pollEnergyTelemetry();
    }, 15000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        pollEnergyTelemetry();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('microgrid-telemetry-update', pollEnergyTelemetry);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('microgrid-telemetry-update', pollEnergyTelemetry);
      }
    };
  }, [activeStudyAreaId]);

  // Auto-advance loop when enabled (every 10 seconds while tab is visible steps simulation forward 60 seconds)
  useEffect(() => {
    if (!autoAdvance) return;
    const interval = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        setActionError(null);
        await advanceEnergyTelemetry(60, activeStudyAreaId);
        await loadNetworkData();
        setRefreshTick((t) => t + 1);
      } catch (err: any) {
        setAutoAdvance(false);
        const msg = err?.message || 'Auto-advance stopped due to telemetry tick error.';
        setActionError(msg);
        notify.error('Microgrid Auto-Advance Stopped', msg, { id: 'energy-auto-advance' });
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [autoAdvance, loadNetworkData, activeStudyAreaId, notify]);

  // Manual Step Advance Handler
  const handleAdvanceStep = async () => {
    setIsAdvancing(true);
    setActionError(null);
    notify.loading('Stepping Microgrid Physics (+60s)', 'Recalculating 3-phase AC power flow and feeder thermal margins...', {
      id: 'energy-step',
    });
    try {
      await advanceEnergyTelemetry(60, activeStudyAreaId);
      await loadNetworkData();
      setRefreshTick((t) => t + 1);
      notify.success('Microgrid Telemetry Advanced (+60s)', 'Updated feeder currents, bus voltages, and power balance.', {
        id: 'energy-step',
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to advance microgrid telemetry simulation.';
      setActionError(msg);
      notify.error('Microgrid Step Failed', msg, { id: 'energy-step' });
    } finally {
      setIsAdvancing(false);
    }
  };

  // Active facility object for Forecasting Tab
  const activeFacility = useMemo(() => {
    if (facilities.length === 0) return null;
    return facilities.find(f => f.id === selectedFacilityId) || facilities[0] || null;
  }, [facilities, selectedFacilityId]);

  // Read dynamic active telemetry for selected facility from observed stream or topology map
  const activeTelemetry = useMemo(() => {
    if (!activeFacility) return null;
    if (liveStates) {
      if (liveStates[activeFacility.id]?.metrics?.activePowerKw !== undefined) {
        return liveStates[activeFacility.id].metrics;
      }
      const shortId = activeFacility.id.split(':').pop();
      for (const [k, v] of Object.entries(liveStates)) {
        if (shortId && k.includes(shortId) && v.metrics?.activePowerKw !== undefined) {
          return v.metrics;
        }
      }
    }
    const shortId = activeFacility.id.split(':').pop();
    if (shortId) {
      for (const [assetId, telem] of Object.entries(liveTelemetryMap)) {
        if (assetId.includes(shortId) || (telem.name && activeFacility.name && telem.name === activeFacility.name)) {
          return {
            activePowerKw: telem.activePowerKw,
            powerFactor: telem.powerFactor
          };
        }
      }
    }
    return null;
  }, [liveStates, liveTelemetryMap, activeFacility]);

  // Derived values for Forecasting Tab (never invent contract demand or clock-based demand)
  const contractLimitKw = activeFacility?.electricalConnection?.contractDemandKW ?? null;
  const safeContractLimitKw = contractLimitKw && contractLimitKw > 0 ? contractLimitKw : null;
  const sanctionedKva = activeFacility?.electricalConnection?.sanctionedLoadKVA ?? null;
  const substationName = activeFacility?.electricalConnection?.substation || '--';
  const facilityPowerFactor = activeTelemetry?.powerFactor ?? activeFacility?.baselineMetrics?.powerFactor ?? null;

  const currentKw = typeof activeTelemetry?.activePowerKw === 'number'
    ? activeTelemetry.activePowerKw
    : undefined;

  const headroomKw = (currentKw !== undefined && contractLimitKw !== null)
    ? Math.max(0, contractLimitKw - currentKw)
    : undefined;
  const loadFactor = (currentKw !== undefined && safeContractLimitKw !== null)
    ? Math.min(100, Math.max(0, (currentKw / safeContractLimitKw) * 100))
    : undefined;
  const carbonRateKgPerKwh = 0.82;
  const currentCarbonHourlyKg = currentKw !== undefined ? currentKw * carbonRateKgPerKwh : undefined;

  const normalThresholdKw = contractLimitKw !== null ? Math.round(contractLimitKw * 0.70) : null;
  const elevatedThresholdKw = contractLimitKw !== null ? Math.round(contractLimitKw * 0.85) : null;

  const nightDemandKw = activeFacility?.baselineMetrics?.nightBaseDemandKW ?? null;
  const daytimeDemandKw = activeFacility?.baselineMetrics?.averageDaytimeDemandKW ?? null;
  const peakDemandKw = activeFacility?.baselineMetrics?.peakEveningDemandKW ?? null;

  const nightPct = (nightDemandKw !== null && safeContractLimitKw !== null)
    ? Math.min(100, Math.round((nightDemandKw / safeContractLimitKw) * 100))
    : 0;
  const daytimePct = (daytimeDemandKw !== null && safeContractLimitKw !== null)
    ? Math.min(100, Math.round((daytimeDemandKw / safeContractLimitKw) * 100))
    : 0;
  const peakPct = (peakDemandKw !== null && safeContractLimitKw !== null)
    ? Math.min(100, Math.round((peakDemandKw / safeContractLimitKw) * 100))
    : 0;

  // Locate EV and Solar topology nodes to enrich authoritative metadata without guessing
  const { topologySolarRatedKw, topologyEvActivePlugs, topologyEvTotalPlugs } = useMemo(() => {
    const acc: {
      topologySolarRatedKw: number | null;
      topologyEvActivePlugs: number | null;
      topologyEvTotalPlugs: number | null;
    } = {
      topologySolarRatedKw: null,
      topologyEvActivePlugs: null,
      topologyEvTotalPlugs: null
    };

    const visit = (node: EnergyNodeAsset | null | undefined) => {
      if (!node) return;
      const live = liveTelemetryMap[node.nodeId] || node.telemetry || null;
      if (node.nodeType === 'SOLAR_PV' && typeof node.ratedCapacityKva === 'number' && node.ratedCapacityKva > 0) {
        acc.topologySolarRatedKw = (acc.topologySolarRatedKw ?? 0) + node.ratedCapacityKva;
      }
      if (node.nodeType === 'EV_HUB') {
        const activeFromTelem = live?.deviceMetrics?.activePlugs;
        const totalFromProps = live?.deviceMetrics?.totalPlugs ?? node.properties?.totalPlugs;
        if (typeof activeFromTelem === 'number') {
          acc.topologyEvActivePlugs = (acc.topologyEvActivePlugs ?? 0) + activeFromTelem;
        }
        if (typeof totalFromProps === 'number') {
          acc.topologyEvTotalPlugs = (acc.topologyEvTotalPlugs ?? 0) + totalFromProps;
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) visit(child);
      }
    };

    visit(topology?.substation);
    return acc;
  }, [topology, liveTelemetryMap]);

  // Microgrid summary metrics strictly from authoritative telemetry payload
  const summaryGenKw = microgridSummary?.solarGenerationKw;
  const summaryLoadKw = (microgridSummary?.buildingLoadKw !== undefined && microgridSummary?.evChargingLoadKw !== undefined)
    ? microgridSummary.buildingLoadKw + microgridSummary.evChargingLoadKw
    : undefined;
  const summaryGridImportKw = microgridSummary?.gridImportKw;
  const summaryBessKw = microgridSummary?.bessPowerKw;
  const summaryBessSoc = microgridSummary?.bessStateOfChargePct;
  const summaryEvLoadKw = microgridSummary?.evChargingLoadKw;
  const summaryEvPlugs = microgridSummary?.evActivePlugs ?? topologyEvActivePlugs;
  const summaryEvTotalPlugs = microgridSummary?.evTotalPlugs ?? topologyEvTotalPlugs;
  const summaryPf = microgridSummary?.netPowerFactor;
  const summaryFreq = microgridSummary?.frequencyHz ?? undefined;
  const summaryCarbonOffset = microgridSummary?.carbonOffsetKgPerHour;

  return (
    <div className="view-container energy-analytics-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Energy &amp; Grid</h1>
          <p className="view-subtitle">
            Power flow, building comfort, and demand forecast for the active corridor.
          </p>
        </div>
        <div className="view-header-badges">
          <CaveatNoticePill
            icon="info"
            label="Details"
            title="Model, Protocol & Advisory Details"
            message={`Telemetry: ${sourceMode} / IEC 60870-5-104 | Physics: 3-Phase AC Power Flow | Forecast: 60-Min XGBoost. Corridor electrical network models combine SCADA distribution hierarchy, calibrated commercial building profiles, and physical 3-phase AC power flow calculations. The platform operates strictly in decision-support advisory mode and does not actuate physical circuit breakers or BMS switchgear.`}
          />
        </div>
      </div>

      {/* Corridor Microgrid Telemetry Balance Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span className="font-mono" style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
            Corridor Microgrid Telemetry Balance
          </span>
          {!microgridSummary && (
            <span className="analytics-meta-pill" style={{ height: '22px', fontSize: '10.5px' }}>
              AWAITING TELEMETRY
            </span>
          )}
        </div>
        {microgridSummary && (
          <span className="font-mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
            Observed: {new Date(microgridSummary.observedAt).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* Hero Bento KPI Grid */}
      {(() => {
        const isKpiLoading = isTopologyLoading && !microgridSummary && Object.keys(liveTelemetryMap).length === 0;
        const solarFillPct = topologySolarRatedKw && typeof summaryGenKw === 'number'
          ? Math.min(100, Math.max(0, (summaryGenKw / topologySolarRatedKw) * 100))
          : 0;
        const bessFillPct = typeof summaryBessSoc === 'number' ? Math.min(100, Math.max(0, summaryBessSoc)) : 0;
        const evFillPct = typeof summaryEvPlugs === 'number' && typeof summaryEvTotalPlugs === 'number' && summaryEvTotalPlugs > 0
          ? Math.min(100, Math.max(0, (summaryEvPlugs / summaryEvTotalPlugs) * 100))
          : 0;
        const gridFillPct = typeof summaryGridImportKw === 'number' && typeof summaryLoadKw === 'number' && summaryLoadKw > 0
          ? Math.min(100, Math.max(0, (summaryGridImportKw / summaryLoadKw) * 100))
          : 0;
        const gridSupply = typeof summaryGridImportKw === 'number' && summaryGridImportKw > 0 ? summaryGridImportKw : 0;
        const solarSupply = typeof summaryGenKw === 'number' && summaryGenKw > 0 ? summaryGenKw : 0;
        const totalSupply = gridSupply + solarSupply;
        const supplyGridPct = totalSupply > 0 ? Math.round((gridSupply / totalSupply) * 100) : 0;
        const supplySolarPct = totalSupply > 0 ? Math.max(0, 100 - supplyGridPct) : 0;

        return (
          <div className="energy-bento-grid">
            {/* Left Anchor Hero Card */}
            <div className="energy-bento-hero">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span className="metric-box-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Activity size={13} color="var(--color-info)" />
                    <span>Total Corridor Load</span>
                  </span>
                  <span className="analytics-meta-pill" style={{ height: '22px', fontSize: '10.5px' }}>
                    {typeof summaryFreq === 'number' ? 'Grid Nominal' : 'Awaiting'}
                  </span>
                </div>
                {isKpiLoading ? (
                  <div style={{ marginTop: '10px' }}><SkeletonBlock width="140px" height="30px" radius="4px" /></div>
                ) : typeof summaryLoadKw === 'number' ? (
                  <div className="font-mono" style={{ fontSize: '28px', fontWeight: 700, color: 'var(--color-text)', marginTop: '8px' }}>
                    {summaryLoadKw.toLocaleString(undefined, { maximumFractionDigits: 0 })} <small style={{ fontSize: '13px', color: 'var(--text-muted)' }}>kW</small>
                  </div>
                ) : (
                  <div className="font-mono text-muted" style={{ fontSize: '15px', color: 'var(--text-muted)', marginTop: '10px' }}>
                    Awaiting telemetry
                  </div>
                )}
              </div>

              {/* Compact Supply Mix Bar to eliminate dead vertical space */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  <span>Supply Mix</span>
                  {isKpiLoading ? (
                    <SkeletonBlock width="110px" height="12px" radius="4px" />
                  ) : (
                    <span className="font-mono">
                      {totalSupply > 0 ? `Grid ${supplyGridPct}% / Solar ${supplySolarPct}%` : 'Awaiting mix'}
                    </span>
                  )}
                </div>
                {isKpiLoading ? (
                  <SkeletonBlock width="100%" height="6px" radius="999px" />
                ) : (
                  <div className="energy-bento-bar" style={{ marginTop: 0, height: '6px', display: 'flex' }}>
                    {totalSupply > 0 && (
                      <>
                        <div style={{ width: `${supplyGridPct}%`, background: 'var(--color-warning)' }} />
                        <div style={{ width: `${supplySolarPct}%`, background: 'var(--color-success)' }} />
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="energy-bento-hero-footer">
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Power Factor</div>
                  {isKpiLoading ? (
                    <div style={{ marginTop: '3px' }}><SkeletonBlock width="58px" height="14px" radius="4px" /></div>
                  ) : (
                    <div className="font-mono" style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-success)' }}>
                      {typeof summaryPf === 'number' ? `${summaryPf.toFixed(3)} Lag` : '--'}
                    </div>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Frequency</div>
                  {isKpiLoading ? (
                    <div style={{ marginTop: '3px' }}><SkeletonBlock width="54px" height="14px" radius="4px" /></div>
                  ) : (
                    <div className="font-mono" style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-info)' }}>
                      {typeof summaryFreq === 'number' ? `${summaryFreq.toFixed(2)} Hz` : '--'}
                    </div>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>CO2 Saved</div>
                  {isKpiLoading ? (
                    <div style={{ marginTop: '3px' }}><SkeletonBlock width="56px" height="14px" radius="4px" /></div>
                  ) : (
                    <div className="font-mono" style={{ fontSize: '12px', fontWeight: 600, color: 'var(--badge-advisory-ink)' }}>
                      {typeof summaryCarbonOffset === 'number' ? `${summaryCarbonOffset.toFixed(1)} kg/h` : '--'}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Right 2x2 Grid with balanced left/right content */}
            <div className="energy-bento-right">
              <div className="metric-box">
                <span className="metric-box-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>Net Grid Import</span>
                  <GitFork size={13} color="var(--color-warning)" />
                </span>
                {isKpiLoading ? (
                  <>
                    <div className="energy-bento-val-row">
                      <SkeletonBlock width="92px" height="22px" radius="4px" />
                      <SkeletonBlock width="64px" height="20px" radius="4px" />
                    </div>
                    <SkeletonBlock width="100%" height="5px" radius="999px" />
                    <SkeletonBlock width="136px" height="12px" radius="4px" />
                  </>
                ) : (
                  <>
                    <div className="energy-bento-val-row">
                      {typeof summaryGridImportKw === 'number' ? (
                        <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
                          {summaryGridImportKw.toLocaleString(undefined, { maximumFractionDigits: 0 })} <small>kW</small>
                        </span>
                      ) : (
                        <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                          Awaiting telemetry
                        </span>
                      )}
                      <span className="energy-bento-tag">
                        {typeof summaryGridImportKw === 'number' && typeof summaryLoadKw === 'number' && summaryLoadKw > 0
                          ? `${Math.round(gridFillPct)}% of Load`
                          : '22kV Primary'}
                      </span>
                    </div>
                    <div className="energy-bento-bar">
                      <div className="energy-bento-bar-fill" style={{ width: `${gridFillPct}%`, background: 'var(--color-warning)' }} />
                    </div>
                    <span className="metric-box-sub">Substation Draw (22kV Primary)</span>
                  </>
                )}
              </div>

              <div className="metric-box">
                <span className="metric-box-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>Rooftop Solar PV</span>
                  <Sun size={13} color="var(--color-success)" />
                </span>
                {isKpiLoading ? (
                  <>
                    <div className="energy-bento-val-row">
                      <SkeletonBlock width="92px" height="22px" radius="4px" />
                      <SkeletonBlock width="58px" height="20px" radius="4px" />
                    </div>
                    <SkeletonBlock width="100%" height="5px" radius="999px" />
                    <SkeletonBlock width="140px" height="12px" radius="4px" />
                  </>
                ) : (
                  <>
                    <div className="energy-bento-val-row">
                      {typeof summaryGenKw === 'number' ? (
                        <span className="metric-box-val font-mono" style={{ color: 'var(--color-success)' }}>
                          +{summaryGenKw.toLocaleString(undefined, { maximumFractionDigits: 0 })} <small>kW</small>
                        </span>
                      ) : (
                        <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                          Awaiting telemetry
                        </span>
                      )}
                      <span className="energy-bento-tag">
                        {topologySolarRatedKw && typeof summaryGenKw === 'number'
                          ? `${Math.round(solarFillPct)}% Cap.`
                          : topologySolarRatedKw
                            ? `${topologySolarRatedKw.toLocaleString()} kVA`
                            : 'PV Array'}
                      </span>
                    </div>
                    <div className="energy-bento-bar">
                      <div className="energy-bento-bar-fill" style={{ width: `${solarFillPct}%`, background: 'var(--color-success)' }} />
                    </div>
                    <span className="metric-box-sub">
                      {topologySolarRatedKw
                        ? `${topologySolarRatedKw.toLocaleString()} kVA Nameplate Capacity`
                        : 'Observed rooftop PV generation'}
                    </span>
                  </>
                )}
              </div>

              <div className="metric-box">
                <span className="metric-box-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>BESS Storage</span>
                  <BatteryCharging size={13} color="var(--color-accent-violet)" />
                </span>
                {isKpiLoading ? (
                  <>
                    <div className="energy-bento-val-row">
                      <SkeletonBlock width="84px" height="22px" radius="4px" />
                      <SkeletonBlock width="62px" height="20px" radius="4px" />
                    </div>
                    <SkeletonBlock width="100%" height="5px" radius="999px" />
                    <SkeletonBlock width="128px" height="12px" radius="4px" />
                  </>
                ) : (
                  <>
                    <div className="energy-bento-val-row">
                      {typeof summaryBessKw === 'number' && typeof summaryBessSoc === 'number' ? (
                        <span className="metric-box-val font-mono" style={{ color: summaryBessKw >= 0 ? 'var(--color-success)' : 'var(--color-primary)' }}>
                          {summaryBessKw > 0 ? `+${summaryBessKw.toFixed(0)}` : summaryBessKw.toFixed(0)} <small>kW</small>
                        </span>
                      ) : (
                        <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                          Awaiting telemetry
                        </span>
                      )}
                      <span className="energy-bento-tag">
                        {typeof summaryBessSoc === 'number' ? `${summaryBessSoc.toFixed(1)}% SOC` : 'SOC --'}
                      </span>
                    </div>
                    <div className="energy-bento-bar">
                      <div className="energy-bento-bar-fill" style={{ width: `${bessFillPct}%`, background: 'var(--color-primary)' }} />
                    </div>
                    <span className="metric-box-sub">
                      {typeof summaryBessKw === 'number'
                        ? (summaryBessKw >= 0 ? 'Discharging to corridor' : 'Solar charging reserve')
                        : 'State of Charge & Power Flow'}
                    </span>
                  </>
                )}
              </div>

              <div className="metric-box">
                <span className="metric-box-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>EV Charging Plaza</span>
                  <Car size={13} color="var(--color-accent-violet)" />
                </span>
                {isKpiLoading ? (
                  <>
                    <div className="energy-bento-val-row">
                      <SkeletonBlock width="88px" height="22px" radius="4px" />
                      <SkeletonBlock width="60px" height="20px" radius="4px" />
                    </div>
                    <SkeletonBlock width="100%" height="5px" radius="999px" />
                    <SkeletonBlock width="132px" height="12px" radius="4px" />
                  </>
                ) : (
                  <>
                    <div className="energy-bento-val-row">
                      {typeof summaryEvLoadKw === 'number' ? (
                        <span className="metric-box-val font-mono" style={{ color: 'var(--color-accent-violet)' }}>
                          {summaryEvLoadKw.toFixed(0)} <small>kW</small>
                        </span>
                      ) : (
                        <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                          Awaiting telemetry
                        </span>
                      )}
                      <span className="energy-bento-tag">
                        {typeof summaryEvPlugs === 'number' && typeof summaryEvTotalPlugs === 'number'
                          ? `${summaryEvPlugs} / ${summaryEvTotalPlugs} Plugs`
                          : typeof summaryEvTotalPlugs === 'number'
                            ? `${summaryEvTotalPlugs} Plugs`
                            : 'DC Fast'}
                      </span>
                    </div>
                    <div className="energy-bento-bar">
                      <div className="energy-bento-bar-fill" style={{ width: `${evFillPct}%`, background: 'var(--color-accent-violet)' }} />
                    </div>
                    <span className="metric-box-sub">
                      {typeof summaryEvPlugs === 'number' && typeof summaryEvTotalPlugs === 'number'
                        ? 'DC Fast Plugs Active'
                        : 'Plug telemetry awaiting sensor update'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {actionError && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            padding: '10px 14px',
            borderRadius: '8px',
            background: 'rgba(248, 81, 73, 0.1)',
            border: '1px solid rgba(248, 81, 73, 0.35)',
            color: 'var(--color-danger, #F85149)',
            fontSize: '12px',
            fontWeight: 500
          }}
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 600
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-Navigation & Unified Control Bar */}
      <div
        className="energy-subnav-bar"
        style={{ justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`preset-pill-btn ${activeSubTab === 'TOPOLOGY' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('TOPOLOGY')}
            style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <Layers size={13} />
            <span>Network Map</span>
          </button>

          <button
            type="button"
            className={`preset-pill-btn ${activeSubTab === 'THERMAL_ZONES' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('THERMAL_ZONES')}
            style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <Thermometer size={13} />
            <span>Building Comfort</span>
          </button>

          <button
            type="button"
            className={`preset-pill-btn ${activeSubTab === 'FORECASTING' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('FORECASTING')}
            style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <Building size={13} />
            <span>Load Forecast</span>
          </button>

          {activeSubTab === 'TOPOLOGY' && (
            <div className="analytics-mode-switch" role="group" aria-label="Topology Display Mode">
              <button
                type="button"
                className={`analytics-mode-btn ${topologyViewMode === 'SCHEMATIC' ? 'active' : ''}`}
                onClick={() => setTopologyViewMode('SCHEMATIC')}
                title="SLD Schematic Canvas"
              >
                <Zap size={12} />
                <span>Diagram</span>
              </button>
              <button
                type="button"
                className={`analytics-mode-btn ${topologyViewMode === 'TREE' ? 'active' : ''}`}
                onClick={() => setTopologyViewMode('TREE')}
                title="Hierarchical Tree"
              >
                <GitFork size={12} />
                <span>Tree</span>
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', position: 'relative' }}>
          <button
            type="button"
            onClick={handleOpenDemandResponse}
            className="analytics-action-btn analytics-action-btn-warn"
            style={{ padding: '0 9px' }}
            title="Review active demand-response proposal and safety interlocks"
          >
            <Zap size={12} />
            <span>Demand Response</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSimClockMenu((prev) => !prev)}
            className={`analytics-action-btn ${autoAdvance ? 'analytics-action-btn-success' : 'analytics-action-btn-neutral'}`}
            style={{ padding: '0 9px' }}
            aria-expanded={showSimClockMenu}
            title="Advance simulation clock or toggle auto-advance"
          >
            <Clock size={12} />
            <span>{autoAdvance ? 'Clock (Auto)' : 'Sim Clock'}</span>
            <ChevronDown size={12} />
          </button>

          {showSimClockMenu && (
            <div
              role="menu"
              aria-label="Simulation Clock Controls"
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                right: 0,
                zIndex: 30,
                width: '210px',
                padding: '8px',
                borderRadius: '10px',
                background: 'var(--surface-panel, #101219)',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.14))',
                boxShadow: '0 16px 36px rgba(0, 0, 0, 0.72)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px'
              }}
            >
              <button
                type="button"
                onClick={() => {
                  handleAdvanceStep();
                  setShowSimClockMenu(false);
                }}
                disabled={isAdvancing}
                className="analytics-action-btn analytics-action-btn-neutral"
                style={{ width: '100%', justifyContent: 'space-between' }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <RefreshCw size={12} className={isAdvancing ? 'animate-spin' : ''} />
                  <span>Advance +60s</span>
                </span>
                <span className="font-mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>1 step</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !autoAdvance;
                  setAutoAdvance(next);
                  if (next) {
                    notify.info('Microgrid Auto-Advance Enabled', 'Advancing simulated microgrid clock every 10 seconds.', {
                      id: 'energy-auto-advance',
                    });
                  } else {
                    notify.info('Microgrid Auto-Advance Paused', 'Switched back to manual or passive telemetry sync.', {
                      id: 'energy-auto-advance',
                    });
                  }
                  setShowSimClockMenu(false);
                }}
                className={`analytics-action-btn ${autoAdvance ? 'analytics-action-btn-success' : 'analytics-action-btn-neutral'}`}
                style={{ width: '100%', justifyContent: 'space-between' }}
              >
                <span>Auto-Advance (10s)</span>
                <span className="font-mono" style={{ fontSize: '11px' }}>{autoAdvance ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* TAB 1: Network Topology & 3-Phase Telemetry */}
      {activeSubTab === 'TOPOLOGY' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>

          {/* Mode A: Interactive Single-Line Diagram (SLD) Canvas */}
          {topologyViewMode === 'SCHEMATIC' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {activeStudyAreaId && topology && !topology.substation && topology.totalNodes === 0 && (
                <div className="analytics-notice-box" role="status">
                  <ShieldAlert size={14} className="text-muted" />
                  <span>
                    No electrical distribution nodes are registered for study area <strong>{activeStudyAreaId}</strong> in <code>energy_network_nodes</code>. The SLD schematic awaits corridor electrical node registration.
                  </span>
                </div>
              )}
              <MicrogridSLDCanvas
                topology={topology}
                liveTelemetryMap={liveTelemetryMap}
                microgridSummary={microgridSummary}
                selectedNodeId={selectedNode?.nodeId || null}
                onSelectNode={(node) => setSelectedNode(node)}
                feederThermalMargins={feederThermalMargins}
                sourceMode={sourceMode}
              />

              <div className="energy-telemetry-two-col">
                {/* 3-Phase AC Telemetry Card */}
                <div>
                  <ThreePhaseTelemetryCard
                    selectedNode={selectedNode}
                    telemetry={selectedNode ? (liveTelemetryMap[selectedNode.nodeId] || selectedNode.telemetry || null) : null}
                    isLive={sourceMode === 'LIVE'}
                  />
                </div>

                {/* Feeder Thermal Loading & Ampacity Margins Panel */}
                <div>
                  <FeederThermalLoadingCard
                    substationId={selectedNode?.nodeType === 'SUBSTATION' ? selectedNode.nodeId : undefined}
                    studyAreaId={activeStudyAreaId}
                    hasRegisteredTopology={topology ? Boolean(topology.substation) : true}
                    refreshTrigger={refreshTick}
                    onOpenDemandResponse={handleOpenDemandResponse}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Mode B: Electrical Single-Line Hierarchy Tree */}
          {topologyViewMode === 'TREE' && (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(320px, 38%) 1fr',
                  gap: '16px',
                  alignItems: 'stretch'
                }}
              >
                {/* Left Column: Electrical Single-Line Hierarchy Tree */}
                <div style={{ minHeight: '620px' }}>
                  <ElectricalTopologyTree
                    topology={topology}
                    selectedNodeId={selectedNode?.nodeId || null}
                    onSelectNode={(node) => setSelectedNode(node)}
                    isLoading={isTopologyLoading}
                  />
                </div>

                {/* Right Column: 3-Phase AC Telemetry & Physical Parameters Card */}
                <div style={{ minHeight: '620px' }}>
                  <ThreePhaseTelemetryCard
                    selectedNode={selectedNode}
                    telemetry={selectedNode ? (liveTelemetryMap[selectedNode.nodeId] || selectedNode.telemetry || null) : null}
                    isLive={sourceMode === 'LIVE'}
                  />
                </div>
              </div>

              {/* Feeder Thermal Loading & Ampacity Margins Panel */}
              <FeederThermalLoadingCard
                substationId={selectedNode?.nodeType === 'SUBSTATION' ? selectedNode.nodeId : undefined}
                studyAreaId={activeStudyAreaId}
                hasRegisteredTopology={topology ? Boolean(topology.substation) : true}
                refreshTrigger={refreshTick}
                onOpenDemandResponse={handleOpenDemandResponse}
              />
            </>
          )}
        </div>
      )}

      {/* TAB 2: Thermal Comfort & Dynamic Setback Heatmap (TASK-09 / ENERGY-09) */}
      {activeSubTab === 'THERMAL_ZONES' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <ThermalComfortHeatmap
            sourceMode={sourceMode}
            studyAreaId={activeStudyAreaId}
            timezone={activeTimezone}
            energyEntities={facilities}
          />
        </div>
      )}

      {/* TAB 3: Commercial Demand Forecasting & Diurnal Schedules */}
      {activeSubTab === 'FORECASTING' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {!activeFacility ? (
            <div className="analytics-notice-box" role="status">
              <ShieldAlert size={14} className="text-muted" />
              <span>
                No registered building facilities available in active energy context. Select an instrumented corridor study area or onboard building assets to evaluate demand forecasts.
              </span>
            </div>
          ) : (
            <>
              {/* Facility Selector & Capacity Strip */}
              <div className="analytics-filter-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Building size={16} className="text-muted" />
                  <label htmlFor="facility-selector" style={{ fontSize: 'var(--font-size-xs)', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                    Monitored Facility:
                  </label>
                  <div className="analytics-select-wrap">
                    <select
                      id="facility-selector"
                      className="analytics-select"
                      value={selectedFacilityId}
                      onChange={(e) => setSelectedFacilityId(e.target.value)}
                    >
                      {facilities.map((fac) => (
                        <option key={fac.id} value={fac.id}>
                          {fac.name} ({(fac.grossFloorAreaSqMeters || 0).toLocaleString()} m² GFA)
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
                  </div>
                </div>

                <div className="analytics-meta-pill">
                  <Gauge size={14} className="text-muted" />
                  <span>
                    Contract Limit: {contractLimitKw !== null ? `${contractLimitKw.toLocaleString()} kW` : '--'} | Sanctioned: {sanctionedKva !== null ? `${sanctionedKva.toLocaleString()} kVA` : '--'}
                  </span>
                </div>
              </div>

              {/* Quick Facility KPI Row */}
              <div className="quick-metrics-row-four energy-kpi-grid">
                <div className="metric-box">
                  <span className="metric-box-label">Current Active Demand</span>
                  <span
                    className="metric-box-val font-mono"
                    style={{
                      color:
                        currentKw === undefined
                          ? 'var(--text-muted)'
                          : elevatedThresholdKw !== null && currentKw > elevatedThresholdKw
                            ? '#F85149'
                            : normalThresholdKw !== null && currentKw > normalThresholdKw
                              ? '#D29922'
                              : '#3FB950',
                      fontSize: currentKw === undefined ? '14px' : undefined
                    }}
                  >
                    {currentKw !== undefined ? (
                      <>
                        {currentKw.toFixed(0)} <small>kW</small>
                      </>
                    ) : (
                      'Awaiting telemetry'
                    )}
                  </span>
                  <span className="metric-box-sub">
                    {loadFactor !== undefined
                      ? `${loadFactor.toFixed(1)}% of contracted capacity`
                      : 'Contract demand baseline ratio'}
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-box-label">Contract Headroom</span>
                  <span
                    className="metric-box-val font-mono"
                    style={{
                      color:
                        headroomKw === undefined || contractLimitKw === null
                          ? 'var(--text-muted)'
                          : headroomKw < (contractLimitKw * 0.15)
                            ? '#F85149'
                            : '#3FB950',
                      fontSize: headroomKw === undefined ? '14px' : undefined
                    }}
                  >
                    {headroomKw !== undefined ? (
                      <>
                        {headroomKw.toFixed(0)} <small>kW</small>
                      </>
                    ) : (
                      'Awaiting telemetry'
                    )}
                  </span>
                  <span className="metric-box-sub">
                    {headroomKw === undefined || contractLimitKw === null
                      ? 'Awaiting active load sample'
                      : headroomKw > (contractLimitKw * 0.15)
                        ? 'Safe operational buffer'
                        : 'Peak threshold risk'}
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-box-label">Hourly Carbon Footprint</span>
                  <span
                    className="metric-box-val font-mono"
                    style={{
                      color: currentCarbonHourlyKg !== undefined ? 'var(--color-text)' : 'var(--text-muted)',
                      fontSize: currentCarbonHourlyKg === undefined ? '14px' : undefined
                    }}
                  >
                    {currentCarbonHourlyKg !== undefined ? (
                      <>
                        {(currentCarbonHourlyKg / 1000).toFixed(2)} <small>t CO₂e/h</small>
                      </>
                    ) : (
                      'Awaiting telemetry'
                    )}
                  </span>
                  <span className="metric-box-sub">
                    @ 0.82 kg CO₂/kWh grid factor
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-box-label">Substation Feeder</span>
                  <span className="metric-box-val font-mono" style={{ fontSize: '15px', color: 'var(--color-text)' }}>
                    {substationName}
                  </span>
                  <span className="metric-box-sub">
                    Power Factor: {facilityPowerFactor !== null ? `${facilityPowerFactor.toFixed(2)} lag` : '--'} ({(activeFacility.category || 'COMMERCIAL').replace(/_/g, ' ')})
                  </span>
                </div>
              </div>

              {/* Main Grid: Forecast & Diurnal Schedule */}
              <div className="analytics-grid-two-col">
                {/* Left Column: 60-Minute Forecast Panel with Conformal Intervals & TreeSHAP */}
                <div className="analytics-card">
                  <div className="analytics-card-header">
                    <div className="analytics-card-title-group">
                      <span className="analytics-heading-icon" aria-hidden="true">
                        <Zap size={14} />
                      </span>
                      <span className="card-title">60-Minute Predictive Demand Inference</span>
                    </div>
                    <span className="provenance-badge badge-predicted">PREDICTED</span>
                  </div>

                  <div style={{ padding: '4px 0' }}>
                    <ForecastPanel
                      key={activeFacility.id}
                      entityType="Building"
                      entityId={activeFacility.id}
                      currentValue={currentKw}
                      contractDemandKw={contractLimitKw ?? undefined}
                    />
                  </div>
                </div>

                {/* Right Column: Diurnal Load Profile & Threshold Classification */}
                <div className="analytics-card">
                  <div className="analytics-card-header">
                    <div className="analytics-card-title-group">
                      <span className="analytics-heading-icon" aria-hidden="true">
                        <Clock size={14} />
                      </span>
                      <span className="card-title">Diurnal Load Profiles & Threshold Rules</span>
                    </div>
                    <span className="analytics-meta-pill">
                      {(activeFacility.category || 'COMMERCIAL')
                        .toLowerCase()
                        .split('_')
                        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                        .join(' ')}
                    </span>
                  </div>

                  <div className="diurnal-profile-list">
                    <div className="diurnal-item">
                      <div className="diurnal-item-header">
                        <span className="diurnal-title">Night Base Load (00:00 - 08:00)</span>
                        <span className="diurnal-val font-mono">{nightDemandKw !== null ? `${nightDemandKw.toLocaleString()} kW` : '--'}</span>
                      </div>
                      <p className="diurnal-desc">
                        Minimal ventilation, essential refrigeration, server rooms, and perimeter emergency security lighting.
                      </p>
                      <div className="progress-bar-bg">
                        <div className="progress-bar-fill" style={{ width: `${nightPct}%`, backgroundColor: '#3FB950' }} />
                      </div>
                    </div>

                    <div className="diurnal-item">
                      <div className="diurnal-item-header">
                        <span className="diurnal-title">Daytime Business Operations (08:00 - 16:00)</span>
                        <span className="diurnal-val font-mono">{daytimeDemandKw !== null ? `${daytimeDemandKw.toLocaleString()} kW` : '--'}</span>
                      </div>
                      <p className="diurnal-desc">
                        Central HVAC chillers, elevators/escalators, commercial tenant operations, and primary facilities.
                      </p>
                      <div className="progress-bar-bg">
                        <div className="progress-bar-fill" style={{ width: `${daytimePct}%`, backgroundColor: '#2F81F7' }} />
                      </div>
                    </div>

                    <div className="diurnal-item">
                      <div className="diurnal-item-header">
                        <span className="diurnal-title">Evening Peak Operations (16:00 - 22:00)</span>
                        <span className="diurnal-val font-mono">{peakDemandKw !== null ? `${peakDemandKw.toLocaleString()} kW` : '--'}</span>
                      </div>
                      <p className="diurnal-desc">
                        Peak visitor footfall, intensive cooling/heating cycles, architectural illumination, and ancillary loads.
                      </p>
                      <div className="progress-bar-bg">
                        <div className="progress-bar-fill" style={{ width: `${peakPct}%`, backgroundColor: '#D29922' }} />
                      </div>
                    </div>
                  </div>

                  <h4 style={{ fontSize: '13px', fontWeight: 600, marginTop: '20px', marginBottom: '10px', color: 'var(--color-text, #F0F6FC)' }}>
                    Peak Demand Governance Thresholds
                  </h4>
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>Tier</th>
                        <th>Range (kW)</th>
                        <th>Threshold Status</th>
                        <th>Advisory Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Normal Buffer</td>
                        <td className="mono-cell font-mono">{normalThresholdKw !== null ? `< ${normalThresholdKw.toLocaleString()} kW` : '--'}</td>
                        <td><span className="status-pill status-active" style={{ color: '#3FB950', borderColor: 'rgba(63, 185, 80, 0.3)' }}>Optimal</span></td>
                        <td>Standard grid supply; no intervention recommended</td>
                      </tr>
                      <tr>
                        <td>Elevated Peak</td>
                        <td className="mono-cell font-mono">
                          {normalThresholdKw !== null && elevatedThresholdKw !== null
                            ? `${normalThresholdKw.toLocaleString()} - ${elevatedThresholdKw.toLocaleString()} kW`
                            : '--'}
                        </td>
                        <td><span className="status-pill status-review" style={{ color: '#D29922', borderColor: 'rgba(210, 153, 34, 0.3)' }}>Warning</span></td>
                        <td>Advisory recommendation: Pre-cool zones, stagger chiller cycles</td>
                      </tr>
                      <tr>
                        <td>Contract Risk</td>
                        <td className="mono-cell font-mono">{elevatedThresholdKw !== null ? `> ${elevatedThresholdKw.toLocaleString()} kW` : '--'}</td>
                        <td><span className="status-pill status-dismissed" style={{ color: '#F85149', borderColor: 'rgba(248, 81, 73, 0.3)' }}>Critical</span></td>
                        <td>Advisory recommendation: Dispatch on-site clean backup / BESS peak shaving</td>
                      </tr>
                    </tbody>
                  </table>

                  <div className="analytics-notice-box" style={{ marginTop: '16px', alignItems: 'flex-start' }}>
                    <ShieldAlert size={16} color="#F59E0B" style={{ flexShrink: 0, marginTop: '1px' }} />
                    <span>
                      <strong>Advisory Governance Notice:</strong> All energy management recommendations require manual confirmation by facility engineering staff. The platform does not issue automated control commands to electrical switchgear.
                    </span>
                  </div>
                </div>
              </div>

              {/* Multi-Horizon Quantile Load Forecast Visualizer (ENERGY-04) */}
              <QuantileLoadForecastPanel
                buildingId={activeFacility.id}
                currentKw={currentKw}
                contractDemandKw={contractLimitKw ?? undefined}
              />
            </>
          )}

          {/* Solar PV Physical Generation & Performance Ratio Panel (ENERGY-05) */}
          <SolarPVForecastPanel
            activeFacilityId={activeFacility?.id}
            studyAreaId={activeStudyAreaId}
            liveTelemetryMap={liveTelemetryMap}
          />
        </div>
      )}

      {showDossierModal && selectedAdvisory && (
        <DemandResponseDossierModal
          advisory={selectedAdvisory}
          studyAreaId={activeStudyAreaId}
          timezone={activeTimezone}
          onClose={() => setShowDossierModal(false)}
          onAuthorized={(ticket) => {
            setSelectedAdvisory((prev) =>
              prev
                ? {
                    ...prev,
                    status: ticket.decision,
                    dispatchOrderId: ticket.dispatchOrderId,
                    auditHash: ticket.tamperEvidentHash
                  }
                : null
            );
          }}
        />
      )}
    </div>
  );
};

