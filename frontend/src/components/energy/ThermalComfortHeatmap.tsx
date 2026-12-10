import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Thermometer,
  Users,
  Wind,
  Leaf,
  AlertTriangle,
  CheckCircle2,
  Layers,
  Zap,
  RefreshCw,
  Play,
  Building2,
  Activity,
  X
} from 'lucide-react';
import {
  BuildingZoneThermalState,
  PrecoolingSimulationResult,
  fetchThermalZones,
  stepZoneSimulation,
  simulateZonePrecooling,
  normalizeZoneThermalState
} from '../../services/api';
import { BuildingAsset, SourceMode } from '../../types/twin';
import { SkeletonBlock } from '../common/Skeleton';
import { CaveatNoticePill } from '../common/CaveatNoticePill';
import { useNotify } from '../common/NotificationContext';

const REFERENCE_CORRIDOR_ID = 'urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR';

export interface ThermalComfortHeatmapProps {
  sourceMode?: SourceMode;
  studyAreaId?: string | null;
  timezone?: string | null;
  energyEntities?: BuildingAsset[];
}

interface FacilityConfig {
  facilityId: string;
  primaryZoneId: string;
  name: string;
  floorLabel: string;
  category: string;
  totalAreaSqm: number;
}

const REFERENCE_FACILITIES: FacilityConfig[] = [
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01',
    primaryZoneId: 'ZONE-PHOENIX-RETAIL-01',
    name: 'Phoenix Marketcity Concourse',
    floorLabel: 'Ground Floor Level 1',
    category: 'Commercial Retail',
    totalAreaSqm: 12500
  },
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01',
    primaryZoneId: 'ZONE-SOLITAIRE-OFFICE-01',
    name: 'Solitaire Business Tech Hub',
    floorLabel: 'Corporate Office Level 4',
    category: 'Commercial Enterprise',
    totalAreaSqm: 4500
  },
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-HYATT-01',
    primaryZoneId: 'ZONE-HYATT-BALLROOM-01',
    name: 'Hyatt Regency Convention Center',
    floorLabel: 'Grand Ballroom Level 2',
    category: 'Commercial Hospitality',
    totalAreaSqm: 2800
  }
];

export const ThermalComfortHeatmap: React.FC<ThermalComfortHeatmapProps> = ({
  sourceMode = 'SIMULATION',
  studyAreaId = null,
  timezone = null,
  energyEntities = []
}) => {
  const notify = useNotify();
  const [selectedFacilityIdx, setSelectedFacilityIdx] = useState<number>(0);
  const [zonesStateMap, setZonesStateMap] = useState<Record<string, BuildingZoneThermalState>>({});
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [hoveredZoneId, setHoveredZoneId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isAdvancing, setIsAdvancing] = useState<boolean>(false);
  const [isPrecoolingOpen, setIsPrecoolingOpen] = useState<boolean>(false);
  const [precoolResult, setPrecoolResult] = useState<PrecoolingSimulationResult | null>(null);
  const [isPrecoolLoading, setIsPrecoolLoading] = useState<boolean>(false);
  const [zoneError, setZoneError] = useState<string | null>(null);

  const isReferenceCorridor = !studyAreaId || studyAreaId === REFERENCE_CORRIDOR_ID;
  const isIndiaTimezone = !timezone || timezone === 'Asia/Kolkata';
  const currencyCode = isIndiaTimezone ? 'INR' : 'Currency Units';
  const currencyPrefix = isIndiaTimezone ? '₹' : 'Cost ';
  const tzDisplay = isIndiaTimezone ? 'IST' : (timezone || 'Local Time');

  // Derive facility list from registered DB zones / energy entities, falling back to reference list only on reference corridor
  const facilities: FacilityConfig[] = useMemo(() => {
    const byId = new Map<string, FacilityConfig>();
    if (isReferenceCorridor) {
      for (const rf of REFERENCE_FACILITIES) {
        byId.set(rf.facilityId, rf);
      }
    }
    for (const ent of energyEntities) {
      if (!byId.has(ent.id)) {
        const matchedZone = Object.values(zonesStateMap).find((z) => z.buildingId === ent.id);
        byId.set(ent.id, {
          facilityId: ent.id,
          primaryZoneId: matchedZone?.zoneId || ent.id,
          name: ent.name,
          floorLabel: matchedZone ? `Level ${matchedZone.floorNumber}` : 'Floor Level 1',
          category: ent.category || 'Commercial Facility',
          totalAreaSqm: ent.grossFloorAreaSqMeters || matchedZone?.floorAreaSqm || 0
        });
      }
    }
    for (const z of Object.values(zonesStateMap)) {
      if (!byId.has(z.buildingId)) {
        byId.set(z.buildingId, {
          facilityId: z.buildingId,
          primaryZoneId: z.zoneId,
          name: z.zoneName,
          floorLabel: `Level ${z.floorNumber}`,
          category: 'Thermal Zone',
          totalAreaSqm: z.floorAreaSqm
        });
      }
    }
    return Array.from(byId.values());
  }, [isReferenceCorridor, energyEntities, zonesStateMap]);

  const activeFacility: FacilityConfig | null = facilities[selectedFacilityIdx] || facilities[0] || null;

  // Fetch thermal zone telemetry from API scoped by studyAreaId
  const loadZones = useCallback(async () => {
    setIsLoading(true);
    setZoneError(null);
    try {
      const data = studyAreaId ? await fetchThermalZones(studyAreaId) : await fetchThermalZones();
      const map: Record<string, BuildingZoneThermalState> = {};
      for (const z of data) {
        map[z.zoneId] = z;
      }
      setZonesStateMap(map);
    } catch (err: any) {
      setZoneError(err?.message || 'Unable to load thermal zone telemetry.');
    } finally {
      setIsLoading(false);
    }
  }, [studyAreaId]);

  useEffect(() => {
    setSelectedFacilityIdx(0);
    setZonesStateMap({});
    setSelectedZoneId('');
    setPrecoolResult(null);
    setIsPrecoolingOpen(false);
    loadZones();
  }, [loadZones]);

  // Synchronize selected zone when facility switches
  useEffect(() => {
    setSelectedZoneId(activeFacility?.primaryZoneId || '');
  }, [activeFacility]);

  // Real instrumented DB zones matching active facility (never fabricate synthetic sub-zones)
  const facilityZones = useMemo(() => {
    if (!activeFacility) return [];
    const matched = Object.values(zonesStateMap).filter(
      (z) => z.buildingId === activeFacility.facilityId || z.zoneId === activeFacility.primaryZoneId
    );
    return matched;
  }, [zonesStateMap, activeFacility]);

  const activeZoneState: BuildingZoneThermalState | null = useMemo(() => {
    if (zonesStateMap[selectedZoneId]) {
      return zonesStateMap[selectedZoneId];
    }
    return facilityZones[0] || null;
  }, [zonesStateMap, selectedZoneId, facilityZones]);

  // Advance simulation step by 15m (normalizes backend ThermalState into BuildingZoneThermalState)
  const handleAdvanceStep = async () => {
    if (!activeZoneState) {
      setZoneError('No instrumented thermal zone state is loaded for stepping.');
      return;
    }
    const targetZoneId = activeZoneState.zoneId;
    setIsAdvancing(true);
    setZoneError(null);
    notify.loading('Stepping 2R-2C Thermal Envelope (+15m)', `Integrating ODE state for ${activeZoneState.zoneName}...`, {
      id: 'thermal-step',
    });
    try {
      const updated = await stepZoneSimulation(targetZoneId, {
        dtSeconds: 900.0,
        tempAmbientC: 33.5,
        enableDynamicSetback: true
      });
      setZonesStateMap(prev => {
        const baseline = prev[updated.zoneId] || prev[targetZoneId] || activeZoneState;
        return {
          ...prev,
          [updated.zoneId]: normalizeZoneThermalState(baseline, updated)
        };
      });
      notify.success('Thermal Step Computed', `${activeZoneState.zoneName} stepped forward 15 minutes.`, {
        id: 'thermal-step',
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to advance 2R-2C thermal step.';
      setZoneError(msg);
      notify.error('Thermal Step Failed', msg, { id: 'thermal-step' });
    } finally {
      setIsAdvancing(false);
    }
  };

  // Run 24h pre-cooling simulation
  const handleOpenPrecooling = async () => {
    if (!activeZoneState) {
      setZoneError('No instrumented thermal zone state is loaded for pre-cooling simulation.');
      return;
    }
    const targetZoneId = activeZoneState.zoneId;
    setIsPrecoolingOpen(true);
    setIsPrecoolLoading(true);
    setZoneError(null);
    notify.loading('Computing 24h Pre-Cooling Strategy', `Running RK4 HVAC trajectory for ${activeZoneState.zoneName}...`, {
      id: 'thermal-precool',
    });
    try {
      const res = await simulateZonePrecooling(targetZoneId, {
        targetPrecoolTempC: 22.0,
        precoolStartHour: 2,
        precoolEndHour: 6,
        peakStartHour: 18,
        peakEndHour: 22
      });
      setPrecoolResult(res);
      notify.success('24h Pre-Cooling Profile Ready', `${activeZoneState.zoneName} demand shift curve computed.`, {
        id: 'thermal-precool',
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to execute 24h pre-cooling simulation.';
      setZoneError(msg);
      notify.error('Pre-Cooling Simulation Failed', msg, { id: 'thermal-precool' });
    } finally {
      setIsPrecoolLoading(false);
    }
  };

  // Helper: Temperature color mapper adhering to ASHRAE 55
  const getZoneFillColor = (tempC: number) => {
    if (tempC < 22.0) {
      return { fill: 'rgba(6, 182, 212, 0.20)', stroke: '#06B6D4', label: 'Under-Cooled' };
    } else if (tempC <= 24.5) {
      return { fill: 'rgba(16, 185, 129, 0.25)', stroke: '#10B981', label: 'Optimal Comfort' };
    } else if (tempC <= 26.5) {
      return { fill: 'rgba(245, 158, 11, 0.25)', stroke: '#F59E0B', label: 'Dynamic Setback / Eco Drift' };
    } else {
      return { fill: 'rgba(239, 68, 68, 0.30)', stroke: '#EF4444', label: 'Comfort Violation' };
    }
  };

  return (
    <div className="thermal-card">
      {/* Top Header & Unified Facility Control Bar */}
      <div className="thermal-header" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
          <div className="thermal-title-group">
            <div className="thermal-title-row">
              <Thermometer size={18} color="var(--color-success)" />
              <h2 className="thermal-title">
                Building Thermal Comfort
              </h2>
            </div>
            <p className="thermal-subtitle">
              Lumped-capacitance 2R-2C ETP thermal network, occupancy sensing, and ASHRAE 55 comfort compliance.
            </p>
          </div>

          <CaveatNoticePill
            icon="info"
            label="Details"
            title="Thermal Model & Compliance Details"
            message={`Telemetry: ${sourceMode} | Physics: Lumped-capacitance 2R-2C ETP thermal network | Standard: ASHRAE 55 statutory comfort compliance. Advisory projections only; requires authorized facility BMS dispatch.`}
          />
        </div>

        {/* Unified Facility Selector & Action Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            padding: '8px 12px',
            borderRadius: '8px',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)'
          }}
        >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <Building2 size={15} color="var(--color-text-muted)" />
          <label htmlFor="thermal-facility-select" style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
            Facility:
          </label>
          <select
            id="thermal-facility-select"
            aria-label="Facility"
            value={facilities.length === 0 ? '' : String(selectedFacilityIdx)}
            disabled={facilities.length === 0}
            onChange={(e) => setSelectedFacilityIdx(Number(e.target.value))}
            className="dossier-field-input"
            style={{ width: 'auto', minWidth: '240px', padding: '5px 10px' }}
          >
            {facilities.length === 0 ? (
              <option value="">No thermal facilities registered</option>
            ) : (
              facilities.map((fac, idx) => (
                <option key={fac.facilityId} value={String(idx)}>
                  {fac.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleAdvanceStep}
            disabled={isAdvancing || !activeZoneState}
            className="analytics-action-btn analytics-action-btn-neutral"
            title="Advance 2R-2C simulation by 15 minutes"
          >
            <Play size={12} color="var(--color-success)" className={isAdvancing ? 'animate-spin' : ''} />
            <span>{isAdvancing ? 'Stepping...' : 'Advance (15m)'}</span>
          </button>

          <button
            type="button"
            onClick={handleOpenPrecooling}
            disabled={!activeZoneState}
            className="analytics-action-btn analytics-action-btn-primary"
            title="Simulate 24-hour diurnal pre-cooling strategy"
          >
            <Zap size={12} />
            <span>Pre-Cooling (24h)</span>
          </button>

          <button
            type="button"
            onClick={loadZones}
            disabled={isLoading}
            className="analytics-action-btn analytics-action-btn-neutral"
            title="Refresh thermal telemetry"
            aria-label="Refresh thermal telemetry"
          >
            <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </div>
        </div>
      </div>

      {zoneError && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            padding: '10px 14px',
            marginBottom: '12px',
            borderRadius: '8px',
            background: 'rgba(248, 81, 73, 0.1)',
            border: '1px solid rgba(248, 81, 73, 0.35)',
            color: 'var(--color-danger, #F85149)',
            fontSize: '12px',
            fontWeight: 500
          }}
        >
          <span>{zoneError}</span>
          <button
            type="button"
            onClick={() => setZoneError(null)}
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

      {/* Main Grid: Left Floorplate Heatmap SVG, Right Telemetry & 2R-2C Inspection Card */}
      <div className="thermal-body-grid">
        {/* Floorplate Heatmap Canvas */}
        <div className="thermal-panel-box">
          <div className="thermal-panel-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <Layers size={15} color="var(--color-success)" />
              <span style={{ fontSize: '14px', fontWeight: 600, color: 'var(--color-text)' }}>
                {activeFacility ? activeFacility.name : `Study Area: ${studyAreaId || 'Active Corridor'}`}
              </span>
              {activeFacility && (
                <span className="font-mono" style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
                  ({activeFacility.floorLabel})
                </span>
              )}
            </div>
            <div className="font-mono" style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
              Total Area: {activeFacility ? activeFacility.totalAreaSqm.toLocaleString() : '0'} m²
            </div>
          </div>

          {/* Floorplan Vector SVG Canvas */}
          <div className="thermal-svg-frame">
            <svg
              viewBox="0 0 900 440"
              className="thermal-svg-canvas"
              xmlns="http://www.w3.org/2000/svg"
              role="img"
              aria-label={`${activeFacility ? activeFacility.name : (studyAreaId || 'Corridor')} thermal comfort floorplan`}
            >
              {/* Floorplate Boundary Outline */}
              <rect
                x="20"
                y="20"
                width="860"
                height="400"
                rx="12"
                fill="none"
                stroke="var(--color-border-strong)"
                strokeWidth="2"
                strokeDasharray="6 4"
              />

              {/* Architectural Grid Markers */}
              <line x1="20" y1="210" x2="880" y2="210" stroke="var(--color-border)" strokeWidth="1" strokeDasharray="3 3" />
              <line x1="400" y1="20" x2="400" y2="420" stroke="var(--color-border)" strokeWidth="1" strokeDasharray="3 3" />
              <line x1="650" y1="20" x2="650" y2="420" stroke="var(--color-border)" strokeWidth="1" strokeDasharray="3 3" />

              {/* Instrumented DB Thermal Zones (zero fabricated sub-zones) */}
              {facilityZones.length === 0 ? (
                <g>
                  <rect
                    x="40"
                    y="40"
                    width="820"
                    height="360"
                    rx="10"
                    fill="rgba(148, 163, 184, 0.06)"
                    stroke="var(--color-border-strong)"
                    strokeWidth="1.5"
                    strokeDasharray="6 4"
                  />
                  <text
                    x="450"
                    y="205"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="15"
                    fontWeight="700"
                  >
                    Awaiting Instrumented Thermal Zone Telemetry
                  </text>
                  <text
                    x="450"
                    y="230"
                    textAnchor="middle"
                    fill="var(--color-text-muted)"
                    fontSize="12"
                    fontFamily="var(--font-mono)"
                  >
                    {isLoading
                      ? 'Querying building_thermal_zones registry...'
                      : activeFacility
                        ? `No persisted zone telemetry loaded for ${activeFacility.primaryZoneId}.`
                        : `No instrumented thermal facilities registered for ${studyAreaId || 'this study area'}.`}
                  </text>
                </g>
              ) : (
                facilityZones.map((zone, zIdx) => {
                  const cols = Math.min(2, facilityZones.length);
                  const rowsCount = Math.ceil(facilityZones.length / cols);
                  const padX = 40;
                  const padY = 40;
                  const gap = 24;
                  const cellW = (820 - gap * (cols - 1)) / cols;
                  const cellH = (360 - gap * (rowsCount - 1)) / rowsCount;
                  const colIdx = zIdx % cols;
                  const rowIdx = Math.floor(zIdx / cols);
                  const zx = padX + colIdx * (cellW + gap);
                  const zy = padY + rowIdx * (cellH + gap);

                  const colorConfig = getZoneFillColor(zone.currentTempC);
                  const isSelected = activeZoneState?.zoneId === zone.zoneId;
                  const isHovered = hoveredZoneId === zone.zoneId;
                  const isSetback = zone.hvacMode === 'DYNAMIC_SETBACK';

                  return (
                    <g
                      key={zone.zoneId}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setSelectedZoneId(zone.zoneId)}
                      onMouseEnter={() => setHoveredZoneId(zone.zoneId)}
                      onMouseLeave={() => setHoveredZoneId(null)}
                    >
                      <rect
                        x={zx}
                        y={zy}
                        width={cellW}
                        height={cellH}
                        rx="10"
                        fill={colorConfig.fill}
                        stroke={isSelected ? 'var(--color-primary)' : isHovered ? 'var(--color-text-muted)' : colorConfig.stroke}
                        strokeWidth={isSelected ? 3 : 1.5}
                      />

                      <text
                        x={zx + 20}
                        y={zy + 32}
                        fill="var(--color-text)"
                        fontSize="15"
                        fontWeight="700"
                      >
                        {zone.zoneName}
                      </text>

                      <text
                        x={zx + 20}
                        y={zy + 52}
                        fill="var(--color-text-muted)"
                        fontSize="12"
                        fontFamily="var(--font-mono)"
                      >
                        {zone.zoneId} | Floor {zone.floorNumber} | {zone.floorAreaSqm.toLocaleString()} m²
                      </text>

                      <text
                        x={zx + 20}
                        y={zy + 116}
                        fill={colorConfig.stroke}
                        fontSize="24"
                        fontWeight="700"
                        fontFamily="var(--font-mono)"
                      >
                        {zone.currentTempC.toFixed(1)}°C
                      </text>

                      <text
                        x={zx + 150}
                        y={zy + 112}
                        fill="var(--color-text-muted)"
                        fontSize="12"
                        fontFamily="var(--font-mono)"
                      >
                        Envelope: {zone.envelopeTempC.toFixed(1)}°C | Setpoint: {zone.nominalSetpointC.toFixed(1)}°C
                      </text>

                      <g>
                        <rect
                          x={zx + 20}
                          y={zy + 140}
                          width={isSetback ? 150 : 120}
                          height="24"
                          rx="4"
                          fill={isSetback ? 'rgba(245, 158, 11, 0.16)' : 'rgba(16, 185, 129, 0.16)'}
                          stroke={isSetback ? '#F59E0B' : '#10B981'}
                          strokeWidth="1"
                        />
                        <text
                          x={zx + 30}
                          y={zy + 156}
                          fill={isSetback ? 'var(--color-warning)' : 'var(--color-success)'}
                          fontSize="11"
                          fontWeight="700"
                          fontFamily="var(--font-mono)"
                        >
                          {isSetback ? 'SETBACK (+2.5°C)' : zone.hvacMode === 'COMFORT' ? 'COMFORT MODE' : zone.hvacMode}
                        </text>
                      </g>

                      {facilityZones.length === 1 && (
                        <text
                          x={zx + 20}
                          y={zy + 198}
                          fill="var(--color-text-muted)"
                          fontSize="11.5"
                          fontFamily="var(--font-mono)"
                        >
                          Instrumented 2R-2C Zone (No synthetic sub-zones extrapolated)
                        </text>
                      )}

                      <rect
                        x={zx + 20}
                        y={zy + cellH - 44}
                        width="110"
                        height="26"
                        rx="4"
                        fill="var(--color-surface)"
                        stroke="var(--color-border-strong)"
                        strokeWidth="1"
                      />
                      <text
                        x={zx + 75}
                        y={zy + cellH - 27}
                        textAnchor="middle"
                        fill="var(--color-text)"
                        fontSize="11.5"
                        fontWeight="600"
                        fontFamily="var(--font-mono)"
                      >
                        {zone.occupantCount} pax
                      </text>

                      <text
                        x={zx + cellW - 20}
                        y={zy + cellH - 27}
                        textAnchor="end"
                        fill={zone.co2Ppm > 1000 ? 'var(--color-danger)' : 'var(--color-text-secondary)'}
                        fontSize="12"
                        fontWeight="600"
                        fontFamily="var(--font-mono)"
                      >
                        {zone.co2Ppm.toFixed(0)} ppm CO2
                      </text>
                    </g>
                  );
                })
              )}
            </svg>
          </div>

          {/* Comfort Legend Bar */}
          <div className="thermal-legend-bar">
            <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>
              Comfort Legend:
            </span>
            <div className="thermal-legend-items">
              <div className="thermal-legend-item">
                <span className="thermal-legend-dot" style={{ backgroundColor: '#06B6D4' }} />
                <span>Cold Drift (&lt;22.0°C)</span>
              </div>
              <div className="thermal-legend-item">
                <span className="thermal-legend-dot" style={{ backgroundColor: '#10B981' }} />
                <span>Optimal Comfort (22.0°C - 24.5°C)</span>
              </div>
              <div className="thermal-legend-item">
                <span className="thermal-legend-dot" style={{ backgroundColor: '#F59E0B' }} />
                <span>Dynamic Setback (24.5°C - 26.5°C)</span>
              </div>
              <div className="thermal-legend-item">
                <span className="thermal-legend-dot" style={{ backgroundColor: '#EF4444' }} />
                <span>Discomfort Violation (&gt;26.5°C)</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Zone Inspection & 2R-2C Physics Drawer */}
        <div className="thermal-sidebar">
          {/* Card: Instantaneous Zone Telemetry */}
          <div className="thermal-panel-box">
            <div className="thermal-panel-head" style={{ marginBottom: '4px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Activity size={15} color="var(--color-success)" />
                <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--color-text)' }}>
                  Zone Telemetry
                </h3>
              </div>
              <span
                className={`provenance-badge ${
                  activeZoneState === null
                    ? 'badge-invalid'
                    : activeZoneState.ashrae55Compliant
                      ? 'badge-live'
                      : 'badge-invalid'
                }`}
                style={{ height: '24px', minHeight: '24px', display: 'inline-flex', alignItems: 'center', padding: '0 9px', lineHeight: 1 }}
              >
                {activeZoneState === null
                  ? 'AWAITING TELEMETRY'
                  : activeZoneState.ashrae55Compliant
                    ? 'ASHRAE 55 COMPLIANT'
                    : 'COMFORT VIOLATION'}
              </span>
            </div>

            {/* Temperature Metrics */}
            <div className="thermal-stat-grid">
              <div className="thermal-stat-tile">
                <div className="thermal-stat-label">
                  <Thermometer size={13} color="var(--color-info)" />
                  <span>Indoor Air (T_in)</span>
                </div>
                <div className="thermal-stat-value">
                  {activeZoneState ? `${activeZoneState.currentTempC.toFixed(1)}°C` : '--°C'}
                </div>
                <div className="thermal-stat-sub">Air Node State</div>
              </div>

              <div className="thermal-stat-tile">
                <div className="thermal-stat-label">
                  <Building2 size={13} color="var(--color-warning)" />
                  <span>Envelope (T_env)</span>
                </div>
                <div className="thermal-stat-value">
                  {activeZoneState ? `${activeZoneState.envelopeTempC.toFixed(1)}°C` : '--°C'}
                </div>
                <div className="thermal-stat-sub">Concrete Thermal Mass</div>
              </div>
            </div>

            {/* Occupancy and Air Quality */}
            <div className="thermal-detail-block">
              <div className="thermal-detail-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Users size={13} color="var(--color-primary)" />
                  Occupants Count:
                </span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                  {activeZoneState ? `${activeZoneState.occupantCount} pax` : '-- pax'}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Occupancy Density:</span>
                <span className="font-mono" style={{ color: 'var(--color-text)' }}>
                  {activeZoneState ? `${activeZoneState.occupancyDensityPaxSqm.toFixed(3)} pax/m²` : '-- pax/m²'}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Wind size={13} color="var(--color-info)" />
                  NDIR CO2 Sensor:
                </span>
                <span
                  className="font-mono"
                  style={{
                    fontWeight: 700,
                    color:
                      activeZoneState === null
                        ? 'var(--color-text-muted)'
                        : activeZoneState.co2Ppm > 1000
                          ? 'var(--color-danger)'
                          : 'var(--color-success)'
                  }}
                >
                  {activeZoneState ? `${activeZoneState.co2Ppm.toFixed(0)} ppm` : '-- ppm'}
                </span>
              </div>
            </div>

            {/* Operating Mode and Setback Status */}
            <div className="thermal-detail-block">
              <div className="thermal-detail-row">
                <span>HVAC Control Mode:</span>
                <span
                  className="font-mono"
                  style={{
                    height: '24px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '0 9px',
                    lineHeight: 1,
                    boxSizing: 'border-box',
                    fontSize: '11px',
                    fontWeight: 700,
                    borderRadius: '4px',
                    background: 'var(--color-surface-subtle)',
                    border: '1px solid var(--color-border-strong)',
                    color: 'var(--color-warning)'
                  }}
                >
                  {activeZoneState ? activeZoneState.hvacMode : 'AWAITING'}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Target Comfort Setpoint:</span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                  {activeZoneState ? `${activeZoneState.nominalSetpointC.toFixed(1)}°C` : '--°C'}
                </span>
              </div>

              {activeZoneState?.hvacMode === 'DYNAMIC_SETBACK' && (
                <div className="thermal-setback-callout">
                  <Leaf size={15} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <div>
                    <div style={{ fontWeight: 700 }}>Dynamic Setback Active (+2.5°C):</div>
                    <div style={{ fontSize: '11px', marginTop: '2px', color: 'var(--color-text-secondary)' }}>
                      Density &lt; 0.10 pax/m² triggered setback. Chiller throttled, reducing peak electrical load.
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Chiller Demand & Power Metrics */}
            <div className="thermal-detail-block">
              <div className="thermal-detail-row">
                <span>Thermal Cooling Demand:</span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                  {activeZoneState ? `${activeZoneState.coolingKwTh.toFixed(1)} kW_th` : '-- kW_th'}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Zap size={13} color="var(--color-warning)" />
                  Chiller Electrical Power:
                </span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-warning)' }}>
                  {activeZoneState ? `${activeZoneState.chillerElectricalKw.toFixed(1)} kW` : '-- kW'}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Chiller COP:</span>
                <span className="font-mono" style={{ color: 'var(--color-text)' }}>
                  {activeZoneState ? activeZoneState.chillerCoolingCop : '--'}
                </span>
              </div>
            </div>
          </div>

          {/* Card: 2R-2C Lumped Physical Parameters */}
          <div className="thermal-panel-box">
            <div className="thermal-panel-head" style={{ marginBottom: '2px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '13px', color: 'var(--color-text)' }}>
                <Building2 size={15} color="var(--color-primary)" />
                <span>2R-2C Equivalent Parameters</span>
              </div>
            </div>

            <div className="thermal-param-grid">
              <div className="thermal-param-cell">
                <div className="thermal-param-name">C_in (Air Vol)</div>
                <div className="thermal-param-val">
                  {activeZoneState ? `${activeZoneState.thermalCapacitanceCin.toLocaleString()} kJ/°C` : '-- kJ/°C'}
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">C_env (Envelope)</div>
                <div className="thermal-param-val">
                  {activeZoneState ? `${activeZoneState.thermalCapacitanceCenv.toLocaleString()} kJ/°C` : '-- kJ/°C'}
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">R1 (Infiltration)</div>
                <div className="thermal-param-val">
                  {activeZoneState ? `${activeZoneState.thermalResistanceR1} °C/kW` : '-- °C/kW'}
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">R2 (Envelope)</div>
                <div className="thermal-param-val">
                  {activeZoneState ? `${activeZoneState.thermalResistanceR2} °C/kW` : '-- °C/kW'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Non-Actuation Governance Disclaimer Banner */}
      <div className="thermal-footer-banner">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <CheckCircle2 size={15} color="var(--color-success)" style={{ flexShrink: 0 }} />
          <span>
            Advisory Only (Non-Actuating). Thermostat setbacks and pre-cooling schedules are simulation projections requiring authorized facility BMS dispatch.
          </span>
        </div>
        <div className="font-mono" style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>
          ODE Solver: RK4 (Adaptive 60s Sub-Step)
        </div>
      </div>

      {/* 24-Hour Diurnal Pre-cooling Modal Overlay */}
      {isPrecoolingOpen && (
        <div className="thermal-modal-backdrop" role="dialog" aria-modal="true" aria-label="24-Hour Diurnal Pre-Cooling Strategy Simulation">
          <div className="thermal-modal-dialog">
            <div className="thermal-panel-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Zap size={18} color="var(--color-primary)" />
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: 'var(--color-text)' }}>
                  24-Hour Diurnal Pre-Cooling Strategy Simulation
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsPrecoolingOpen(false)}
                className="btn btn-secondary btn-sm"
                aria-label="Close Pre-Cooling Modal"
              >
                <X size={15} />
              </button>
            </div>

            {isPrecoolLoading ? (
              <div
                role="status"
                aria-live="polite"
                aria-busy="true"
                aria-label="Computing 24-hour pre-cooling comparison"
                style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
              >
                <div className="thermal-kpi-strip">
                  {['Cost Savings', 'Peak Demand Shaved', 'Pre-Cooling Total Cost'].map((label) => (
                    <div key={label} className="thermal-stat-tile">
                      <div className="thermal-stat-label">{label}:</div>
                      <div style={{ margin: '4px 0' }}>
                        <SkeletonBlock width="84px" height="20px" radius="4px" />
                      </div>
                      <SkeletonBlock width="104px" height="12px" radius="4px" />
                    </div>
                  ))}
                </div>
                <SkeletonBlock height="180px" radius="8px" />
              </div>
            ) : precoolResult ? (
              <div>
                {/* Quantified Savings Metric Badges */}
                <div className="thermal-kpi-strip">
                  <div className="thermal-stat-tile">
                    <div className="thermal-stat-label">Cost Savings ({currencyCode}):</div>
                    <div className="thermal-stat-value" style={{ color: 'var(--color-success)' }}>
                      {currencyPrefix}{precoolResult.costSavingsInr.toFixed(2)}
                    </div>
                    <div className="thermal-stat-sub" style={{ color: 'var(--color-success)' }}>
                      +{precoolResult.costSavingsPct.toFixed(1)}% vs Baseline
                    </div>
                  </div>

                  <div className="thermal-stat-tile">
                    <div className="thermal-stat-label">Peak Demand Shaved:</div>
                    <div className="thermal-stat-value" style={{ color: 'var(--color-primary)' }}>
                      {precoolResult.peakDemandReductionKw.toFixed(1)} kW
                    </div>
                    <div className="thermal-stat-sub" style={{ color: 'var(--color-primary)' }}>
                      -{precoolResult.peakDemandReductionPct.toFixed(1)}% Evening Peak
                    </div>
                  </div>

                  <div className="thermal-stat-tile">
                    <div className="thermal-stat-label">Pre-Cooling Total Cost:</div>
                    <div className="thermal-stat-value">
                      {currencyPrefix}{precoolResult.precoolingTotalCostInr.toFixed(2)}
                    </div>
                    <div className="thermal-stat-sub">
                      Baseline: {currencyPrefix}{precoolResult.baselineTotalCostInr.toFixed(2)}
                    </div>
                  </div>

                  <div className="thermal-stat-tile">
                    <div className="thermal-stat-label">ASHRAE 55 Violations:</div>
                    <div className="thermal-stat-value" style={{ color: 'var(--color-success)' }}>
                      {precoolResult.ashrae55ViolationsPrecooling} Violations
                    </div>
                    <div className="thermal-stat-sub" style={{ color: 'var(--color-success)' }}>
                      Comfort Envelope Check
                    </div>
                  </div>
                </div>

                {/* Strategy Narrative */}
                <div className="thermal-mechanism-note">
                  <div style={{ fontWeight: 700, color: 'var(--color-primary)' }}>Physics Pre-Cooling Mechanism:</div>
                  <p style={{ margin: '4px 0 0' }}>
                    Between 02:00 and 06:00 {tzDisplay} (off-peak tariff window), chillers pull envelope structural mass down to 22.0°C.
                    During peak tariff hours (18:00 to 22:00 {tzDisplay}), chilled structural thermal mass absorbs internal heat gains,
                    allowing chillers to throttle within ASHRAE 55 comfort bounds (25.0°C max).
                  </p>
                </div>

                {/* Hourly Diurnal Timeline Table */}
                <div className="thermal-table-scroll">
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>Hour</th>
                        <th>T_amb</th>
                        <th>Occupants</th>
                        <th>Mode</th>
                        <th>T_indoor</th>
                        <th>T_envelope</th>
                        <th>Chiller kW</th>
                        <th>Tariff</th>
                        <th>Hourly Cost</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {precoolResult.precoolingProfile.map((item) => (
                        <tr key={item.hour}>
                          <td style={{ fontWeight: 700 }}>{item.timestamp}</td>
                          <td>{item.tempAmbientC.toFixed(1)}°C</td>
                          <td>{item.occupantCount}</td>
                          <td style={{ color: 'var(--color-warning)' }}>{item.hvacMode}</td>
                          <td style={{ color: 'var(--color-info)' }}>{item.tempIndoorC.toFixed(1)}°C</td>
                          <td style={{ color: 'var(--color-warning)' }}>{item.tempEnvelopeC.toFixed(1)}°C</td>
                          <td>{item.chillerElectricalKw.toFixed(1)} kW</td>
                          <td>₹{item.electricityTariffInrKwh.toFixed(2)}</td>
                          <td style={{ color: 'var(--color-success)', fontWeight: 700 }}>₹{item.hourlyCostInr.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '14px' }}>
                  <button
                    type="button"
                    onClick={() => setIsPrecoolingOpen(false)}
                    className="btn btn-secondary btn-sm"
                  >
                    Close Analysis
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ padding: '28px', textAlign: 'center', fontSize: '12px', color: 'var(--color-text-muted)' }}>
                <AlertTriangle size={22} color="var(--color-warning)" style={{ margin: '0 auto 8px', display: 'block' }} />
                No simulation results returned.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
