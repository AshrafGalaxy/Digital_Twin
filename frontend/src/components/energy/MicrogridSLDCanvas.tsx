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
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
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
            surfaceCanvas: '#F8FAFC',
            surfaceBar: '#FFFFFF',
            surfaceFooter: '#FFFFFF',
            border: '#E2E8F0',
            nodeFill: '#FFFFFF',
            nodeSelectedFill: '#EFF6FF',
            nodeStroke: '#CBD5E1',
            gridDot: '#CBD5E1',
            wireBase: '#94A3B8',
            wireSub: '#64748B',
            busbarLine: '#334155',
            busbarLabelBg: '#F1F5F9',
            busbarLabelStroke: '#94A3B8',
            textPrimary: '#0F172A',
            textSecondary: '#334155',
            textMuted: '#475569',
            blue: '#0284C7',
            green: '#047857',
            amber: '#B45309',
            amberFlow: '#D97706',
            purple: '#7E22CE',
            purpleIcon: '#9333EA',
            cyan: '#0E7490',
            gridFlow: '#4F46E5',
            socTrack: '#E2E8F0',
            cardShadow: '0 4px 16px rgba(15, 23, 42, 0.08)'
          }
        : {
            surfaceCanvas: '#020617',
            surfaceBar: 'rgba(15, 23, 42, 0.85)',
            surfaceFooter: 'rgba(15, 23, 42, 0.95)',
            border: '#1E293B',
            nodeFill: '#0F172A',
            nodeSelectedFill: '#1E293B',
            nodeStroke: '#334155',
            gridDot: '#1E293B',
            wireBase: '#334155',
            wireSub: '#64748B',
            busbarLine: '#E2E8F0',
            busbarLabelBg: '#0F172A',
            busbarLabelStroke: '#475569',
            textPrimary: '#F8FAFC',
            textSecondary: '#E2E8F0',
            textMuted: '#94A3B8',
            blue: '#38BDF8',
            green: '#34D399',
            amber: '#FCD34D',
            amberFlow: '#FBBF24',
            purple: '#C084FC',
            purpleIcon: '#E879F9',
            cyan: '#22D3EE',
            gridFlow: '#818CF8',
            socTrack: '#1E293B',
            cardShadow: '0 4px 20px rgba(0, 0, 0, 0.45)'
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

  // Active power values
  const gridImportKw = microgridSummary?.gridImportKw ?? subTelem?.activePowerKw ?? 3120.0;
  const solarGenKw = microgridSummary?.solarGenerationKw ?? solarTelem?.activePowerKw ?? 740.0;
  const bessKw = microgridSummary?.bessPowerKw ?? bessTelem?.activePowerKw ?? -350.0;
  const bessSoCPct = microgridSummary?.bessStateOfChargePct ?? (bessTelem?.deviceMetrics?.stateOfChargePct ?? 72.0);
  const evLoadKw = microgridSummary?.evChargingLoadKw ?? evTelem?.activePowerKw ?? 410.0;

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

  // Compute thermal loading ratio for branch lines
  const getFeederLoading = (feederId?: string, fallbackLoadingPct?: number) => {
    if (feederId && feederMarginMap.has(feederId)) {
      const margin = feederMarginMap.get(feederId)!;
      return {
        ratio: margin.thermalLoadingRatio,
        pct: margin.thermalLoadingPct,
        currentA: margin.currentAmps,
        status: margin.status
      };
    }
    const ratio = (fallbackLoadingPct ?? 65.0) / 100.0;
    return {
      ratio,
      pct: fallbackLoadingPct ?? 65.0,
      currentA: 260.0,
      status: ratio >= 0.85 ? 'CRITICAL_OVERLOAD_RISK' : ratio >= 0.70 ? 'WARNING' : 'NOMINAL'
    };
  };

  const feeder1 = feederNodes[0] || null;
  const feeder2 = feederNodes[1] || null;
  const feeder3 = feederNodes[2] || null;

  const f1Load = getFeederLoading(feeder1?.nodeId, feeder1?.loadingPct ?? 62.0);
  const f2Load = getFeederLoading(feeder2?.nodeId, feeder2?.loadingPct ?? 74.0);
  const f3Load = getFeederLoading(feeder3?.nodeId, feeder3?.loadingPct ?? 58.0);

  // Flow animation speeds (shorter duration = faster flow)
  const calculateSpeed = (kw: number, maxKw: number = 4000) => {
    const absKw = Math.abs(kw);
    if (absKw <= 5) return 0; // Stopped
    return Math.max(0.6, Math.min(3.5, 3.5 - (absKw / maxKw) * 2.5));
  };

  const gridSpeed = calculateSpeed(gridImportKw);
  const solarSpeed = calculateSpeed(solarGenKw, 1200);
  const bessSpeed = calculateSpeed(bessKw, 1000);
  const evSpeed = calculateSpeed(evLoadKw, 720);

  // BESS operational mode
  const bessMode = bessKw > 15 ? 'DISCHARGING' : bessKw < -15 ? 'CHARGING' : 'STANDBY';

  // Helper for thermal color
  const getThermalColor = (ratio: number) => {
    if (ratio >= 0.85) return '#F43F5E'; // Pulsing Rose Alert
    if (ratio >= 0.70) return '#F59E0B'; // Amber Warning
    return '#10B981'; // Emerald Nominal
  };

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
          gap: '12px',
          padding: '12px 18px',
          borderBottom: `1px solid ${sldPalette.border}`,
          background: sldPalette.surfaceBar
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '28px',
              height: '28px',
              borderRadius: '6px',
              backgroundColor: 'rgba(245, 158, 11, 0.15)',
              border: '1px solid rgba(245, 158, 11, 0.4)'
            }}
          >
            <Zap size={16} color={sldPalette.amber} />
          </div>
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: sldPalette.textPrimary, letterSpacing: '0.02em' }}>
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
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              padding: '2px 8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(56, 189, 248, 0.12)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              color: sldPalette.blue,
              fontWeight: 600
            }}
          >
            {sourceMode} / 3-PHASE AC
          </span>

          <span
            style={{
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              padding: '2px 8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: sldPalette.green,
              fontWeight: 600
            }}
          >
            ACTIVE DYNAMIC FLOW
          </span>

          <span
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              padding: '2px 8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(235, 169, 0, 0.1)',
              border: '1px solid rgba(235, 169, 0, 0.3)',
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
      <div style={{ position: 'relative', width: '100%', minHeight: '540px', backgroundColor: sldPalette.surfaceCanvas }}>
        <svg
          viewBox="0 0 1160 630"
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            userSelect: 'none'
          }}
        >
          <defs>
            {/* Grid dot pattern for technical aesthetic */}
            <pattern id="sld-grid-pattern" width="20" height="20" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill={sldPalette.gridDot} opacity="0.6" />
            </pattern>

            {/* Glowing filter for selected nodes */}
            <filter id="sld-glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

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
                  0%, 100% { stroke-opacity: 0.6; stroke-width: 3; }
                  50% { stroke-opacity: 1.0; stroke-width: 5; }
                }
                .sld-flow-grid {
                  animation: sldFlowDown ${gridSpeed > 0 ? gridSpeed : 0}s linear infinite;
                }
                .sld-flow-solar {
                  animation: sldFlowDown ${solarSpeed > 0 ? solarSpeed : 0}s linear infinite;
                }
                .sld-flow-bess {
                  animation: ${bessKw > 0 ? 'sldFlowUp' : 'sldFlowDown'} ${bessSpeed > 0 ? bessSpeed : 0}s linear infinite;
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

          {/* ========================================================================= */}
          {/* SECTION 1: POINT OF COMMON COUPLING (PCC) & 22kV UTILITY GRID             */}
          {/* ========================================================================= */}

          {/* Incoming 22kV Overhead Line */}
          <line x1="580" y1="0" x2="580" y2="34" stroke={sldPalette.wireSub} strokeWidth="2.5" />
          <text x="592" y="21" fill={sldPalette.textMuted} fontSize="11" fontFamily="var(--font-mono)">
            22kV Utility Grid Feed
          </text>

          {/* PCC Substation Card (x=410..750, y=34..116) */}
          <g
            onClick={() => substationNode && onSelectNode(substationNode)}
            onMouseEnter={() => setHoveredNodeId(substationNode?.nodeId || 'SUB')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="410"
              y="34"
              width="340"
              height="82"
              rx="8"
              fill={selectedNodeId === substationNode?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === substationNode?.nodeId ? sldPalette.blue : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === substationNode?.nodeId ? 2 : 1}
              filter={selectedNodeId === substationNode?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="424" y="45" width="18" height="18">
              <Zap size={16} color={sldPalette.amber} />
            </foreignObject>
            <text x="448" y="58" fill={sldPalette.textPrimary} fontSize="12" fontWeight="700">
              Primary Substation (PCC)
            </text>
            <rect x="656" y="45" width="80" height="17" rx="3" fill="#10B981" fillOpacity="0.15" stroke="#10B981" strokeWidth="0.8" />
            <text x="696" y="57" fill={sldPalette.green} fontSize="9" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="middle">
              CB-01 CLOSED
            </text>

            <text x="426" y="82" fill={sldPalette.textMuted} fontSize="10">
              Grid Import
            </text>
            <text x="734" y="82" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {gridImportKw.toLocaleString(undefined, { maximumFractionDigits: 0 })} kW
            </text>

            <text x="426" y="100" fill={sldPalette.textMuted} fontSize="10">
              Bus Voltage
            </text>
            <text x="734" y="100" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              415.0 V AC | 50.00 Hz
            </text>
          </g>

          {/* Line from Substation to Transformer (stops cleanly at top coil y=134) */}
          <line x1="580" y1="116" x2="580" y2="134" stroke={sldPalette.wireSub} strokeWidth="2.5" />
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
          <line x1="580" y1="168" x2="580" y2="194" stroke={sldPalette.wireSub} strokeWidth="2.5" />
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

          {/* Main Busbar Line (symmetric: Feeder 1 x=296, Feeder 2 x=580, Feeder 3 x=864; 284px spacing) */}
          <line x1="296" y1="194" x2="864" y2="194" stroke={sldPalette.busbarLine} strokeWidth="5" strokeLinecap="round" />
          <circle cx="296" cy="194" r="4" fill={sldPalette.busbarLine} />
          <circle cx="864" cy="194" r="4" fill={sldPalette.busbarLine} />
          <rect x="420" y="182" width="320" height="24" rx="4" fill={sldPalette.nodeFill} stroke={sldPalette.busbarLabelStroke} strokeWidth="1" />
          <text x="580" y="198" fill={sldPalette.textPrimary} fontSize="10" fontWeight="700" textAnchor="middle" letterSpacing="0.05em">
            415V AC THREE-PHASE LOW-VOLTAGE BUSBAR (BUS-01)
          </text>

          {/* ========================================================================= */}
          {/* SECTION 3: FEEDER BRANCHES & ORTHOGONAL ROUTING                           */}
          {/* ========================================================================= */}

          {/* --- FEEDER 1: RETAIL & SOLAR (x=296) --- */}
          <line
            x1="296"
            y1="194"
            x2="296"
            y2="220"
            stroke={getThermalColor(f1Load.ratio)}
            strokeWidth="3"
            style={f1Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="296"
            y1="256"
            x2="296"
            y2="286"
            stroke={getThermalColor(f1Load.ratio)}
            strokeWidth="3"
            style={f1Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <g
            onClick={() => feeder1 && onSelectNode(feeder1)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="221"
              y="220"
              width="150"
              height="36"
              rx="5"
              fill={sldPalette.nodeFill}
              stroke={getThermalColor(f1Load.ratio)}
              strokeWidth="1.2"
            />
            <text x="296" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
              Feeder 1 (Retail)
            </text>
            <text x="296" y="248" fill={getThermalColor(f1Load.ratio)} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
              {f1Load.pct.toFixed(0)}% Thermal ({f1Load.currentA.toFixed(0)}A)
            </text>
          </g>

          {/* Branch: Feeder 1 -> Rooftop Solar PV (x=138, y=304) */}
          <path
            d="M 296 286 L 138 286 L 138 304"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2"
          />
          {solarGenKw > 10 && (
            <path
              d="M 138 304 L 138 286 L 296 286 L 296 256"
              fill="none"
              stroke={sldPalette.green}
              strokeWidth="2"
              strokeDasharray="6 6"
              className="sld-flow-solar"
            />
          )}

          {/* Branch: Feeder 1 -> Retail Load straight down clear channel x=296 */}
          <path
            d="M 296 286 L 296 456 L 152 456 L 152 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2"
          />
          <path
            d="M 296 286 L 296 456 L 152 456 L 152 486"
            fill="none"
            stroke={sldPalette.blue}
            strokeWidth="2"
            strokeDasharray="6 6"
            className="sld-flow-load"
          />
          <circle cx="296" cy="286" r="3.5" fill={sldPalette.wireBase} />

          {/* --- FEEDER 2: ENTERPRISE & STORAGE (x=580) --- */}
          <line
            x1="580"
            y1="206"
            x2="580"
            y2="220"
            stroke={getThermalColor(f2Load.ratio)}
            strokeWidth="3"
            style={f2Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="580"
            y1="256"
            x2="580"
            y2="304"
            stroke={getThermalColor(f2Load.ratio)}
            strokeWidth="3"
            style={f2Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          {bessSpeed > 0 && (
            <line
              x1="580"
              y1="256"
              x2="580"
              y2="304"
              stroke={bessKw > 0 ? sldPalette.amberFlow : sldPalette.cyan}
              strokeWidth="2"
              strokeDasharray="6 6"
              className="sld-flow-bess"
            />
          )}
          <g
            onClick={() => feeder2 && onSelectNode(feeder2)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="505"
              y="220"
              width="150"
              height="36"
              rx="5"
              fill={sldPalette.nodeFill}
              stroke={getThermalColor(f2Load.ratio)}
              strokeWidth="1.2"
            />
            <text x="580" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
              Feeder 2 (Enterprise)
            </text>
            <text x="580" y="248" fill={getThermalColor(f2Load.ratio)} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
              {f2Load.pct.toFixed(0)}% Thermal ({f2Load.currentA.toFixed(0)}A)
            </text>
          </g>

          {/* Line from BESS (bottom y=418) to Enterprise Load (x=436, y=486) */}
          <path
            d="M 580 418 L 580 456 L 436 456 L 436 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2"
          />
          <path
            d="M 580 418 L 580 456 L 436 456 L 436 486"
            fill="none"
            stroke={sldPalette.blue}
            strokeWidth="2"
            strokeDasharray="6 6"
            className="sld-flow-load"
          />

          {/* --- FEEDER 3: EV HUB & HOSPITALITY (x=864) --- */}
          <line
            x1="864"
            y1="194"
            x2="864"
            y2="220"
            stroke={getThermalColor(f3Load.ratio)}
            strokeWidth="3"
            style={f3Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <line
            x1="864"
            y1="256"
            x2="864"
            y2="456"
            stroke={getThermalColor(f3Load.ratio)}
            strokeWidth="3"
            style={f3Load.ratio >= 0.85 ? { animation: 'sldPulseAlarm 1.5s infinite' } : undefined}
          />
          <g
            onClick={() => feeder3 && onSelectNode(feeder3)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="789"
              y="220"
              width="150"
              height="36"
              rx="5"
              fill={sldPalette.nodeFill}
              stroke={getThermalColor(f3Load.ratio)}
              strokeWidth="1.2"
            />
            <text x="864" y="235" fill={sldPalette.textPrimary} fontSize="10" fontWeight="600" textAnchor="middle">
              Feeder 3 (Transit)
            </text>
            <text x="864" y="248" fill={getThermalColor(f3Load.ratio)} fontSize="9" fontFamily="var(--font-mono)" textAnchor="middle">
              {f3Load.pct.toFixed(0)}% Thermal ({f3Load.currentA.toFixed(0)}A)
            </text>
          </g>

          {/* Branch: Feeder 3 -> EV Hub (x=720, y=486) */}
          <path
            d="M 864 456 L 720 456 L 720 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2"
          />
          {evLoadKw > 10 && (
            <path
              d="M 864 256 L 864 456 L 720 456 L 720 486"
              fill="none"
              stroke={sldPalette.purple}
              strokeWidth="2"
              strokeDasharray="6 6"
              className="sld-flow-ev"
            />
          )}

          {/* Branch: Feeder 3 -> Hospitality Load (x=1006, y=486) */}
          <path
            d="M 864 456 L 1006 456 L 1006 486"
            fill="none"
            stroke={sldPalette.wireBase}
            strokeWidth="2"
          />
          <path
            d="M 864 256 L 864 456 L 1006 456 L 1006 486"
            fill="none"
            stroke={sldPalette.blue}
            strokeWidth="2"
            strokeDasharray="6 6"
            className="sld-flow-load"
          />
          <circle cx="864" cy="456" r="3.5" fill={sldPalette.wireBase} />

          {/* ========================================================================= */}
          {/* SECTION 4: DISTRIBUTED ENERGY RESOURCE (DER) NODES                        */}
          {/* ========================================================================= */}

          {/* 1. ROOFTOP SOLAR PV NODE (x=24..252, y=304..414) */}
          <g
            onClick={() => solarNode && onSelectNode(solarNode)}
            onMouseEnter={() => setHoveredNodeId(solarNode?.nodeId || 'SOLAR')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="24"
              y="304"
              width="228"
              height="110"
              rx="6"
              fill={selectedNodeId === solarNode?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === solarNode?.nodeId ? sldPalette.green : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === solarNode?.nodeId ? 2 : 1}
              filter={selectedNodeId === solarNode?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="38" y="316" width="18" height="18">
              <Sun size={16} color={sldPalette.green} />
            </foreignObject>
            <text x="62" y="328" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              Rooftop Solar PV
            </text>
            <text x="62" y="340" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
              1.2 MWp Smart Inverter
            </text>

            <text x="40" y="364" fill={sldPalette.textMuted} fontSize="9.5">
              Generation
            </text>
            <text x="236" y="364" fill={sldPalette.green} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {solarGenKw.toFixed(0)} kW
            </text>

            <text x="40" y="382" fill={sldPalette.textMuted} fontSize="9.5">
              Irradiance
            </text>
            <text x="236" y="382" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              {solarTelem?.deviceMetrics?.solarIrradianceWm2 ?? (solarGenKw > 50 ? 820 : 0)} W/m²
            </text>

            <text x="40" y="400" fill={sldPalette.textMuted} fontSize="9.5">
              Inverter
            </text>
            <text x="236" y="400" fill={sldPalette.blue} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              IEEE 1547 Mode
            </text>
          </g>

          {/* 2. BESS BATTERY ENERGY STORAGE NODE (x=440..720, y=304..418) */}
          <g
            onClick={() => bessNode && onSelectNode(bessNode)}
            onMouseEnter={() => setHoveredNodeId(bessNode?.nodeId || 'BESS')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="440"
              y="304"
              width="280"
              height="114"
              rx="6"
              fill={selectedNodeId === bessNode?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === bessNode?.nodeId ? sldPalette.purple : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === bessNode?.nodeId ? 2 : 1}
              filter={selectedNodeId === bessNode?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="454" y="316" width="18" height="18">
              <BatteryCharging size={16} color={sldPalette.purple} />
            </foreignObject>
            <text x="478" y="328" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              Substation Support BESS
            </text>
            <rect
              x="634"
              y="316"
              width="72"
              height="16"
              rx="3"
              fill={bessKw > 15 ? 'rgba(245, 158, 11, 0.16)' : bessKw < -15 ? 'rgba(34, 211, 238, 0.16)' : 'rgba(148, 163, 184, 0.16)'}
              stroke={bessKw > 15 ? sldPalette.amberFlow : bessKw < -15 ? sldPalette.cyan : sldPalette.textMuted}
              strokeWidth="0.8"
            />
            <text
              x="670"
              y="327"
              fill={bessKw > 15 ? sldPalette.amber : bessKw < -15 ? sldPalette.cyan : sldPalette.textSecondary}
              fontSize="8"
              fontFamily="var(--font-mono)"
              fontWeight="700"
              textAnchor="middle"
            >
              {bessMode}
            </text>

            <text x="456" y="350" fill={sldPalette.textMuted} fontSize="9.5">
              BESS Power
            </text>
            <text
              x="704"
              y="350"
              fill={bessKw > 0 ? sldPalette.amber : bessKw < 0 ? sldPalette.cyan : sldPalette.textSecondary}
              fontSize="10.5"
              fontFamily="var(--font-mono)"
              fontWeight="700"
              textAnchor="end"
            >
              {Math.abs(bessKw).toFixed(0)} kW {bessKw > 0 ? '(Peak Shave)' : bessKw < 0 ? '(Charging)' : ''}
            </text>

            <text x="456" y="370" fill={sldPalette.textMuted} fontSize="9.5">
              State of Charge
            </text>
            <text x="704" y="370" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" fontWeight="600" textAnchor="end">
              {bessSoCPct.toFixed(1)}% ({(bessSoCPct * 20).toFixed(0)} kWh)
            </text>
            <rect x="456" y="377" width="248" height="7" rx="3.5" fill={sldPalette.socTrack} />
            <rect
              x="456"
              y="377"
              width={Math.max(4, Math.min(248, 248 * (bessSoCPct / 100)))}
              height="7"
              rx="3.5"
              fill={bessSoCPct < 20 ? '#F43F5E' : bessSoCPct > 85 ? sldPalette.green : sldPalette.blue}
            />

            <text x="456" y="403" fill={sldPalette.textMuted} fontSize="9.5">
              Interlocks
            </text>
            <text x="704" y="403" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              Voltage/Slew OK (OpenADR 2.0b)
            </text>
          </g>

          {/* ========================================================================= */}
          {/* SECTION 5: COMMERCIAL LOADS & EV FAST-CHARGING PLAZA                      */}
          {/* ========================================================================= */}

          {/* 1. COMMERCIAL RETAIL LOAD NODE (x=24..280, y=486..594) */}
          <g
            onClick={() => buildingNodes[0] && onSelectNode(buildingNodes[0])}
            onMouseEnter={() => setHoveredNodeId(buildingNodes[0]?.nodeId || 'BLD-1')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="24"
              y="486"
              width="256"
              height="108"
              rx="6"
              fill={selectedNodeId === buildingNodes[0]?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === buildingNodes[0]?.nodeId ? sldPalette.blue : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === buildingNodes[0]?.nodeId ? 2 : 1}
              filter={selectedNodeId === buildingNodes[0]?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="38" y="498" width="18" height="18">
              <Building2 size={16} color={sldPalette.blue} />
            </foreignObject>
            <text x="62" y="510" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              Commercial Retail Zone
            </text>
            <text x="62" y="522" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
              Phoenix Retail &amp; Mall Complex
            </text>

            <text x="40" y="544" fill={sldPalette.textMuted} fontSize="9.5">
              Active Demand
            </text>
            <text x="264" y="544" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {(microgridSummary?.buildingLoadKw ? microgridSummary.buildingLoadKw * 0.45 : 2450).toFixed(0)} kW
            </text>

            <text x="40" y="562" fill={sldPalette.textMuted} fontSize="9.5">
              Contract Demand
            </text>
            <text x="264" y="562" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              2,500 kW Limit
            </text>

            <text x="40" y="580" fill={sldPalette.textMuted} fontSize="9.5">
              Power Factor
            </text>
            <text x="264" y="580" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              0.98 Lag
            </text>
          </g>

          {/* 2. COMMERCIAL ENTERPRISE LOAD NODE (x=308..564, y=486..594) */}
          <g
            onClick={() => buildingNodes[1] && onSelectNode(buildingNodes[1])}
            onMouseEnter={() => setHoveredNodeId(buildingNodes[1]?.nodeId || 'BLD-2')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="308"
              y="486"
              width="256"
              height="108"
              rx="6"
              fill={selectedNodeId === buildingNodes[1]?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === buildingNodes[1]?.nodeId ? sldPalette.blue : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === buildingNodes[1]?.nodeId ? 2 : 1}
              filter={selectedNodeId === buildingNodes[1]?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="322" y="498" width="18" height="18">
              <Building2 size={16} color={sldPalette.blue} />
            </foreignObject>
            <text x="346" y="510" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              Commercial Enterprise
            </text>
            <text x="346" y="522" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
              Solitaire Business Tech Hub
            </text>

            <text x="324" y="544" fill={sldPalette.textMuted} fontSize="9.5">
              Active Demand
            </text>
            <text x="548" y="544" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {(microgridSummary?.buildingLoadKw ? microgridSummary.buildingLoadKw * 0.35 : 1820).toFixed(0)} kW
            </text>

            <text x="324" y="562" fill={sldPalette.textMuted} fontSize="9.5">
              Contract Demand
            </text>
            <text x="548" y="562" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              3,000 kW Limit
            </text>

            <text x="324" y="580" fill={sldPalette.textMuted} fontSize="9.5">
              Power Factor
            </text>
            <text x="548" y="580" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              0.99 Lag
            </text>
          </g>

          {/* 3. EV FAST-CHARGING PLAZA NODE (x=592..848, y=486..594) */}
          <g
            onClick={() => evNode && onSelectNode(evNode)}
            onMouseEnter={() => setHoveredNodeId(evNode?.nodeId || 'EV')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="592"
              y="486"
              width="256"
              height="108"
              rx="6"
              fill={selectedNodeId === evNode?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === evNode?.nodeId ? sldPalette.purpleIcon : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === evNode?.nodeId ? 2 : 1}
              filter={selectedNodeId === evNode?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="606" y="498" width="18" height="18">
              <Car size={16} color={sldPalette.purpleIcon} />
            </foreignObject>
            <text x="630" y="510" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              EV DC Fast Plaza
            </text>
            <text x="630" y="522" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
              12 Plugs (60 kW DC Fast)
            </text>

            <text x="608" y="544" fill={sldPalette.textMuted} fontSize="9.5">
              Charging Load
            </text>
            <text x="832" y="544" fill={sldPalette.purple} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {evLoadKw.toFixed(0)} kW
            </text>

            <text x="608" y="562" fill={sldPalette.textMuted} fontSize="9.5">
              Active Plugs
            </text>
            <text x="832" y="562" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              {Math.min(12, Math.max(1, Math.round(evLoadKw / 50.0)))} / 12 Vehicles
            </text>

            <text x="608" y="580" fill={sldPalette.textMuted} fontSize="9.5">
              Protocol
            </text>
            <text x="832" y="580" fill={sldPalette.blue} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              OCPP 2.0.1 Smart
            </text>
          </g>

          {/* 4. COMMERCIAL HOSPITALITY LOAD NODE (x=876..1136, y=486..594) */}
          <g
            onClick={() => buildingNodes[2] && onSelectNode(buildingNodes[2])}
            onMouseEnter={() => setHoveredNodeId(buildingNodes[2]?.nodeId || 'BLD-3')}
            onMouseLeave={() => setHoveredNodeId(null)}
            style={{ cursor: 'pointer' }}
          >
            <rect
              x="876"
              y="486"
              width="260"
              height="108"
              rx="6"
              fill={selectedNodeId === buildingNodes[2]?.nodeId ? sldPalette.nodeSelectedFill : sldPalette.nodeFill}
              stroke={selectedNodeId === buildingNodes[2]?.nodeId ? sldPalette.blue : sldPalette.nodeStroke}
              strokeWidth={selectedNodeId === buildingNodes[2]?.nodeId ? 2 : 1}
              filter={selectedNodeId === buildingNodes[2]?.nodeId ? 'url(#sld-glow)' : undefined}
            />
            <foreignObject x="890" y="498" width="18" height="18">
              <Building2 size={16} color={sldPalette.blue} />
            </foreignObject>
            <text x="914" y="510" fill={sldPalette.textPrimary} fontSize="11.5" fontWeight="700">
              Hospitality Zone
            </text>
            <text x="914" y="522" fill={sldPalette.textMuted} fontSize="8.5" fontFamily="var(--font-mono)">
              Hyatt Regency Complex
            </text>

            <text x="892" y="544" fill={sldPalette.textMuted} fontSize="9.5">
              Active Demand
            </text>
            <text x="1120" y="544" fill={sldPalette.blue} fontSize="11" fontFamily="var(--font-mono)" fontWeight="700" textAnchor="end">
              {(microgridSummary?.buildingLoadKw ? microgridSummary.buildingLoadKw * 0.20 : 1380).toFixed(0)} kW
            </text>

            <text x="892" y="562" fill={sldPalette.textMuted} fontSize="9.5">
              Contract Demand
            </text>
            <text x="1120" y="562" fill={sldPalette.textPrimary} fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">
              1,600 kW Limit
            </text>

            <text x="892" y="580" fill={sldPalette.textMuted} fontSize="9.5">
              Power Factor
            </text>
            <text x="1120" y="580" fill={sldPalette.green} fontSize="9.5" fontFamily="var(--font-mono)" textAnchor="end">
              0.97 Lag
            </text>
          </g>
        </svg>
      </div>

      {/* Canvas Bottom Legend & Quick Guidance Strip */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          padding: '10px 18px',
          borderTop: `1px solid ${sldPalette.border}`,
          background: sldPalette.surfaceFooter,
          fontSize: '11px',
          color: sldPalette.textMuted
        }}
      >
        {/* Dynamic Energy Flow Color Legend */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 600, color: sldPalette.textSecondary }}>
            <Activity size={13} color={sldPalette.blue} />
            <span>Dynamic Flow Vectors:</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#818CF8' }} />
            <span>Grid Import</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#34D399' }} />
            <span>Solar Generation</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#FBBF24' }} />
            <span>BESS Discharge</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#22D3EE' }} />
            <span>BESS Charge</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#38BDF8' }} />
            <span>Commercial Load</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#C084FC' }} />
            <span>EV Fast Charging</span>
          </span>
        </div>

        {/* Hover Inspection Callout */}
        {hoveredNodeId && (
          <div style={{ color: sldPalette.blue, fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
            Inspecting: {hoveredNodeId} (Click node to lock telemetry)
          </div>
        )}

        {/* Feeder Thermal Loading Scale */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 600, color: sldPalette.textSecondary }}>
            <Flame size={13} color={sldPalette.amberFlow} />
            <span>Feeder Ampacity:</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#10B981' }} />
            <span>&lt; 70% Nominal</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#F59E0B' }} />
            <span>70-85% Warning</span>
          </span>

          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: '#F43F5E' }} />
            <span>&ge; 85% Overload</span>
          </span>
        </div>
      </div>
    </div>
  );
};
