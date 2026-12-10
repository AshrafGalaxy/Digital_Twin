import React, { useEffect, useMemo, useState } from 'react';
import {
  Zap,
  Sun,
  BatteryCharging,
  Building2,
  Car,
  Activity,
  ShieldCheck,
  Flame
} from 'lucide-react';
import {
  EnergyNodeAsset,
  EnergyTopologyTreeResponse,
  EnergyAssetTelemetry,
  MicrogridSummary,
  SourceMode
} from '../../types/twin';
import { FeederThermalMargin } from '../../services/api';

export interface MicrogridSLDCanvasProps {
  topology: EnergyTopologyTreeResponse | null;
  liveTelemetryMap: Record<string, EnergyAssetTelemetry>;
  microgridSummary: MicrogridSummary | null;
  selectedNodeId: string | null;
  onSelectNode: (node: EnergyNodeAsset) => void;
  feederThermalMargins?: FeederThermalMargin[];
  sourceMode?: SourceMode;
}

export const MicrogridSLDCanvas: React.FC<MicrogridSLDCanvasProps> = ({
  topology,
  liveTelemetryMap,
  microgridSummary,
  selectedNodeId,
  onSelectNode,
  feederThermalMargins,
  sourceMode = 'SIMULATION'
}) => {
  const [hoveredNode, setHoveredNode] = useState<{ id: string; label: string } | null>(null);
  const [isLightTheme, setIsLightTheme] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light'
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const syncTheme = () => setIsLightTheme(root.getAttribute('data-theme') === 'light');
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const sldPalette = useMemo(
    () =>
      isLightTheme
        ? {
            surfaceCanvas: '#FAFAFA',
            surfaceBar: '#FFFFFF',
            surfaceFooter: '#F4F4F5',
            border: '#E4E4E7',
            nodeFill: '#FFFFFF',
            nodeHoverFill: '#F4F4F5',
            nodeSelectedFill: '#EFF6FF',
            nodeStroke: '#D4D4D8',
            nodeHoverStroke: '#71717A',
            nodeDivider: '#E4E4E7',
            iconChipBg: '#F4F4F5',
            iconChipBorder: '#E4E4E7',
            gridDot: '#D4D4D8',
            wireBase: '#A1A1AA',
            wireSub: '#71717A',
            busbarLine: '#27272A',
            busbarLabelBg: '#FFFFFF',
            busbarLabelStroke: '#D4D4D8',
            textPrimary: '#09090B',
            textSecondary: '#3F3F46',
            textMuted: '#52525B',
            blue: '#2563EB',
            green: '#059669',
            amber: '#D97706',
            amberFlow: '#D97706',
            purple: '#7C3AED',
            purpleIcon: '#9333EA',
            cyan: '#0891B2',
            gridFlow: '#3B82F6',
            socTrack: '#E4E4E7',
            hudBg: '#FFFFFF',
            hudBorder: '#D4D4D8',
            cardShadow: '0 2px 10px rgba(0, 0, 0, 0.06)'
          }
        : {
            surfaceCanvas: '#09090B',
            surfaceBar: '#111113',
            surfaceFooter: '#0D0D10',
            border: '#27272A',
            nodeFill: '#111113',
            nodeHoverFill: '#16161A',
            nodeSelectedFill: '#18181B',
            nodeStroke: '#3F3F46',
            nodeHoverStroke: '#71717A',
            nodeDivider: 'rgba(255, 255, 255, 0.08)',
            iconChipBg: '#0D0D10',
            iconChipBorder: '#27272A',
            gridDot: '#27272A',
            wireBase: '#52525B',
            wireSub: '#71717A',
            busbarLine: '#D4D4D8',
            busbarLabelBg: '#18181B',
            busbarLabelStroke: '#52525B',
            textPrimary: '#FAFAFA',
            textSecondary: '#D4D4D8',
            textMuted: '#A1A1AA',
            blue: '#3B82F6',
            green: '#10B981',
            amber: '#F59E0B',
            amberFlow: '#FBBF24',
            purple: '#A78BFA',
            purpleIcon: '#C084FC',
            cyan: '#22D3EE',
            gridFlow: '#60A5FA',
            socTrack: '#27272A',
            hudBg: '#111113',
            hudBorder: '#27272A',
            cardShadow: '0 2px 12px rgba(0, 0, 0, 0.35)'
          },
    [isLightTheme]
  );

  // Flatten all nodes from topology for lookup
  const nodeMap = useMemo(() => {
    const map = new Map<string, EnergyNodeAsset>();
    const traverse = (node: EnergyNodeAsset | null) => {
      if (!node) return;
      map.set(node.nodeId, node);
      if (node.children) {
        for (const child of node.children) {
          traverse(child);
        }
      }
    };
    if (topology?.substation) {
      traverse(topology.substation);
    }
    return map;
  }, [topology]);

  // Find canonical assets by type or ID
  const substationNode = useMemo(() => {
    return topology?.substation || null;
  }, [topology]);

  const solarNode = useMemo(() => {
    for (const n of nodeMap.values()) {
      if (n.nodeType === 'SOLAR_PV') return n;
    }
    return null;
  }, [nodeMap]);

  const bessNode = useMemo(() => {
    for (const n of nodeMap.values()) {
      if (n.nodeType === 'BESS') return n;
    }
    return null;
  }, [nodeMap]);

  const evNode = useMemo(() => {
    for (const n of nodeMap.values()) {
      if (n.nodeType === 'EV_HUB') return n;
    }
    return null;
  }, [nodeMap]);

  const buildingNodes = useMemo(() => {
    const list: EnergyNodeAsset[] = [];
    for (const n of nodeMap.values()) {
      if (n.nodeType === 'BUILDING_LOAD') list.push(n);
    }
    return list;
  }, [nodeMap]);

  const feederNodes = useMemo(() => {
    const list: EnergyNodeAsset[] = [];
    for (const n of nodeMap.values()) {
      if (n.nodeType === 'FEEDER') list.push(n);
    }
    return list;
  }, [nodeMap]);

  // Telemetry values for canonical nodes
  const subTelem = substationNode ? (liveTelemetryMap[substationNode.nodeId] || substationNode.telemetry) : null;
  const solarTelem = solarNode ? (liveTelemetryMap[solarNode.nodeId] || solarNode.telemetry) : null;
  const bessTelem = bessNode ? (liveTelemetryMap[bessNode.nodeId] || bessNode.telemetry) : null;
  const evTelem = evNode ? (liveTelemetryMap[evNode.nodeId] || evNode.telemetry) : null;

  // Active power values strictly from telemetry / summary (null when awaiting telemetry)
  const gridImportKw = microgridSummary?.gridImportKw ?? subTelem?.activePowerKw ?? null;
  const solarGenKw = microgridSummary?.solarGenerationKw ?? solarTelem?.activePowerKw ?? null;
  const bessKw = microgridSummary?.bessPowerKw ?? bessTelem?.activePowerKw ?? null;
  const bessSoCPct = microgridSummary?.bessStateOfChargePct ?? bessTelem?.deviceMetrics?.stateOfChargePct ?? null;
  const evLoadKw = microgridSummary?.evChargingLoadKw ?? evTelem?.activePowerKw ?? null;

  // Feeder thermal loading map
  const feederMarginMap = useMemo(() => {
    const map = new Map<string, FeederThermalMargin>();
    if (feederThermalMargins) {
      for (const f of feederThermalMargins) {
        map.set(f.feederId, f);
      }
    }
    return map;
  }, [feederThermalMargins]);

  // Compute thermal loading ratio for branch lines strictly from verified margin or telemetry
  const getFeederLoading = (feederNode: EnergyNodeAsset | null) => {
    if (feederNode?.nodeId && feederMarginMap.has(feederNode.nodeId)) {
      const margin = feederMarginMap.get(feederNode.nodeId)!;
      return {
        available: true,
        ratio: margin.thermalLoadingRatio,
        pct: margin.thermalLoadingPct,
        currentA: margin.currentAmps,
        status: margin.status
      };
    }
    const fTelem = feederNode ? (liveTelemetryMap[feederNode.nodeId] || feederNode.telemetry) : null;
    if (feederNode && fTelem) {
      const pct = feederNode.loadingPct;
      const ratio = pct / 100.0;
      return {
        available: true,
        ratio,
        pct,
        currentA: fTelem.currentA,
        status: ratio >= 0.85 ? 'CRITICAL_OVERLOAD_RISK' : ratio >= 0.70 ? 'WARNING' : 'NOMINAL'
      };
    }
    return {
      available: false,
      ratio: 0,
      pct: null as number | null,
      currentA: null as number | null,
      status: 'AWAITING_TELEMETRY'
    };
  };

  const feeder1 = feederNodes[0] || null;
  const feeder2 = feederNodes[1] || null;
  const feeder3 = feederNodes[2] || null;

  const f1Load = getFeederLoading(feeder1);
  const f2Load = getFeederLoading(feeder2);
  const f3Load = getFeederLoading(feeder3);

  // Flow animation speeds (shorter duration = faster flow; stopped when telemetry unavailable)
  const calculateSpeed = (kw: number | null, maxKw: number = 4000) => {
    if (kw === null) return 0;
    const absKw = Math.abs(kw);
    if (absKw <= 5) return 0;
    return Math.max(0.6, Math.min(3.5, 3.5 - (absKw / maxKw) * 2.5));
  };

  const gridSpeed = calculateSpeed(gridImportKw);
  const solarSpeed = calculateSpeed(solarGenKw, 1200);
  const bessSpeed = calculateSpeed(bessKw, 1000);
  const evSpeed = calculateSpeed(evLoadKw, 720);

  // BESS operational mode
  const bessMode = bessKw === null ? 'AWAITING' : bessKw > 15 ? 'DISCHARGING' : bessKw < -15 ? 'CHARGING' : 'STANDBY';

  // Authentic building load helper (never invent fixed ratios of total corridor load)
  const getBuildingMetrics = (node?: EnergyNodeAsset | null) => {
    const telem = node ? (liveTelemetryMap[node.nodeId] || node.telemetry || null) : null;
    const contractKw = node?.properties?.contractDemandKW ?? (node?.ratedCapacityKva || null);
    return {
      activeKw: typeof telem?.activePowerKw === 'number' ? telem.activePowerKw : null,
      contractKw: typeof contractKw === 'number' ? contractKw : null,
      pf: typeof telem?.powerFactor === 'number' ? telem.powerFactor : null
    };
  };

  const b1Metrics = getBuildingMetrics(buildingNodes[0]);
  const b2Metrics = getBuildingMetrics(buildingNodes[1]);
  const b3Metrics = getBuildingMetrics(buildingNodes[2]);

  const solarRatedKw = solarNode?.ratedCapacityKva ?? null;
  const solarIrradianceWm2 =
    solarTelem?.deviceMetrics?.irradianceWm2 ?? microgridSummary?.solarIrradianceWm2 ?? null;
  const evActivePlugs = evTelem?.deviceMetrics?.activePlugs ?? microgridSummary?.evActivePlugs ?? null;
  const evTotalPlugs =
    evTelem?.deviceMetrics?.totalPlugs ?? evNode?.properties?.totalPlugs ?? microgridSummary?.evTotalPlugs ?? null;
  const pccVoltageV = subTelem?.voltageV ?? null;
  const pccFreqHz = subTelem?.frequencyHz ?? microgridSummary?.frequencyHz ?? null;
  const bessUsableKwh = bessNode?.properties?.usableCapacityKwh ?? bessTelem?.deviceMetrics?.usableCapacityKwh ?? null;

  // Helper for thermal color
  const getThermalColor = (ratio: number) => {
    if (ratio >= 0.85) return '#F43F5E'; // Pulsing Rose Alert
    if (ratio >= 0.70) return '#F59E0B'; // Amber Warning
    return '#10B981'; // Emerald Nominal
  };

  // Consistent sleek card surface & border helper for SVG nodes
  const getNodeVisualState = (nodeId: string | undefined, fallbackId: string, accentStroke: string) => {
    const key = nodeId || fallbackId;
    const isSelected = Boolean(selectedNodeId && nodeId && selectedNodeId === nodeId);
    const isHovered = hoveredNode?.id === key;
    return {
      fill: isSelected
        ? sldPalette.nodeSelectedFill
        : isHovered
          ? sldPalette.nodeHoverFill
          : sldPalette.nodeFill,
      stroke: isSelected
        ? accentStroke
        : isHovered
          ? sldPalette.nodeHoverStroke
          : sldPalette.nodeStroke,
      strokeWidth: isSelected ? 1.75 : isHovered ? 1.35 : 1
    };
  };

  const renderTerminalPin = (cx: number, cy: number, accent?: string) => (
    <circle
      cx={cx}
      cy={cy}
      r="4"
      fill={sldPalette.surfaceCanvas}
      stroke={accent || sldPalette.wireSub}
      strokeWidth="2"
    />
  );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        background: sldPalette.surfaceCanvas,
        border: `1px solid ${sldPalette.border}`,
        borderRadius: '8px',
        overflow: 'hidden',
        boxShadow: sldPalette.cardShadow
      }}
    >
      {/* Canvas Top Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          padding: '10px 16px',
          borderBottom: `1px solid ${sldPalette.border}`,
          background: sldPalette.surfaceBar
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div className="analytics-heading-icon" aria-hidden="true">
            <Zap size={14} />
          </div>
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: sldPalette.textPrimary, letterSpacing: '0.01em' }}>
              Microgrid Electrical Single-Line Diagram & Power Flow Canvas
            </div>
            <div style={{ fontSize: '11px', color: sldPalette.textMuted }}>
              IEC 60870-5-104 / IEEE 1547 Point of Common Coupling (PCC) & Feeder Hierarchy
            </div>
          </div>
        </div>

        {/* Status Badges & Non-Actuation Notice */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: '24px',
              lineHeight: 1,
              boxSizing: 'border-box',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              padding: '0 8px',
              borderRadius: '4px',
              backgroundColor: 'var(--color-primary-subtle)',
              border: '1px solid rgba(59, 130, 246, 0.3)',
              color: sldPalette.blue,
              fontWeight: 600
            }}
          >
            {sourceMode} / 3-PHASE AC
          </span>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: '24px',
              lineHeight: 1,
              boxSizing: 'border-box',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              padding: '0 8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.28)',
              color: sldPalette.green,
              fontWeight: 600
            }}
          >
            ACTIVE DYNAMIC FLOW
          </span>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: '24px',
              lineHeight: 1,
              boxSizing: 'border-box',
              gap: '4px',
              fontSize: '11px',
              padding: '0 8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(245, 158, 11, 0.1)',
              border: '1px solid rgba(245, 158, 11, 0.28)',
              color: sldPalette.amber
            }}
            title="Platform commands are non-actuating decision support only. Breaker actuation requires field personnel authorization."
          >
            <ShieldCheck size={12} color={sldPalette.amber} />
            <span>Advisory Only (Non-Actuating)</span>
          </span>
        </div>
      </div>

      {/* SVG Canvas Area */}
      <div style={{ position: 'relative', width: '100%', backgroundColor: sldPalette.surfaceCanvas }}>
        <svg
          viewBox="0 0 1160 630"
          style={{
            width: '100%',
            height: 'auto',
            display: 'block',
            userSelect: 'none'
          }}
        >
          <defs>
            {/* Subtle minimalist grid pattern */}
            <pattern id="sld-grid-pattern" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.9" fill={sldPalette.gridDot} opacity="0.55" />
            </pattern>

            {/* CSS Keyframes for directional power flow particles */}
            <style>
              {`
                @keyframes sldFlowDown {
                  from { stroke-dashoffset: 24; }
                  to { stroke-dashoffset: 0; }
                }
                @keyframes sldFlowUp {
                  from { stroke-dashoffset: 0; }
                  to { stroke-dashoffset: 24; }
                }
                @keyframes sldPulseAlarm {
                  0%, 100% { stroke-opacity: 0.65; stroke-width: 3; }
                  50% { stroke-opacity: 1.0; stroke-width: 4.5; }
                }
                .sld-flow-grid {
                  animation: sldFlowDown ${gridSpeed > 0 ? gridSpeed : 0}s linear infinite;
                }
                .sld-flow-solar {
                  animation: sldFlowDown ${solarSpeed > 0 ? solarSpeed : 0}s linear infinite;
                }
                .sld-flow-bess {
                  animation: ${(bessKw ?? 0) > 0 ? 'sldFlowUp' : 'sldFlowDown'} ${bessSpeed > 0 ? bessSpeed : 0}s linear infinite;
                }
                .sld-flow-load {
                  animation: sldFlowDown 2.2s linear infinite;
                }
                .sld-flow-ev {
                  animation: sldFlowDown ${evSpeed > 0 ? evSpeed : 0}s linear infinite;
                }
              `}
            </style>
          </defs>

          {/* Background Grid */}
          <rect width="1160" height="630" fill="url(#sld-grid-pattern)" />

          {/* Fixed Non-Shifting Hover Inspection HUD in Top-Right Canvas Space */}
          <g style={{ pointerEvents: 'none' }}>
            <rect
              x="792"
              y="14"
              width="344"
              height="26"
              rx="6"
              fill={sldPalette.hudBg}
              stroke={hoveredNode ? sldPalette.blue : sldPalette.hudBorder}
              strokeWidth={hoveredNode ? 1.2 : 1}
            />
            <circle
              cx="808"
              cy="27"
              r="3.5"
              fill={hoveredNode ? sldPalette.blue : sldPalette.green}
            />
            <text
              x="820"
              y="30.5"
              fill={hoveredNode ? sldPalette.textPrimary : sldPalette.textMuted}
              fontSize="10"
              fontFamily="var(--font-mono)"
            >
              {hoveredNode
                ? `Inspect: ${hoveredNode.label} (Click to lock)`
                : 'Click any SLD node to lock 3-phase telemetry'}
            </text>
          </g>

          {/* ========================================================================= */}
          {/* SECTION 1: POINT OF COMMON COUPLING (PCC) & 22kV UTILITY GRID             */}
          {/* ========================================================================= */}

          {/* Incoming 22kV Overhead Line */}
          <line x1="580" y1="0" x2="580" y2="34" stroke={sldPalette.wireSub} strokeWidth="2.5" strokeLinecap="round" />
          {gridSpeed > 0 && (
            <line
              x1="580"
              y1="0"
              x2="580"
              y2="34"
              stroke={sldPalette.gridFlow}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              className="sld-flow-grid"
            />
          )}
          <text x="594" y="21" fill={sldPalette.textMuted} fontSize="10.5" fontFamily="var(--font-mono)">
            22kV Utility Grid Feed
          </text>

          {/* PCC Substation Card (x=410..750, y=34..116) */}
          {(() => {
            const subStyle = getNodeVisualState(substationNode?.nodeId, 'SUB', sldPalette.blue);
            return (
              <g
                onClick={() => substationNode && onSelectNode(substationNode)}
                onMouseEnter={() => setHoveredNode({ id: substationNode?.nodeId || 'SUB', label: 'Primary Substation (PCC)' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="410"
                  y="34"
                  width="340"
                  height="82"
                  rx="8"
                  fill={subStyle.fill}
                  stroke={subStyle.stroke}
                  strokeWidth={subStyle.strokeWidth}
                />
                <rect
                  x="424"
                  y="44"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="424" y="44" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Zap size={13} color={sldPalette.amber} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="454" y="59" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Primary Substation (PCC)
                </text>
                <rect x="652" y="45" width="84" height="18" rx="4" fill="#10B981" fillOpacity="0.14" stroke="#10B981" strokeWidth="0.9" />
                <text x="694" y="57.5" fill={sldPalette.green} fontSize="9" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="middle">
                  CB-01 CLOSED
                </text>

                <line x1="424" y1="71" x2="736" y2="71" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="424" y="88" fill={sldPalette.textMuted} fontSize="9.5">
                  Grid Import
                </text>
                <text x="736" y="88" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {gridImportKw !== null ? `${gridImportKw.toLocaleString(undefined, { maximumFractionDigits: 0 })} kW` : '-- kW'}
                </text>

                <text x="424" y="105" fill={sldPalette.textMuted} fontSize="9.5">
                  Bus Voltage
                </text>
                <text x="736" y="105" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {pccVoltageV !== null ? `${pccVoltageV.toLocaleString(undefined, { maximumFractionDigits: 1 })} V AC` : '-- V AC'} | {pccFreqHz !== null ? `${pccFreqHz.toFixed(2)} Hz` : '-- Hz'}
                </text>
              </g>
            );
          })()}
          {renderTerminalPin(580, 34, sldPalette.gridFlow)}

          {/* Line from Substation to Transformer (stops cleanly at top coil y=134) */}
          <line x1="580" y1="116" x2="580" y2="134" stroke={sldPalette.wireSub} strokeWidth="2.5" strokeLinecap="round" />
          {gridSpeed > 0 && (
            <line
              x1="580"
              y1="116"
              x2="580"
              y2="134"
              stroke={sldPalette.gridFlow}
              strokeWidth="2.5"
              strokeDasharray="6 6"
              className="sld-flow-grid"
            />
          )}
          {renderTerminalPin(580, 116, sldPalette.gridFlow)}

          {/* 22kV / 415V Step-Down Transformer Symbol (y=134..168) */}
          <g>
            <circle cx="580" cy="144" r="10" fill={sldPalette.surfaceCanvas} stroke={sldPalette.amber} strokeWidth="2" />
            <circle cx="580" cy="158" r="10" fill="none" stroke={sldPalette.blue} strokeWidth="2" />
            <text x="604" y="148" fill={sldPalette.textPrimary} fontSize="11" fontWeight="600">
              Dyn11 Step-Down Trafo
            </text>
            <text x="604" y="162" fill={sldPalette.textMuted} fontSize="9.5" fontFamily="var(--font-mono)">
              22kV / 415V (10 MVA, 2.5% loss)
            </text>
          </g>

          {/* Line from Transformer to Main Busbar (resumes at bottom coil y=168 -> 194) */}
          <line x1="580" y1="168" x2="580" y2="194" stroke={sldPalette.wireSub} strokeWidth="2.5" strokeLinecap="round" />
          {gridSpeed > 0 && (
            <line
              x1="580"
              y1="168"
              x2="580"
              y2="194"
              stroke={sldPalette.gridFlow}
              strokeWidth="2.5"
              strokeDasharray="6 6"
              className="sld-flow-grid"
            />
          )}

          {/* ========================================================================= */}
          {/* SECTION 2: 415V THREE-PHASE LOW-VOLTAGE DISTRIBUTION BUSBAR              */}
          {/* ========================================================================= */}

          {/* Main Busbar Line (symmetric: Feeder 1 x=296, Feeder 2 x=580, Feeder 3 x=864) */}
          <line x1="296" y1="194" x2="864" y2="194" stroke={sldPalette.busbarLine} strokeWidth="4.5" strokeLinecap="round" />
          <rect x="420" y="181" width="320" height="24" rx="5" fill={sldPalette.busbarLabelBg} stroke={sldPalette.busbarLabelStroke} strokeWidth="1" />
          <text x="580" y="196.5" fill={sldPalette.textPrimary} fontSize="10" fontWeight="700" textAnchor="middle" letterSpacing="0.05em">
            415V AC THREE-PHASE LOW-VOLTAGE BUSBAR (BUS-01)
          </text>
          {renderTerminalPin(296, 194, sldPalette.busbarLine)}
          {renderTerminalPin(864, 194, sldPalette.busbarLine)}

          {/* ========================================================================= */}
          {/* SECTION 3: FEEDER BRANCHES & ORTHOGONAL ROUTING                           */}
          {/* ========================================================================= */}

          {/* --- FEEDER 1: RETAIL & SOLAR (x=296) --- */}
          <line
            x1="296"
            y1="194"
            x2="296"
            y2="220"
            stroke={f1Load.available ? getThermalColor(f1Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f1Load.available && f1Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="296"
            y1="256"
            x2="296"
            y2="286"
            stroke={f1Load.available ? getThermalColor(f1Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f1Load.available && f1Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          {(() => {
            const f1Color = f1Load.available ? getThermalColor(f1Load.ratio) : sldPalette.textMuted;
            const f1Hovered = hoveredNode?.id === (feeder1?.nodeId || 'FEEDER-1');
            const f1Selected = Boolean(selectedNodeId && feeder1?.nodeId === selectedNodeId);
            return (
              <g
                onClick={() => feeder1 && onSelectNode(feeder1)}
                onMouseEnter={() => setHoveredNode({ id: feeder1?.nodeId || 'FEEDER-1', label: 'Feeder 1 (Retail)' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="221"
                  y="220"
                  width="150"
                  height="36"
                  rx="6"
                  fill={f1Selected ? sldPalette.nodeSelectedFill : f1Hovered ? sldPalette.nodeHoverFill : sldPalette.nodeFill}
                  stroke={f1Color}
                  strokeWidth={f1Selected || f1Hovered ? 1.8 : 1.2}
                />
                <text x="296" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
                  Feeder 1 (Retail)
                </text>
                <text x="296" y="248.5" fill={f1Color} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
                  {f1Load.pct !== null && f1Load.currentA !== null
                    ? `${f1Load.pct.toFixed(0)}% Thermal (${f1Load.currentA.toFixed(0)}A)`
                    : '--% (Awaiting)'}
                </text>
              </g>
            );
          })()}

          {/* Branch: Feeder 1 -> Rooftop Solar PV (x=138, y=304) */}
          <path
            d="M 296 286 L 138 286 L 138 304"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {(solarGenKw ?? 0) > 10 && (
            <path
              d="M 138 304 L 138 286 L 296 286 L 296 256"
              fill="none"
              stroke={sldPalette.green}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="sld-flow-solar"
            />
          )}

          {/* Branch: Feeder 1 -> Retail Load straight down clear channel x=296 */}
          <path
            d="M 296 286 L 296 456 L 152 456 L 152 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {gridSpeed > 0 && (
            <path
              d="M 296 286 L 296 456 L 152 456 L 152 486"
              fill="none"
              stroke={sldPalette.blue}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="sld-flow-load"
            />
          )}
          {renderTerminalPin(296, 220, f1Load.available ? getThermalColor(f1Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(296, 256, f1Load.available ? getThermalColor(f1Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(296, 286, sldPalette.wireSub)}
          {renderTerminalPin(138, 304, sldPalette.green)}
          {renderTerminalPin(152, 486, sldPalette.blue)}

          {/* --- FEEDER 2: ENTERPRISE & STORAGE (x=580) --- */}
          <line
            x1="580"
            y1="205"
            x2="580"
            y2="220"
            stroke={f2Load.available ? getThermalColor(f2Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f2Load.available && f2Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="580"
            y1="256"
            x2="580"
            y2="304"
            stroke={f2Load.available ? getThermalColor(f2Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f2Load.available && f2Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          {bessSpeed > 0 && bessKw !== null && (
            <line
              x1="580"
              y1="256"
              x2="580"
              y2="304"
              stroke={bessKw > 0 ? sldPalette.amberFlow : sldPalette.cyan}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              className="sld-flow-bess"
            />
          )}
          {(() => {
            const f2Color = f2Load.available ? getThermalColor(f2Load.ratio) : sldPalette.textMuted;
            const f2Hovered = hoveredNode?.id === (feeder2?.nodeId || 'FEEDER-2');
            const f2Selected = Boolean(selectedNodeId && feeder2?.nodeId === selectedNodeId);
            return (
              <g
                onClick={() => feeder2 && onSelectNode(feeder2)}
                onMouseEnter={() => setHoveredNode({ id: feeder2?.nodeId || 'FEEDER-2', label: 'Feeder 2 (Enterprise)' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="505"
                  y="220"
                  width="150"
                  height="36"
                  rx="6"
                  fill={f2Selected ? sldPalette.nodeSelectedFill : f2Hovered ? sldPalette.nodeHoverFill : sldPalette.nodeFill}
                  stroke={f2Color}
                  strokeWidth={f2Selected || f2Hovered ? 1.8 : 1.2}
                />
                <text x="580" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
                  Feeder 2 (Enterprise)
                </text>
                <text x="580" y="248.5" fill={f2Color} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
                  {f2Load.pct !== null && f2Load.currentA !== null
                    ? `${f2Load.pct.toFixed(0)}% Thermal (${f2Load.currentA.toFixed(0)}A)`
                    : '--% (Awaiting)'}
                </text>
              </g>
            );
          })()}

          {/* Branch from Feeder 2 trunk down clear path around BESS left/bottom to Enterprise Load (x=436, y=486) */}
          <path
            d="M 580 284 L 408 284 L 408 456 L 436 456 L 436 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {gridSpeed > 0 && (
            <path
              d="M 580 284 L 408 284 L 408 456 L 436 456 L 436 486"
              fill="none"
              stroke={sldPalette.blue}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="sld-flow-load"
            />
          )}
          {renderTerminalPin(580, 220, f2Load.available ? getThermalColor(f2Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(580, 256, f2Load.available ? getThermalColor(f2Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(580, 284, sldPalette.wireSub)}
          {renderTerminalPin(580, 304, bessKw !== null && bessKw > 0 ? sldPalette.amberFlow : sldPalette.cyan)}
          {renderTerminalPin(436, 486, sldPalette.blue)}

          {/* --- FEEDER 3: EV HUB & HOSPITALITY (x=864) --- */}
          <line
            x1="864"
            y1="194"
            x2="864"
            y2="220"
            stroke={f3Load.available ? getThermalColor(f3Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f3Load.available && f3Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="864"
            y1="256"
            x2="864"
            y2="456"
            stroke={f3Load.available ? getThermalColor(f3Load.ratio) : sldPalette.wireSub}
            strokeWidth="3"
            strokeLinecap="round"
            style={f3Load.available && f3Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          {(() => {
            const f3Color = f3Load.available ? getThermalColor(f3Load.ratio) : sldPalette.textMuted;
            const f3Hovered = hoveredNode?.id === (feeder3?.nodeId || 'FEEDER-3');
            const f3Selected = Boolean(selectedNodeId && feeder3?.nodeId === selectedNodeId);
            return (
              <g
                onClick={() => feeder3 && onSelectNode(feeder3)}
                onMouseEnter={() => setHoveredNode({ id: feeder3?.nodeId || 'FEEDER-3', label: 'Feeder 3 (Transit)' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="789"
                  y="220"
                  width="150"
                  height="36"
                  rx="6"
                  fill={f3Selected ? sldPalette.nodeSelectedFill : f3Hovered ? sldPalette.nodeHoverFill : sldPalette.nodeFill}
                  stroke={f3Color}
                  strokeWidth={f3Selected || f3Hovered ? 1.8 : 1.2}
                />
                <text x="864" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
                  Feeder 3 (Transit)
                </text>
                <text x="864" y="248.5" fill={f3Color} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
                  {f3Load.pct !== null && f3Load.currentA !== null
                    ? `${f3Load.pct.toFixed(0)}% Thermal (${f3Load.currentA.toFixed(0)}A)`
                    : '--% (Awaiting)'}
                </text>
              </g>
            );
          })()}

          {/* Branch: Feeder 3 -> EV Hub (x=720, y=486) */}
          <path
            d="M 864 456 L 720 456 L 720 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {(evLoadKw ?? 0) > 10 && (
            <path
              d="M 864 256 L 864 456 L 720 456 L 720 486"
              fill="none"
              stroke={sldPalette.purple}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="sld-flow-ev"
            />
          )}

          {/* Branch: Feeder 3 -> Hospitality Load (x=1006, y=486) */}
          <path
            d="M 864 456 L 1006 456 L 1006 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {gridSpeed > 0 && (
            <path
              d="M 864 256 L 864 456 L 1006 456 L 1006 486"
              fill="none"
              stroke={sldPalette.blue}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="sld-flow-load"
            />
          )}
          {renderTerminalPin(864, 220, f3Load.available ? getThermalColor(f3Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(864, 256, f3Load.available ? getThermalColor(f3Load.ratio) : sldPalette.textMuted)}
          {renderTerminalPin(864, 456, sldPalette.wireSub)}
          {renderTerminalPin(720, 486, sldPalette.purple)}
          {renderTerminalPin(1006, 486, sldPalette.blue)}

          {/* ========================================================================= */}
          {/* SECTION 4: DISTRIBUTED ENERGY RESOURCE (DER) NODES                        */}
          {/* ========================================================================= */}

          {/* 1. ROOFTOP SOLAR PV NODE (x=24..252, y=304..414) */}
          {(() => {
            const solarStyle = getNodeVisualState(solarNode?.nodeId, 'SOLAR', sldPalette.green);
            return (
              <g
                onClick={() => solarNode && onSelectNode(solarNode)}
                onMouseEnter={() => setHoveredNode({ id: solarNode?.nodeId || 'SOLAR', label: 'Rooftop Solar PV' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="24"
                  y="304"
                  width="228"
                  height="110"
                  rx="8"
                  fill={solarStyle.fill}
                  stroke={solarStyle.stroke}
                  strokeWidth={solarStyle.strokeWidth}
                />
                <rect
                  x="38"
                  y="314"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="38" y="314" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Sun size={13} color={sldPalette.green} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="68" y="324" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Rooftop Solar PV
                </text>
                <text x="68" y="336" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
                  {solarRatedKw ? `${(solarRatedKw / 1000).toFixed(2)} MWp Smart Inverter` : 'Smart PV Inverter'}
                </text>

                <line x1="38" y1="346" x2="238" y2="346" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="38" y="364" fill={sldPalette.textMuted} fontSize="9.5">
                  Generation
                </text>
                <text x="238" y="364" fill={sldPalette.green} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {solarGenKw !== null ? `${solarGenKw.toFixed(0)} kW` : '-- kW'}
                </text>

                <text x="38" y="382" fill={sldPalette.textMuted} fontSize="9.5">
                  Irradiance
                </text>
                <text x="238" y="382" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {solarIrradianceWm2 !== null ? `${Number(solarIrradianceWm2).toFixed(0)} W/m²` : '-- W/m²'}
                </text>

                <text x="38" y="400" fill={sldPalette.textMuted} fontSize="9.5">
                  Inverter
                </text>
                <text x="238" y="400" fill={sldPalette.blue} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  IEEE 1547 Mode
                </text>
              </g>
            );
          })()}

          {/* 2. BESS BATTERY ENERGY STORAGE NODE (x=440..720, y=304..418) */}
          {(() => {
            const bessStyle = getNodeVisualState(bessNode?.nodeId, 'BESS', sldPalette.purple);
            return (
              <g
                onClick={() => bessNode && onSelectNode(bessNode)}
                onMouseEnter={() => setHoveredNode({ id: bessNode?.nodeId || 'BESS', label: 'Substation Support BESS' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="440"
                  y="304"
                  width="280"
                  height="114"
                  rx="8"
                  fill={bessStyle.fill}
                  stroke={bessStyle.stroke}
                  strokeWidth={bessStyle.strokeWidth}
                />
                <rect
                  x="454"
                  y="314"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="454" y="314" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <BatteryCharging size={13} color={sldPalette.purple} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="484" y="329" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Substation Support BESS
                </text>
                <rect
                  x="634"
                  y="316"
                  width="72"
                  height="17"
                  rx="4"
                  fill={bessKw !== null && bessKw > 15 ? 'rgba(245, 158, 11, 0.14)' : bessKw !== null && bessKw < -15 ? 'rgba(34, 211, 238, 0.14)' : 'rgba(148, 163, 184, 0.14)'}
                  stroke={bessKw !== null && bessKw > 15 ? sldPalette.amberFlow : bessKw !== null && bessKw < -15 ? sldPalette.cyan : sldPalette.textMuted}
                  strokeWidth="0.8"
                />
                <text
                  x="670"
                  y="327.5"
                  fill={bessKw !== null && bessKw > 15 ? sldPalette.amber : bessKw !== null && bessKw < -15 ? sldPalette.cyan : sldPalette.textSecondary}
                  fontSize="8"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  textAnchor="middle"
                >
                  {bessMode}
                </text>

                <line x1="454" y1="341" x2="706" y2="341" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="454" y="357" fill={sldPalette.textMuted} fontSize="9.5">
                  BESS Power
                </text>
                <text
                  x="706"
                  y="357"
                  fill={bessKw !== null && bessKw > 0 ? sldPalette.amber : bessKw !== null && bessKw < 0 ? sldPalette.cyan : sldPalette.textSecondary}
                  fontSize="10.5"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  textAnchor="end"
                >
                  {bessKw !== null
                    ? `${Math.abs(bessKw).toFixed(0)} kW ${bessKw > 0 ? '(Peak Shave)' : bessKw < 0 ? '(Charging)' : ''}`
                    : '-- kW'}
                </text>

                <text x="454" y="375" fill={sldPalette.textMuted} fontSize="9.5">
                  State of Charge
                </text>
                <text x="706" y="375" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" fontWeight="600" textAnchor="end">
                  {bessSoCPct !== null
                    ? `${bessSoCPct.toFixed(1)}%${typeof bessUsableKwh === 'number' ? ` (${((bessSoCPct / 100) * bessUsableKwh).toFixed(0)} kWh)` : ''}`
                    : '--%'}
                </text>
                <rect x="454" y="382" width="252" height="6" rx="3" fill={sldPalette.socTrack} />
                {bessSoCPct !== null && (
                  <rect
                    x="454"
                    y="382"
                    width={Math.max(4, Math.min(252, 252 * (bessSoCPct / 100)))}
                    height="6"
                    rx="3"
                    fill={bessSoCPct < 20 ? '#F43F5E' : bessSoCPct > 85 ? sldPalette.green : sldPalette.blue}
                  />
                )}

                <text x="454" y="405" fill={sldPalette.textMuted} fontSize="9.5">
                  Interlocks
                </text>
                <text x="706" y="405" fill={bessTelem ? sldPalette.green : sldPalette.textMuted} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  {bessTelem
                    ? `${bessTelem.qualityStatus} (${bessTelem.sourceMode})`
                    : 'Awaiting telemetry'}
                </text>
              </g>
            );
          })()}

          {/* ========================================================================= */}
          {/* SECTION 5: COMMERCIAL LOADS & EV FAST-CHARGING PLAZA                      */}
          {/* ========================================================================= */}

          {/* 1. COMMERCIAL RETAIL LOAD NODE (x=24..280, y=486..594) */}
          {(() => {
            const b1Style = getNodeVisualState(buildingNodes[0]?.nodeId, 'BLD-1', sldPalette.blue);
            return (
              <g
                onClick={() => buildingNodes[0] && onSelectNode(buildingNodes[0])}
                onMouseEnter={() => setHoveredNode({ id: buildingNodes[0]?.nodeId || 'BLD-1', label: 'Commercial Retail Zone' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="24"
                  y="486"
                  width="256"
                  height="108"
                  rx="8"
                  fill={b1Style.fill}
                  stroke={b1Style.stroke}
                  strokeWidth={b1Style.strokeWidth}
                />
                <rect
                  x="38"
                  y="496"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="38" y="496" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Building2 size={13} color={sldPalette.blue} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="68" y="506" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Commercial Retail Zone
                </text>
                <text x="68" y="518" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
                  Phoenix Retail &amp; Mall Complex
                </text>

                <line x1="38" y1="528" x2="266" y2="528" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="38" y="545" fill={sldPalette.textMuted} fontSize="9.5">
                  Active Demand
                </text>
                <text x="266" y="545" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {b1Metrics.activeKw !== null ? `${b1Metrics.activeKw.toFixed(0)} kW` : '-- kW'}
                </text>

                <text x="38" y="563" fill={sldPalette.textMuted} fontSize="9.5">
                  Contract Demand
                </text>
                <text x="266" y="563" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {b1Metrics.contractKw !== null ? `${b1Metrics.contractKw.toLocaleString()} kW Limit` : '-- kW Limit'}
                </text>

                <text x="38" y="581" fill={sldPalette.textMuted} fontSize="9.5">
                  Power Factor
                </text>
                <text x="266" y="581" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  {b1Metrics.pf !== null ? `${b1Metrics.pf.toFixed(2)} Lag` : '--'}
                </text>
              </g>
            );
          })()}

          {/* 2. COMMERCIAL ENTERPRISE LOAD NODE (x=308..564, y=486..594) */}
          {(() => {
            const b2Style = getNodeVisualState(buildingNodes[1]?.nodeId, 'BLD-2', sldPalette.blue);
            return (
              <g
                onClick={() => buildingNodes[1] && onSelectNode(buildingNodes[1])}
                onMouseEnter={() => setHoveredNode({ id: buildingNodes[1]?.nodeId || 'BLD-2', label: 'Commercial Enterprise' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="308"
                  y="486"
                  width="256"
                  height="108"
                  rx="8"
                  fill={b2Style.fill}
                  stroke={b2Style.stroke}
                  strokeWidth={b2Style.strokeWidth}
                />
                <rect
                  x="322"
                  y="496"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="322" y="496" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Building2 size={13} color={sldPalette.blue} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="352" y="506" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Commercial Enterprise
                </text>
                <text x="352" y="518" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
                  Solitaire Business Tech Hub
                </text>

                <line x1="322" y1="528" x2="550" y2="528" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="322" y="545" fill={sldPalette.textMuted} fontSize="9.5">
                  Active Demand
                </text>
                <text x="550" y="545" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {b2Metrics.activeKw !== null ? `${b2Metrics.activeKw.toFixed(0)} kW` : '-- kW'}
                </text>

                <text x="322" y="563" fill={sldPalette.textMuted} fontSize="9.5">
                  Contract Demand
                </text>
                <text x="550" y="563" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {b2Metrics.contractKw !== null ? `${b2Metrics.contractKw.toLocaleString()} kW Limit` : '-- kW Limit'}
                </text>

                <text x="322" y="581" fill={sldPalette.textMuted} fontSize="9.5">
                  Power Factor
                </text>
                <text x="550" y="581" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  {b2Metrics.pf !== null ? `${b2Metrics.pf.toFixed(2)} Lag` : '--'}
                </text>
              </g>
            );
          })()}

          {/* 3. EV FAST-CHARGING PLAZA NODE (x=592..848, y=486..594) */}
          {(() => {
            const evStyle = getNodeVisualState(evNode?.nodeId, 'EV', sldPalette.purpleIcon);
            return (
              <g
                onClick={() => evNode && onSelectNode(evNode)}
                onMouseEnter={() => setHoveredNode({ id: evNode?.nodeId || 'EV', label: 'EV DC Fast Plaza' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="592"
                  y="486"
                  width="256"
                  height="108"
                  rx="8"
                  fill={evStyle.fill}
                  stroke={evStyle.stroke}
                  strokeWidth={evStyle.strokeWidth}
                />
                <rect
                  x="606"
                  y="496"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="606" y="496" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Car size={13} color={sldPalette.purpleIcon} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="636" y="506" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  EV DC Fast Plaza
                </text>
                <text x="636" y="518" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
                  {evTotalPlugs !== null ? `${evTotalPlugs} Plugs (DC Fast)` : 'DC Fast Charging Plaza'}
                </text>

                <line x1="606" y1="528" x2="834" y2="528" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="606" y="545" fill={sldPalette.textMuted} fontSize="9.5">
                  Charging Load
                </text>
                <text x="834" y="545" fill={sldPalette.purple} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {evLoadKw !== null ? `${evLoadKw.toFixed(0)} kW` : '-- kW'}
                </text>

                <text x="606" y="563" fill={sldPalette.textMuted} fontSize="9.5">
                  Active Plugs
                </text>
                <text x="834" y="563" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {evActivePlugs !== null && evTotalPlugs !== null ? `${evActivePlugs} / ${evTotalPlugs} Vehicles` : '-- / -- Vehicles'}
                </text>

                <text x="606" y="581" fill={sldPalette.textMuted} fontSize="9.5">
                  Protocol
                </text>
                <text x="834" y="581" fill={sldPalette.blue} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  OCPP 2.0.1 Smart
                </text>
              </g>
            );
          })()}

          {/* 4. COMMERCIAL HOSPITALITY LOAD NODE (x=876..1136, y=486..594) */}
          {(() => {
            const b3Style = getNodeVisualState(buildingNodes[2]?.nodeId, 'BLD-3', sldPalette.blue);
            return (
              <g
                onClick={() => buildingNodes[2] && onSelectNode(buildingNodes[2])}
                onMouseEnter={() => setHoveredNode({ id: buildingNodes[2]?.nodeId || 'BLD-3', label: 'Hospitality Zone' })}
                onMouseLeave={() => setHoveredNode(null)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x="876"
                  y="486"
                  width="260"
                  height="108"
                  rx="8"
                  fill={b3Style.fill}
                  stroke={b3Style.stroke}
                  strokeWidth={b3Style.strokeWidth}
                />
                <rect
                  x="890"
                  y="496"
                  width="22"
                  height="22"
                  rx="5"
                  fill={sldPalette.iconChipBg}
                  stroke={sldPalette.iconChipBorder}
                  strokeWidth="1"
                />
                <foreignObject x="890" y="496" width="22" height="22">
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Building2 size={13} color={sldPalette.blue} style={{ display: 'block' }} />
                  </div>
                </foreignObject>
                <text x="920" y="506" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
                  Hospitality Zone
                </text>
                <text x="920" y="518" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
                  Hyatt Regency Complex
                </text>

                <line x1="890" y1="528" x2="1122" y2="528" stroke={sldPalette.nodeDivider} strokeWidth="1" />

                <text x="890" y="545" fill={sldPalette.textMuted} fontSize="9.5">
                  Active Demand
                </text>
                <text x="1122" y="545" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
                  {b3Metrics.activeKw !== null ? `${b3Metrics.activeKw.toFixed(0)} kW` : '-- kW'}
                </text>

                <text x="890" y="563" fill={sldPalette.textMuted} fontSize="9.5">
                  Contract Demand
                </text>
                <text x="1122" y="563" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
                  {b3Metrics.contractKw !== null ? `${b3Metrics.contractKw.toLocaleString()} kW Limit` : '-- kW Limit'}
                </text>

                <text x="890" y="581" fill={sldPalette.textMuted} fontSize="9.5">
                  Power Factor
                </text>
                <text x="1122" y="581" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
                  {b3Metrics.pf !== null ? `${b3Metrics.pf.toFixed(2)} Lag` : '--'}
                </text>
              </g>
            );
          })()}
        </svg>
      </div>

      {/* Canvas Bottom Legend (Fixed Single-Row Layout - Never Shifts on Node Hover) */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          padding: '9px 16px',
          borderTop: `1px solid ${sldPalette.border}`,
          background: sldPalette.surfaceFooter,
          fontSize: '11px',
          color: sldPalette.textMuted
        }}
      >
        {/* Dynamic Energy Flow Color Legend */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 600, color: sldPalette.textSecondary }}>
            <Activity size={13} color={sldPalette.blue} />
            <span>Dynamic Flow Vectors:</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#60A5FA' }} />
            <span>Grid Import</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#10B981' }} />
            <span>Solar Generation</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#FBBF24' }} />
            <span>BESS Discharge</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#22D3EE' }} />
            <span>BESS Charge</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#3B82F6' }} />
            <span>Commercial Load</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#A78BFA' }} />
            <span>EV Fast Charging</span>
          </span>
        </div>

        {/* Feeder Thermal Loading Scale */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 600, color: sldPalette.textSecondary, whiteSpace: 'nowrap' }}>
            <Flame size={13} color={sldPalette.amberFlow} />
            <span>Feeder Ampacity:</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#10B981' }} />
            <span>&lt; 70% Nominal</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#F59E0B' }} />
            <span>70-85% Warning</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#F43F5E' }} />
            <span>&ge; 85% Overload</span>
          </span>
        </div>
      </div>
    </div>
  );
};
