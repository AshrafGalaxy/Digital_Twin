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
import { SourceMode } from '../../types/twin';

export interface ThermalComfortHeatmapProps {
  sourceMode?: SourceMode;
}

interface FacilityConfig {
  facilityId: string;
  primaryZoneId: string;
  name: string;
  floorLabel: string;
  category: string;
  totalAreaSqm: number;
  subZones: Array<{
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    isPrimary: boolean;
    areaSqm: number;
    nominalOccupants: number;
  }>;
}

const FACILITIES: FacilityConfig[] = [
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01',
    primaryZoneId: 'ZONE-PHOENIX-RETAIL-01',
    name: 'Phoenix Marketcity Concourse',
    floorLabel: 'Ground Floor Level 1',
    category: 'Commercial Retail',
    totalAreaSqm: 12500,
    subZones: [
      { id: 'ZONE-PHOENIX-RETAIL-01', name: 'Retail Concourse (Main)', x: 40, y: 40, width: 340, height: 260, isPrimary: true, areaSqm: 6500, nominalOccupants: 450 },
      { id: 'ZONE-PHOENIX-NORTH-WING', name: 'North Fashion Arcade', x: 410, y: 40, width: 230, height: 160, isPrimary: false, areaSqm: 2200, nominalOccupants: 110 },
      { id: 'ZONE-PHOENIX-SOUTH-WING', name: 'South Department Wing', x: 410, y: 220, width: 230, height: 180, isPrimary: false, areaSqm: 2400, nominalOccupants: 140 },
      { id: 'ZONE-PHOENIX-ATRIUM', name: 'Central Sky Atrium', x: 660, y: 40, width: 200, height: 160, isPrimary: false, areaSqm: 1400, nominalOccupants: 80 },
      { id: 'ZONE-PHOENIX-FOOD-COURT', name: 'Gourmet Food Plaza', x: 660, y: 220, width: 200, height: 180, isPrimary: false, areaSqm: 1800, nominalOccupants: 190 }
    ]
  },
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01',
    primaryZoneId: 'ZONE-SOLITAIRE-OFFICE-01',
    name: 'Solitaire Business Tech Hub',
    floorLabel: 'Corporate Office Level 4',
    category: 'Commercial Enterprise',
    totalAreaSqm: 4500,
    subZones: [
      { id: 'ZONE-SOLITAIRE-OFFICE-01', name: 'Open Workspace (Main)', x: 40, y: 40, width: 360, height: 280, isPrimary: true, areaSqm: 2500, nominalOccupants: 320 },
      { id: 'ZONE-SOLITAIRE-CONF', name: 'Conference & Boardrooms', x: 430, y: 40, width: 220, height: 170, isPrimary: false, areaSqm: 800, nominalOccupants: 45 },
      { id: 'ZONE-SOLITAIRE-LABS', name: 'Software Engineering Lab', x: 430, y: 230, width: 220, height: 170, isPrimary: false, areaSqm: 900, nominalOccupants: 85 },
      { id: 'ZONE-SOLITAIRE-SERVER', name: 'Telecom Server Room', x: 670, y: 40, width: 190, height: 170, isPrimary: false, areaSqm: 300, nominalOccupants: 2 },
      { id: 'ZONE-SOLITAIRE-CAFE', name: 'Executive Lounge & Pantry', x: 670, y: 230, width: 190, height: 170, isPrimary: false, areaSqm: 500, nominalOccupants: 30 }
    ]
  },
  {
    facilityId: 'urn:ngsi-ld:Building:PUNE:BLD-HYATT-01',
    primaryZoneId: 'ZONE-HYATT-BALLROOM-01',
    name: 'Hyatt Regency Convention Center',
    floorLabel: 'Grand Ballroom Level 2',
    category: 'Commercial Hospitality',
    totalAreaSqm: 2800,
    subZones: [
      { id: 'ZONE-HYATT-BALLROOM-01', name: 'Grand Ballroom (Main)', x: 40, y: 40, width: 380, height: 280, isPrimary: true, areaSqm: 1600, nominalOccupants: 120 },
      { id: 'ZONE-HYATT-FOYER', name: 'Prefunction Reception Foyer', x: 450, y: 40, width: 220, height: 170, isPrimary: false, areaSqm: 600, nominalOccupants: 40 },
      { id: 'ZONE-HYATT-BANQUET', name: 'Banquet Catering Hall', x: 450, y: 230, width: 220, height: 170, isPrimary: false, areaSqm: 400, nominalOccupants: 25 },
      { id: 'ZONE-HYATT-VIP', name: 'VIP Presidential Suite', x: 690, y: 40, width: 170, height: 170, isPrimary: false, areaSqm: 200, nominalOccupants: 8 },
      { id: 'ZONE-HYATT-SALON', name: 'Breakout Salon Studio', x: 690, y: 230, width: 170, height: 170, isPrimary: false, areaSqm: 300, nominalOccupants: 15 }
    ]
  }
];

export const ThermalComfortHeatmap: React.FC<ThermalComfortHeatmapProps> = ({
  sourceMode = 'SIMULATION'
}) => {
  const [selectedFacilityIdx, setSelectedFacilityIdx] = useState<number>(0);
  const [zonesStateMap, setZonesStateMap] = useState<Record<string, BuildingZoneThermalState>>({});
  const [selectedZoneId, setSelectedZoneId] = useState<string>('ZONE-PHOENIX-RETAIL-01');
  const [hoveredZoneId, setHoveredZoneId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isAdvancing, setIsAdvancing] = useState<boolean>(false);
  const [isPrecoolingOpen, setIsPrecoolingOpen] = useState<boolean>(false);
  const [precoolResult, setPrecoolResult] = useState<PrecoolingSimulationResult | null>(null);
  const [isPrecoolLoading, setIsPrecoolLoading] = useState<boolean>(false);
  const [zoneError, setZoneError] = useState<string | null>(null);

  const activeFacility = FACILITIES[selectedFacilityIdx];

  // Fetch thermal zone telemetry from API
  const loadZones = useCallback(async () => {
    setIsLoading(true);
    setZoneError(null);
    try {
      const data = await fetchThermalZones();
      const map: Record<string, BuildingZoneThermalState> = {};
      for (const z of data) {
        map[z.zoneId] = z;
      }
      setZonesStateMap(map);
    } catch (err: any) {
      setZoneError(err?.message || 'Unable to load thermal zone telemetry; displaying baseline model parameters.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadZones();
  }, [loadZones]);

  // Synchronize selected zone when facility switches
  useEffect(() => {
    setSelectedZoneId(activeFacility.primaryZoneId);
  }, [activeFacility]);

  // Get active selected zone state (or derived fallback)
  const activeZoneState: BuildingZoneThermalState = useMemo(() => {
    if (zonesStateMap[selectedZoneId]) {
      return zonesStateMap[selectedZoneId];
    }
    // Fallback baseline state
    return {
      zoneId: selectedZoneId,
      buildingId: activeFacility.facilityId,
      zoneName: activeFacility.name,
      floorNumber: 1,
      floorAreaSqm: activeFacility.totalAreaSqm,
      thermalCapacitanceCin: 150000.0,
      thermalCapacitanceCenv: 850000.0,
      thermalResistanceR1: 0.008,
      thermalResistanceR2: 0.003,
      chillerCoolingCop: 4.2,
      nominalSetpointC: 24.0,
      occupantCount: 350,
      co2Ppm: 650.0,
      occupancyDensityPaxSqm: 0.045,
      hvacMode: 'DYNAMIC_SETBACK',
      currentTempC: 24.8,
      envelopeTempC: 25.1,
      coolingKwTh: 180.0,
      chillerElectricalKw: 42.86,
      ashrae55Compliant: true,
      sourceMode: sourceMode
    };
  }, [zonesStateMap, selectedZoneId, activeFacility, sourceMode]);

  // Advance simulation step by 15m (normalizes backend ThermalState into BuildingZoneThermalState)
  const handleAdvanceStep = async () => {
    const targetZoneId = zonesStateMap[selectedZoneId] ? selectedZoneId : activeFacility.primaryZoneId;
    setIsAdvancing(true);
    setZoneError(null);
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
    } catch (err: any) {
      setZoneError(err?.message || 'Failed to advance 2R-2C thermal step.');
    } finally {
      setIsAdvancing(false);
    }
  };

  // Run 24h pre-cooling simulation
  const handleOpenPrecooling = async () => {
    const targetZoneId = zonesStateMap[selectedZoneId] ? selectedZoneId : activeFacility.primaryZoneId;
    setIsPrecoolingOpen(true);
    setIsPrecoolLoading(true);
    setZoneError(null);
    try {
      const res = await simulateZonePrecooling(targetZoneId, {
        targetPrecoolTempC: 22.0,
        precoolStartHour: 2,
        precoolEndHour: 6,
        peakStartHour: 18,
        peakEndHour: 22
      });
      setPrecoolResult(res);
    } catch (err: any) {
      setZoneError(err?.message || 'Failed to execute 24h pre-cooling simulation.');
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

  // Helper: Get state for sub-zone (either from API or simulated sub-fraction)
  const getSubZoneMetrics = (subId: string, isPrimary: boolean, nominalOcc: number, area: number) => {
    if (isPrimary && zonesStateMap[subId]) {
      const s = zonesStateMap[subId];
      return {
        tempC: s.currentTempC,
        occupants: s.occupantCount,
        density: s.occupancyDensityPaxSqm,
        co2: s.co2Ppm,
        mode: s.hvacMode,
        compliant: s.ashrae55Compliant
      };
    }
    // Sub-zone approximation linked to primary zone state
    const baseTemp = activeZoneState.currentTempC;
    // slight variation across floorplate
    const offset = (subId.charCodeAt(subId.length - 1) % 5 - 2) * 0.25;
    const tempC = Math.round((baseTemp + offset) * 10) / 10;
    const density = Math.round((nominalOcc / area) * 1000) / 1000;
    const co2 = Math.round(420 + Math.min(900, nominalOcc * 2.2));
    const mode = density < 0.10 ? 'DYNAMIC_SETBACK' : 'COMFORT';
    const compliant = tempC >= 23.0 && tempC <= 25.0;

    return { tempC, occupants: nominalOcc, density, co2, mode, compliant };
  };

  return (
    <div className="thermal-card">
      {/* Top Header & Facility Selector */}
      <div className="thermal-header">
        <div className="thermal-title-group">
          <div className="thermal-title-row">
            <Thermometer size={18} color="var(--color-success)" />
            <h2 className="thermal-title">
              Facility Thermal Comfort &amp; Dynamic Setback Heatmap
            </h2>
            <span className="provenance-badge badge-simulation">
              {sourceMode}
            </span>
          </div>
          <p className="thermal-subtitle">
            Lumped-capacitance 2R-2C ETP thermal network, occupancy sensing, and ASHRAE 55 statutory comfort compliance.
          </p>
        </div>

        {/* Facility Selector Buttons */}
        <div className="thermal-facility-tabs">
          <Building2 size={15} color="var(--color-text-muted)" style={{ marginLeft: '4px' }} />
          {FACILITIES.map((fac, idx) => (
            <button
              key={fac.facilityId}
              type="button"
              onClick={() => setSelectedFacilityIdx(idx)}
              className={`preset-pill-btn ${selectedFacilityIdx === idx ? 'active' : ''}`}
            >
              {fac.name.split(' ')[0]}
            </button>
          ))}
        </div>

        {/* Action Controls */}
        <div className="thermal-actions">
          <button
            type="button"
            onClick={handleAdvanceStep}
            disabled={isAdvancing}
            className="btn btn-secondary btn-sm"
            title="Advance 2R-2C simulation by 15 minutes"
          >
            <Play size={13} color="var(--color-success)" className={isAdvancing ? 'animate-spin' : ''} />
            <span>{isAdvancing ? 'Stepping...' : 'Advance (15m)'}</span>
          </button>

          <button
            type="button"
            onClick={handleOpenPrecooling}
            className="btn btn-primary btn-sm"
            title="Simulate 24-hour diurnal pre-cooling strategy"
          >
            <Zap size={13} />
            <span>Pre-Cooling (24h)</span>
          </button>

          <button
            type="button"
            onClick={loadZones}
            disabled={isLoading}
            className="btn btn-secondary btn-sm"
            title="Refresh thermal telemetry"
            aria-label="Refresh thermal telemetry"
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
          </button>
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
                {activeFacility.name}
              </span>
              <span className="font-mono" style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
                ({activeFacility.floorLabel})
              </span>
            </div>
            <div className="font-mono" style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
              Total Area: {activeFacility.totalAreaSqm.toLocaleString()} m²
            </div>
          </div>

          {/* Floorplan Vector SVG Canvas */}
          <div className="thermal-svg-frame">
            <svg
              viewBox="0 0 900 440"
              className="thermal-svg-canvas"
              xmlns="http://www.w3.org/2000/svg"
              role="img"
              aria-label={`${activeFacility.name} thermal comfort floorplan`}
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

              {/* Sub-Zone Polygons */}
              {activeFacility.subZones.map((sub) => {
                const metrics = getSubZoneMetrics(sub.id, sub.isPrimary, sub.nominalOccupants, sub.areaSqm);
                const colorConfig = getZoneFillColor(metrics.tempC);
                const isSelected = selectedZoneId === sub.id;
                const isHovered = hoveredZoneId === sub.id;
                const isSetback = metrics.mode === 'DYNAMIC_SETBACK';
                const shortName =
                  sub.width <= 190 && sub.name.length > 22
                    ? `${sub.name.slice(0, 20)}...`
                    : sub.name;

                return (
                  <g
                    key={sub.id}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedZoneId(sub.id)}
                    onMouseEnter={() => setHoveredZoneId(sub.id)}
                    onMouseLeave={() => setHoveredZoneId(null)}
                  >
                    {/* Zone Boundary Polygon */}
                    <rect
                      x={sub.x}
                      y={sub.y}
                      width={sub.width}
                      height={sub.height}
                      rx="8"
                      fill={colorConfig.fill}
                      stroke={isSelected ? 'var(--color-primary)' : isHovered ? 'var(--color-text-muted)' : colorConfig.stroke}
                      strokeWidth={isSelected ? 3 : 1.5}
                    />

                    {/* Row 1: Zone Name & Floor Area */}
                    <text
                      x={sub.x + 14}
                      y={sub.y + 24}
                      fill="var(--color-text)"
                      fontSize="12.5"
                      fontWeight="700"
                    >
                      {shortName}
                    </text>

                    <text
                      x={sub.x + 14}
                      y={sub.y + 41}
                      fill="var(--color-text-muted)"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                    >
                      {sub.areaSqm.toLocaleString()} m²
                    </text>

                    {/* Row 2: Indoor Temperature Readout */}
                    <text
                      x={sub.x + 14}
                      y={sub.y + 76}
                      fill={colorConfig.stroke}
                      fontSize="24"
                      fontWeight="700"
                      fontFamily="var(--font-mono)"
                    >
                      {metrics.tempC.toFixed(1)}°C
                    </text>

                    {/* Row 3: Compact Setback / Comfort Badge */}
                    <g>
                      <rect
                        x={sub.x + 14}
                        y={sub.y + 88}
                        width={isSetback ? 116 : 102}
                        height="20"
                        rx="4"
                        fill={isSetback ? 'rgba(245, 158, 11, 0.16)' : 'rgba(16, 185, 129, 0.16)'}
                        stroke={isSetback ? '#F59E0B' : '#10B981'}
                        strokeWidth="1"
                      />
                      <text
                        x={sub.x + 21}
                        y={sub.y + 102}
                        fill={isSetback ? 'var(--color-warning)' : 'var(--color-success)'}
                        fontSize="10"
                        fontWeight="700"
                        fontFamily="var(--font-mono)"
                      >
                        {isSetback ? 'SETBACK (+2.5°C)' : 'COMFORT MODE'}
                      </text>
                    </g>

                    {/* Row 4: Occupancy Pill & Right-Aligned CO2 Tag */}
                    <rect
                      x={sub.x + 14}
                      y={sub.y + sub.height - 34}
                      width="78"
                      height="22"
                      rx="4"
                      fill="var(--color-surface)"
                      stroke="var(--color-border-strong)"
                      strokeWidth="1"
                    />
                    <text
                      x={sub.x + 53}
                      y={sub.y + sub.height - 19}
                      textAnchor="middle"
                      fill="var(--color-text)"
                      fontSize="10.5"
                      fontWeight="600"
                      fontFamily="var(--font-mono)"
                    >
                      {metrics.occupants} pax
                    </text>

                    <text
                      x={sub.x + sub.width - 14}
                      y={sub.y + sub.height - 19}
                      textAnchor="end"
                      fill={metrics.co2 > 1000 ? 'var(--color-danger)' : 'var(--color-text-secondary)'}
                      fontSize="10.5"
                      fontWeight="600"
                      fontFamily="var(--font-mono)"
                    >
                      {metrics.co2} ppm
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* ASHRAE 55 Color Legend Bar */}
          <div className="thermal-legend-bar">
            <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>
              ASHRAE 55 Comfort Envelope Legend:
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
                  activeZoneState.ashrae55Compliant ? 'badge-live' : 'badge-invalid'
                }`}
              >
                {activeZoneState.ashrae55Compliant ? 'ASHRAE 55 COMPLIANT' : 'COMFORT VIOLATION'}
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
                  {activeZoneState.currentTempC.toFixed(1)}°C
                </div>
                <div className="thermal-stat-sub">Air Node State</div>
              </div>

              <div className="thermal-stat-tile">
                <div className="thermal-stat-label">
                  <Building2 size={13} color="var(--color-warning)" />
                  <span>Envelope (T_env)</span>
                </div>
                <div className="thermal-stat-value">
                  {activeZoneState.envelopeTempC.toFixed(1)}°C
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
                  {activeZoneState.occupantCount} pax
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Occupancy Density:</span>
                <span className="font-mono" style={{ color: 'var(--color-text)' }}>
                  {activeZoneState.occupancyDensityPaxSqm.toFixed(3)} pax/m²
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
                    color: activeZoneState.co2Ppm > 1000 ? 'var(--color-danger)' : 'var(--color-success)'
                  }}
                >
                  {activeZoneState.co2Ppm.toFixed(0)} ppm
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
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '4px',
                    background: 'var(--color-surface-subtle)',
                    border: '1px solid var(--color-border-strong)',
                    color: 'var(--color-warning)'
                  }}
                >
                  {activeZoneState.hvacMode}
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Target Comfort Setpoint:</span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                  {activeZoneState.nominalSetpointC.toFixed(1)}°C
                </span>
              </div>

              {activeZoneState.hvacMode === 'DYNAMIC_SETBACK' && (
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
                  {activeZoneState.coolingKwTh.toFixed(1)} kW_th
                </span>
              </div>

              <div className="thermal-detail-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Zap size={13} color="var(--color-warning)" />
                  Chiller Electrical Power:
                </span>
                <span className="font-mono" style={{ fontWeight: 700, color: 'var(--color-warning)' }}>
                  {activeZoneState.chillerElectricalKw.toFixed(1)} kW
                </span>
              </div>

              <div className="thermal-detail-row">
                <span>Chiller COP:</span>
                <span className="font-mono" style={{ color: 'var(--color-text)' }}>
                  {activeZoneState.chillerCoolingCop}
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
                  {activeZoneState.thermalCapacitanceCin.toLocaleString()} kJ/°C
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">C_env (Envelope)</div>
                <div className="thermal-param-val">
                  {activeZoneState.thermalCapacitanceCenv.toLocaleString()} kJ/°C
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">R1 (Infiltration)</div>
                <div className="thermal-param-val">
                  {activeZoneState.thermalResistanceR1} °C/kW
                </div>
              </div>

              <div className="thermal-param-cell">
                <div className="thermal-param-name">R2 (Envelope)</div>
                <div className="thermal-param-val">
                  {activeZoneState.thermalResistanceR2} °C/kW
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
              <div style={{ padding: '48px 16px', textAlign: 'center', color: 'var(--color-text-secondary)' }}>
                <RefreshCw size={28} color="var(--color-primary)" className="animate-spin" style={{ margin: '0 auto 10px', display: 'block' }} />
                <p style={{ margin: 0, fontSize: '13px' }}>Computing 24-hour comparative diurnal physics...</p>
              </div>
            ) : precoolResult ? (
              <div>
                {/* Quantified Savings Metric Badges */}
                <div className="thermal-kpi-strip">
                  <div className="thermal-stat-tile">
                    <div className="thermal-stat-label">Cost Savings (INR):</div>
                    <div className="thermal-stat-value" style={{ color: 'var(--color-success)' }}>
                      ₹{precoolResult.costSavingsInr.toFixed(2)}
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
                      ₹{precoolResult.precoolingTotalCostInr.toFixed(2)}
                    </div>
                    <div className="thermal-stat-sub">
                      Baseline: ₹{precoolResult.baselineTotalCostInr.toFixed(2)}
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
                    Between 02:00 and 06:00 IST (off-peak tariff: ₹4.50/kWh), chillers pull envelope structural mass down to 22.0°C.
                    During peak tariff hours (18:00 to 22:00 IST: ₹11.50/kWh), chilled structural thermal mass absorbs internal heat gains,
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
