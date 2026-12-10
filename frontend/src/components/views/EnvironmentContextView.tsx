import React, { useState, useEffect, useCallback } from 'react';
import {
  Wind,
  AlertTriangle,
  HelpCircle,
  Activity,
  MapPin,
  ShieldCheck,
  RefreshCw,
  ChevronDown
} from 'lucide-react';
import {
  SourceMode,
  EnvironmentState,
  AirQualityStationAsset,
  EnvironmentalAnomalyEvaluation,
  StudyAreaTopology
} from '../../types/twin';
import {
  fetchCurrentEnvironment,
  fetchEnvironmentStations,
  evaluateEnvironmentAnomaly
} from '../../services/api';
import { ProvenanceBadge } from '../ProvenanceBadge';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { SkeletonBlock } from '../common/Skeleton';
import { useNotify } from '../common/NotificationContext';

interface EnvironmentContextViewProps {
  sourceMode: SourceMode;
  environmentData?: EnvironmentState | null;
  activeStudyArea?: StudyAreaTopology | null;
}

export const EnvironmentContextView: React.FC<EnvironmentContextViewProps> = ({
  sourceMode,
  environmentData,
  activeStudyArea = null
}) => {
  const notify = useNotify();
  const activeStudyAreaId = activeStudyArea?.studyAreaId ?? null;
  const [stations, setStations] = useState<AirQualityStationAsset[]>([]);
  const [selectedStationId, setSelectedStationId] = useState<string>('');
  const [stationsLoading, setStationsLoading] = useState<boolean>(true);
  const [stationTelemetry, setStationTelemetry] = useState<EnvironmentState | null>(null);
  const [fallbackAnomaly, setFallbackAnomaly] = useState<EnvironmentalAnomalyEvaluation | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Load dynamic registered station catalog scoped to activeStudyAreaId
  useEffect(() => {
    let active = true;
    setStationsLoading(true);
    setStationTelemetry(null);
    setFallbackAnomaly(null);
    setFetchError(null);

    fetchEnvironmentStations(activeStudyAreaId)
      .then((list) => {
        if (!active) return;
        const safeList = Array.isArray(list) ? list : [];
        setStations(safeList);
        setSelectedStationId((prev) => {
          if (prev && safeList.some((st) => st.id === prev)) return prev;
          return safeList[0]?.id || '';
        });
      })
      .catch(() => {
        if (!active) return;
        setStations([]);
        setSelectedStationId('');
        setFetchError('Failed to load environmental monitoring station registry.');
      })
      .finally(() => {
        if (active) setStationsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeStudyAreaId]);

  const loadStationData = useCallback(
    (stationId: string, forceRefresh: boolean = false) => {
      if (!stationId) {
        setStationTelemetry(null);
        return;
      }
      setIsLoading(true);
      setFetchError(null);
      fetchCurrentEnvironment(stationId, activeStudyAreaId, forceRefresh)
        .then((data) => {
          setStationTelemetry(data);
          setFallbackAnomaly(data.anomalyEvaluation || null);
          setFetchError(null);
          if (forceRefresh) {
            notify.success('Environment Telemetry Refreshed', `Updated AQI & meteorological readings for ${stationId}.`, {
              id: 'env-refresh',
            });
          }
        })
        .catch(() => {
          const msg = 'Station telemetry feed is currently unreachable. Awaiting continuous monitoring broadcast.';
          setFetchError(msg);
          if (forceRefresh) {
            notify.error('Environment Refresh Failed', msg, { id: 'env-refresh' });
          }
        })
        .finally(() => {
          setIsLoading(false);
        });
    },
    [activeStudyAreaId]
  );

  // Fetch updated station telemetry when selectedStationId changes
  useEffect(() => {
    if (selectedStationId) {
      loadStationData(selectedStationId, false);
    }
  }, [selectedStationId, loadStationData]);

  const handleRefresh = () => {
    if (selectedStationId) {
      notify.loading('Refreshing Environmental Feed', `Querying Open-Meteo & CPCB station ${selectedStationId}...`, {
        id: 'env-refresh',
      });
      loadStationData(selectedStationId, true);
    }
  };

  // Prefer station-specific telemetry; use broadcast fallback only when matching un-scoped corridor
  const activeData: EnvironmentState | null =
    stationTelemetry || (!activeStudyAreaId && environmentData ? environmentData : null);

  // If telemetry came from WebSocket broadcast without backend anomalyEvaluation, invoke backend Isolation Forest API
  useEffect(() => {
    if (!activeData || activeData.anomalyEvaluation) return;
    if (typeof activeData.pm25 !== 'number') return;
    let active = true;
    evaluateEnvironmentAnomaly({
      sensorId: activeData.stationId || selectedStationId || 'CORRIDOR-ENV-01',
      pm25: activeData.pm25,
      pm10: activeData.pm10 ?? null,
      aqi: activeData.aqi ?? null,
      ambientTempC: activeData.temperatureC ?? null,
    })
      .then((res) => {
        if (active) setFallbackAnomaly(res);
      })
      .catch(() => {
        if (active) setFallbackAnomaly(null);
      });
    return () => {
      active = false;
    };
  }, [activeData, selectedStationId]);

  const anomalyEval: EnvironmentalAnomalyEvaluation | null =
    activeData?.anomalyEvaluation || fallbackAnomaly || null;

  const hasReading = activeData !== null;
  const aqi = typeof activeData?.aqi === 'number' ? activeData.aqi : null;
  const aqiCategory = activeData?.aqiCategory || null;
  const pm25 = typeof activeData?.pm25 === 'number' ? activeData.pm25 : null;
  const pm10 = typeof activeData?.pm10 === 'number' ? activeData.pm10 : null;
  const no2 = typeof activeData?.no2 === 'number' ? activeData.no2 : null;
  const temperatureC = typeof activeData?.temperatureC === 'number' ? activeData.temperatureC : null;
  const apparentTempC = typeof activeData?.apparentTempC === 'number' ? activeData.apparentTempC : null;
  const humidityPct = typeof activeData?.humidityPct === 'number' ? activeData.humidityPct : null;
  const surfacePressureHpa = typeof activeData?.surfacePressureHpa === 'number' ? activeData.surfacePressureHpa : null;
  const windSpeedKmh = typeof activeData?.windSpeedKmh === 'number' ? activeData.windSpeedKmh : null;
  const windDir = activeData?.windDir || null;
  const determiningPollutant = activeData?.determiningPollutant || 'PM2.5';
  const effectiveSourceMode = activeData ? (activeData.sourceMode || sourceMode) : null;

  const zScoreNum = typeof anomalyEval?.zScore === 'number' ? anomalyEval.zScore : null;
  const zScore = zScoreNum !== null ? zScoreNum.toFixed(2) : null;
  const isAnomaly = Boolean(anomalyEval?.isAnomaly);
  const baselineMean = anomalyEval?.baselineStats?.pm25Mean ?? null;
  const baselineStd = anomalyEval?.baselineStats?.pm25Std ?? null;

  const sourceBadgeConfig = (() => {
    if (!effectiveSourceMode) return null;
    const isDiurnalModel = Boolean(activeData?.sourceId?.startsWith('diurnal-'));
    if (effectiveSourceMode === 'LIVE' && !isDiurnalModel) {
      return {
        cls: 'badge-live',
        label: activeData?.sourceId?.startsWith('openmeteo:') ? 'OPEN-METEO LIVE FEED' : 'STATION LIVE TELEMETRY',
      };
    }
    if (effectiveSourceMode === 'REPLAY') {
      return { cls: 'badge-replay', label: 'OBSERVATION REPLAY' };
    }
    return { cls: 'badge-simulation', label: 'DIURNAL MODEL FALLBACK' };
  })();

  const getAqiColor = (val: number | null) => {
    if (val === null) return '#94A3B8';
    if (val <= 50) return '#10B981'; // Good
    if (val <= 100) return '#84CC16'; // Satisfactory
    if (val <= 200) return '#F59E0B'; // Moderate
    if (val <= 300) return '#F97316'; // Poor
    if (val <= 400) return '#EF4444'; // Very Poor
    return '#7F1D1D'; // Severe
  };

  return (
    <div className="view-container environment-context-view">
      {/* View Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Corridor Environmental Context & Air Quality Monitoring</h1>
          <p className="view-subtitle">
            Ambient atmospheric telemetry, particulate matter concentration, and regional air quality context for the active corridor.
          </p>
        </div>
        <div className="view-header-badges">
          {effectiveSourceMode ? (
            <ProvenanceBadge mode={effectiveSourceMode} />
          ) : (
            <span className="provenance-badge font-mono" style={{ background: 'rgba(148, 163, 184, 0.1)', color: '#94A3B8' }}>
              AWAITING TELEMETRY
            </span>
          )}
          {hasReading && sourceBadgeConfig && (
            <span className={`provenance-badge ${sourceBadgeConfig.cls}`}>
              {sourceBadgeConfig.label}
            </span>
          )}
          <CaveatNoticePill
            label="Regional Caveat"
            title="Mandatory Regional Caveat"
            message={
              activeData?.dataHonestyCaveat ||
              'Regional atmospheric observations are sourced from Open-Meteo environmental services and registered continuous reference monitors. Micro-scale street-canyon conditions directly at the corridor pavement may vary with localized vehicle idling.'
            }
          />
        </div>
      </div>

      {/* Station Selector Bar */}
      <div className="analytics-filter-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <MapPin size={16} className="text-muted" />
          <label htmlFor="environment-station-select" style={{ fontSize: 'var(--font-size-xs)', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
            Reference Station:
          </label>
          <div className="analytics-select-wrap">
            <select
              id="environment-station-select"
              className="analytics-select"
              value={selectedStationId}
              disabled={stationsLoading || stations.length === 0}
              onChange={(e) => setSelectedStationId(e.target.value)}
            >
              {stationsLoading ? (
                <option value="">Loading stations...</option>
              ) : stations.length === 0 ? (
                <option value="">No registered atmospheric stations</option>
              ) : (
                stations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))
              )}
            </select>
            <ChevronDown size={13} className="select-chevron-icon" aria-hidden="true" />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div className="analytics-meta-pill" style={{ height: '28px', fontSize: '11.5px' }}>
            <Activity size={13} color={isLoading ? 'var(--color-warning)' : fetchError ? 'var(--color-danger)' : hasReading ? 'var(--color-success)' : 'var(--color-text-muted)'} />
            <span>
              {isLoading
                ? 'Updating Telemetry...'
                : fetchError && !activeData
                ? 'Feed Offline | Awaiting Broadcast'
                : hasReading
                ? (effectiveSourceMode === 'SIMULATION' ? 'Fallback Feed | SIMULATION' : 'Continuous Feed | ONLINE')
                : 'Feed | Awaiting Telemetry'}
            </span>
            {activeData?.observedAt && (
              <>
                <span style={{ opacity: 0.4 }}>|</span>
                <span className="font-mono">
                  Observed: {new Date(activeData.observedAt).toLocaleTimeString()}
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            className="analytics-action-btn analytics-action-btn-neutral"
            onClick={handleRefresh}
            disabled={isLoading || !selectedStationId}
            title="Refresh atmospheric station telemetry"
          >
            <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Dynamic Network / Fetch Error Notice */}
      {fetchError && (
        <div className="integrity-caveat-banner" style={{ borderColor: 'rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.08)' }}>
          <AlertTriangle size={18} color="#EF4444" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px' }}>
            <span>{fetchError}</span>
            <button
              type="button"
              className="analytics-action-btn analytics-action-btn-neutral"
              onClick={handleRefresh}
            >
              <RefreshCw size={11} className={isLoading ? 'animate-spin' : ''} />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {/* Empty State Banner when no reading has arrived */}
      {!hasReading && !isLoading && (
        <div
          className="integrity-caveat-banner"
          style={{
            borderColor: 'var(--color-border)',
            background: 'var(--color-surface-subtle)'
          }}
        >
          <Wind size={18} className="text-muted" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '12px', flexWrap: 'wrap' }}>
            <span>
              <strong>No Atmospheric Telemetry:</strong> {stations.length === 0 ? 'No atmospheric stations are registered for this study area.' : 'Neither reference station sensors nor broadcast telemetry feeds have reported ambient observations yet.'}
            </span>
            <button
              type="button"
              className="analytics-action-btn analytics-action-btn-neutral"
              onClick={handleRefresh}
              disabled={!selectedStationId}
            >
              <RefreshCw size={11} className={isLoading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Metric Cards: AQI & Weather */}
      <div className="quick-metrics-row-four energy-kpi-grid">
        {/* AQI Composite */}
        <div className="metric-box">
          <span className="metric-box-label">Composite AQI (NAAQS Scale)</span>
          {(stationsLoading || isLoading) && !hasReading && !fetchError ? (
            <>
              <span className="metric-box-val">
                <SkeletonBlock width="108px" height="22px" radius="4px" />
              </span>
              <span className="metric-box-sub">
                <SkeletonBlock width="142px" height="12px" radius="4px" />
              </span>
            </>
          ) : typeof aqi === 'number' && aqiCategory ? (
            <>
              <span className="metric-box-val font-mono" style={{ color: getAqiColor(aqi) }}>
                {aqi} <small style={{ fontSize: '12px', fontWeight: 600 }}>{aqiCategory}</small>
              </span>
              <span className="metric-box-sub">
                Sub-index determined by {determiningPollutant} ({typeof pm25 === 'number' ? `${pm25.toFixed(1)} µg/m³` : 'N/A'})
              </span>
            </>
          ) : (
            <>
              <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                Awaiting telemetry
              </span>
              <span className="metric-box-sub">
                Air quality index sub-score
              </span>
            </>
          )}
        </div>

        {/* Ambient Temperature */}
        <div className="metric-box">
          <span className="metric-box-label">Ambient Temperature</span>
          {(stationsLoading || isLoading) && !hasReading && !fetchError ? (
            <>
              <span className="metric-box-val">
                <SkeletonBlock width="84px" height="22px" radius="4px" />
              </span>
              <span className="metric-box-sub">
                <SkeletonBlock width="118px" height="12px" radius="4px" />
              </span>
            </>
          ) : typeof temperatureC === 'number' ? (
            <>
              <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
                {temperatureC.toFixed(1)} <small>°C</small>
              </span>
              <span className="metric-box-sub">
                {typeof apparentTempC === 'number'
                  ? `Feels like ${apparentTempC.toFixed(1)}°C`
                  : 'Apparent temp: Not reported'}
              </span>
            </>
          ) : (
            <>
              <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                Awaiting telemetry
              </span>
              <span className="metric-box-sub">
                Corridor thermal sensor
              </span>
            </>
          )}
        </div>

        {/* Relative Humidity */}
        <div className="metric-box">
          <span className="metric-box-label">Relative Humidity</span>
          {(stationsLoading || isLoading) && !hasReading && !fetchError ? (
            <>
              <span className="metric-box-val">
                <SkeletonBlock width="76px" height="22px" radius="4px" />
              </span>
              <span className="metric-box-sub">
                <SkeletonBlock width="128px" height="12px" radius="4px" />
              </span>
            </>
          ) : typeof humidityPct === 'number' ? (
            <>
              <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
                {Math.round(humidityPct)} <small>%</small>
              </span>
              <span className="metric-box-sub">
                {typeof surfacePressureHpa === 'number'
                  ? `Surface Pressure: ${surfacePressureHpa.toFixed(0)} hPa`
                  : 'Surface Pressure: Not reported'}
              </span>
            </>
          ) : (
            <>
              <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                Awaiting telemetry
              </span>
              <span className="metric-box-sub">
                Atmospheric moisture
              </span>
            </>
          )}
        </div>

        {/* Wind Speed & Direction */}
        <div className="metric-box">
          <span className="metric-box-label">Corridor Wind Speed & Flow</span>
          {(stationsLoading || isLoading) && !hasReading && !fetchError ? (
            <>
              <span className="metric-box-val">
                <SkeletonBlock width="94px" height="22px" radius="4px" />
              </span>
              <span className="metric-box-sub">
                <SkeletonBlock width="112px" height="12px" radius="4px" />
              </span>
            </>
          ) : typeof windSpeedKmh === 'number' ? (
            <>
              <span className="metric-box-val font-mono" style={{ color: 'var(--color-text)' }}>
                {windSpeedKmh.toFixed(1)} <small>km/h</small>
              </span>
              <span className="metric-box-sub">
                Direction: {windDir || 'N/A'}
              </span>
            </>
          ) : (
            <>
              <span className="metric-box-val font-mono text-muted" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                Awaiting telemetry
              </span>
              <span className="metric-box-sub">
                Anemometer reading
              </span>
            </>
          )}
        </div>
      </div>

      {/* Main Grid: Particulate Breakdown & Anomaly Detection */}
      <div className="analytics-grid-two-col">
        {/* Left Column: Particulate Matter & NAAQS Thresholds */}
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <Wind size={14} />
              </span>
              <span className="card-title">Particulate & Gaseous Concentrations</span>
            </div>
            {effectiveSourceMode ? (
              <span className={`provenance-badge badge-${effectiveSourceMode.toLowerCase()}`}>
                {effectiveSourceMode === 'SIMULATION' ? 'SIMULATION / MODEL' : `${effectiveSourceMode} / STATION FEED`}
              </span>
            ) : (
              <span className="analytics-meta-pill" style={{ height: '24px', fontSize: '11px' }}>
                AWAITING TELEMETRY
              </span>
            )}
          </div>

          <div className="pollutant-grid">
            <div className="pollutant-card">
              <div className="pollutant-title-row">
                <span className="pollutant-name">PM2.5 (Fine Particulates)</span>
                <span className="pollutant-val font-mono">
                  {typeof pm25 === 'number' ? `${pm25.toFixed(1)} µg/m³` : 'Awaiting telemetry'}
                </span>
              </div>
              <div className="progress-bar-bg">
                <div
                  className="progress-bar-fill"
                  style={{
                    width: typeof pm25 === 'number' ? `${Math.min(100, (pm25 / 150) * 100)}%` : '0%',
                    backgroundColor: typeof pm25 === 'number' && pm25 > 60 ? '#F59E0B' : '#10B981'
                  }}
                />
              </div>
              <div className="pollutant-subtext">
                <span>NAAQS 24h limit: 60 µg/m³</span>
                <span style={{ color: typeof pm25 === 'number' ? (pm25 <= 60 ? '#10B981' : '#F59E0B') : 'var(--text-muted)', fontWeight: 600 }}>
                  {typeof pm25 === 'number' ? (pm25 <= 60 ? 'Within Standard' : 'Elevated') : 'Awaiting Telemetry'}
                </span>
              </div>
            </div>

            <div className="pollutant-card">
              <div className="pollutant-title-row">
                <span className="pollutant-name">PM10 (Coarse Particulates)</span>
                <span className="pollutant-val font-mono">
                  {typeof pm10 === 'number' ? `${pm10.toFixed(1)} µg/m³` : 'Awaiting telemetry'}
                </span>
              </div>
              <div className="progress-bar-bg">
                <div
                  className="progress-bar-fill"
                  style={{
                    width: typeof pm10 === 'number' ? `${Math.min(100, (pm10 / 250) * 100)}%` : '0%',
                    backgroundColor: typeof pm10 === 'number' && pm10 > 100 ? '#F59E0B' : '#10B981'
                  }}
                />
              </div>
              <div className="pollutant-subtext">
                <span>NAAQS 24h limit: 100 µg/m³</span>
                <span style={{ color: typeof pm10 === 'number' ? (pm10 <= 100 ? '#10B981' : '#F59E0B') : 'var(--text-muted)', fontWeight: 600 }}>
                  {typeof pm10 === 'number' ? (pm10 <= 100 ? 'Within Standard' : 'Elevated') : 'Awaiting Telemetry'}
                </span>
              </div>
            </div>

            <div className="pollutant-card">
              <div className="pollutant-title-row">
                <span className="pollutant-name">NO₂ (Nitrogen Dioxide)</span>
                <span className="pollutant-val font-mono">
                  {typeof no2 === 'number' ? `${no2.toFixed(1)} µg/m³` : 'Awaiting telemetry'}
                </span>
              </div>
              <div className="progress-bar-bg">
                <div
                  className="progress-bar-fill"
                  style={{
                    width: typeof no2 === 'number' ? `${Math.min(100, (no2 / 80) * 100)}%` : '0%',
                    backgroundColor: typeof no2 === 'number' && no2 > 80 ? '#EF4444' : '#10B981'
                  }}
                />
              </div>
              <div className="pollutant-subtext">
                <span>NAAQS 24h limit: 80 µg/m³</span>
                <span style={{ color: typeof no2 === 'number' ? (no2 <= 80 ? '#10B981' : '#EF4444') : 'var(--text-muted)', fontWeight: 600 }}>
                  {typeof no2 === 'number' ? (no2 <= 80 ? 'Compliant' : 'Exceeds Standard') : 'Awaiting Telemetry'}
                </span>
              </div>
            </div>
          </div>

          <h4 style={{ fontSize: '12px', fontWeight: 600, marginTop: '14px', marginBottom: '8px', color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            National Ambient Air Quality Index (NAAQS) Standards
          </h4>
          <div className="table-responsive analytics-table-frame">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Band</th>
                  <th className="num-col">AQI Range</th>
                  <th className="num-col">PM2.5 (µg/m³)</th>
                  <th>Health Statement</th>
                </tr>
              </thead>
              <tbody>
                <tr className={typeof aqi === 'number' && aqi <= 50 ? 'row-selected' : ''}>
                  <td><span className="feeder-status-chip compact chip-success">Good</span></td>
                  <td className="num-col">0 - 50</td>
                  <td className="num-col">0 - 30</td>
                  <td>Minimal health impact</td>
                </tr>
                <tr className={typeof aqi === 'number' && aqi > 50 && aqi <= 100 ? 'row-selected' : ''}>
                  <td><span className="feeder-status-chip compact chip-success">Satisfactory</span></td>
                  <td className="num-col">51 - 100</td>
                  <td className="num-col">31 - 60</td>
                  <td>Minor breathing discomfort to sensitive individuals</td>
                </tr>
                <tr className={typeof aqi === 'number' && aqi > 100 && aqi <= 200 ? 'row-selected' : ''}>
                  <td><span className="feeder-status-chip compact chip-warning">Moderate</span></td>
                  <td className="num-col">101 - 200</td>
                  <td className="num-col">61 - 90</td>
                  <td>Breathing discomfort to people with lungs/asthma/heart disease</td>
                </tr>
                <tr className={typeof aqi === 'number' && aqi > 200 ? 'row-selected' : ''}>
                  <td><span className="feeder-status-chip compact chip-danger">Poor / Severe</span></td>
                  <td className="num-col">201 - 500+</td>
                  <td className="num-col">91 - 250+</td>
                  <td>Respiratory illness on prolonged exposure</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Column: Environmental Anomaly Engine & Traffic Thermal Correlation */}
        <div className="analytics-card">
          <div className="analytics-card-header">
            <div className="analytics-card-title-group">
              <span className="analytics-heading-icon" aria-hidden="true">
                <ShieldCheck size={14} />
              </span>
              <span className="card-title">Atmospheric Anomaly Engine (Isolation Forest)</span>
            </div>
            <span className={`feeder-status-chip compact ${anomalyEval?.isSyntheticBaseline === false ? 'chip-success' : 'chip-warning'}`}>
              {anomalyEval
                ? `${anomalyEval.sourceMode} (${anomalyEval.baselineSource === 'EMPIRICAL_OBSERVATIONS' ? 'EMPIRICAL' : 'SYNTHETIC'})`
                : 'AWAITING ENGINE'}
            </span>
          </div>

          {/* Anomaly Evaluation Verdict */}
          <div
            className="verdict-banner"
            style={{
              background: 'var(--bg-surface-elevated)',
              border: `1px solid ${
                anomalyEval === null
                  ? 'var(--border-color)'
                  : isAnomaly
                  ? 'rgba(248, 81, 73, 0.4)'
                  : 'rgba(63, 185, 80, 0.35)'
              }`
            }}
          >
            <div>
              <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}>
                SURGE STATUS ({anomalyEval?.severity || 'N/A'})
              </div>
              <div
                style={{
                  fontSize: '14px',
                  fontWeight: 700,
                  marginTop: '2px',
                  color: anomalyEval === null ? 'var(--text-muted)' : isAnomaly ? 'var(--color-danger)' : 'var(--color-success)'
                }}
              >
                {anomalyEval === null
                  ? 'AWAITING TELEMETRY'
                  : isAnomaly
                  ? 'ELEVATED CONCENTRATION SURGE'
                  : 'NORMAL AMBIENT BASELINE'}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}>
                BACKEND Z-SCORE / ISO-FOREST
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontWeight: '600', color: 'var(--text-primary)' }}>
                {zScoreNum === null || anomalyEval === null ? (
                  <span style={{ color: 'var(--text-muted)' }}>Z = N/A</span>
                ) : (
                  `Z = ${zScore} | Score = ${anomalyEval.isolationScore.toFixed(3)}`
                )}
              </div>
            </div>
          </div>

          <div style={{ marginTop: '12px', fontSize: '12.5px', lineHeight: 1.55, color: 'var(--color-text-secondary)' }}>
            <p>
              Backend <code>EnvironmentalAnomalyDetector</code> evaluates multivariate particulate and ambient thermal observations using a trained <strong>Isolation Forest</strong> and Z-score baseline before updating downstream corridor state.
              {anomalyEval?.reasons && anomalyEval.reasons.length > 0 ? ` Trigger: ${anomalyEval.reasons[0]}.` : ''}
            </p>
          </div>

          <div className="advisory-evidence-box" style={{ marginTop: '12px' }}>
            <div className="evidence-header">
              <span className="evidence-title">Model Diagnostics Snapshot</span>
              <span className="provenance-tag prov-predicted">{anomalyEval?.modelVersion || 'ANOMALY-ISO-V1'}</span>
            </div>
            <div className="evidence-grid">
              <div className="evidence-item">
                <span className="ev-label">Contamination Ratio:</span>
                <span className="ev-val font-mono">
                  {anomalyEval?.contaminationRatio ?? 0.03} (3% calibration)
                </span>
              </div>
              <div className="evidence-item">
                <span className="ev-label">Baseline Mean PM2.5:</span>
                <span className="ev-val font-mono">
                  {baselineMean !== null && baselineStd !== null
                    ? `${baselineMean.toFixed(1)} µg/m³ (σ=${baselineStd.toFixed(1)})`
                    : 'Awaiting engine'}
                </span>
              </div>
              <div className="evidence-item">
                <span className="ev-label">Live PM2.5 Delta:</span>
                <span className="ev-val font-mono">
                  {typeof pm25 === 'number' && baselineMean !== null
                    ? (pm25 >= baselineMean ? `+${(pm25 - baselineMean).toFixed(1)}` : (pm25 - baselineMean).toFixed(1)) + ' µg/m³'
                    : 'N/A'}
                </span>
              </div>
              <div className="evidence-item">
                <span className="ev-label">Validation Status:</span>
                <span
                  className="ev-val"
                  style={{
                    color: anomalyEval === null ? '#94A3B8' : isAnomaly ? '#F85149' : '#10B981',
                    fontWeight: 600
                  }}
                >
                  {anomalyEval === null
                    ? 'Awaiting Telemetry'
                    : isAnomaly
                    ? `Outlier (${anomalyEval.severity})`
                    : `Inlier (${anomalyEval.inputQualityStatus})`}
                </span>
              </div>
            </div>
          </div>

          <div className="analytics-notice-box">
            <HelpCircle size={14} className="text-muted" />
            <span>
              <strong>Governance Notice:</strong> Atmospheric readings are contextual variables used for traffic congestion and cooling demand correlation. They do not trigger automated environmental enforcement actions.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
