import React from 'react';
import {
  Zap,
  Gauge,
  Activity,
  Radio,
  Sun,
  BatteryCharging,
  Car,
  Building2,
  GitFork,
  Clock,
  ShieldCheck,
  Percent
} from 'lucide-react';
import { EnergyNodeAsset, EnergyAssetTelemetry } from '../../types/twin';

interface ThreePhaseTelemetryCardProps {
  selectedNode: EnergyNodeAsset | null;
  telemetry: EnergyAssetTelemetry | null;
  isLive?: boolean;
}

export const ThreePhaseTelemetryCard: React.FC<ThreePhaseTelemetryCardProps> = ({
  selectedNode,
  telemetry,
  isLive = true
}) => {
  if (!selectedNode) {
    return (
      <div className="analytics-card" style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '40px' }}>
        <Zap size={32} className="text-muted" style={{ margin: '0 auto 12px' }} />
        <h3 className="card-title" style={{ fontSize: '15px' }}>No Asset Selected</h3>
        <p style={{ fontSize: '12px', color: 'var(--color-text-muted)', maxWidth: '360px', marginTop: '6px', lineHeight: 1.5 }}>
          Select any node in the electrical hierarchy tree on the left to inspect real-time 3-phase AC power physics, frequency stability, and physical asset parameters.
        </p>
      </div>
    );
  }

  const telem = telemetry || selectedNode.telemetry || null;
  const p = typeof telem?.activePowerKw === 'number' ? telem.activePowerKw : null;
  const q = typeof telem?.reactivePowerKvar === 'number' ? telem.reactivePowerKvar : null;
  const s = typeof telem?.apparentPowerKva === 'number' ? telem.apparentPowerKva : null;
  const pf = typeof telem?.powerFactor === 'number' ? telem.powerFactor : null;
  const v = typeof telem?.voltageV === 'number' ? telem.voltageV : null;
  const i = typeof telem?.currentA === 'number' ? telem.currentA : null;
  const freq = typeof telem?.frequencyHz === 'number' ? telem.frequencyHz : null;
  const vUnbalance = typeof telem?.voltageUnbalancePct === 'number' ? telem.voltageUnbalancePct : null;
  const iUnbalance = typeof telem?.currentUnbalancePct === 'number' ? telem.currentUnbalancePct : null;
  const devMetrics = telem?.deviceMetrics || selectedNode.properties || {};
  const nodeProps = selectedNode.properties || {};

  const isSolar = selectedNode.nodeType === 'SOLAR_PV';
  const isBess = selectedNode.nodeType === 'BESS';
  const isEv = selectedNode.nodeType === 'EV_HUB';
  const isBuilding = selectedNode.nodeType === 'BUILDING_LOAD';
  const isFeeder = selectedNode.nodeType === 'FEEDER';
  const isSubstation = selectedNode.nodeType === 'SUBSTATION';

  const pfLabel = pf === null ? '--' : pf >= 0.99 ? 'Unity' : p !== null && p >= 0 ? 'Lagging' : 'Leading';
  const freqStatus = freq === null ? 'Awaiting' : Math.abs(freq - 50.0) <= 0.1 ? 'Normal' : 'Perturbed';
  const effectiveSourceMode = telem?.sourceMode || 'SIMULATION';
  const showLiveBadge = Boolean(telem && isLive && effectiveSourceMode === 'LIVE');

  return (
    <div className="analytics-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Header Info */}
      <div className="analytics-card-header" style={{ marginBottom: 0 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="analytics-heading-icon" aria-hidden="true">
              <Zap size={14} />
            </span>
            <h2
              className="card-title"
              title={selectedNode.name}
              style={{ fontSize: '15px', margin: 0, wordBreak: 'break-word', whiteSpace: 'normal', maxWidth: '100%' }}
            >
              {selectedNode.name}
            </h2>
          </div>
          <span style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--color-text-muted)', marginTop: '4px', display: 'block' }}>
            URN: {selectedNode.nodeId}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {showLiveBadge ? (
            <span className="feeder-status-chip chip-success">
              <span className="dot dot-live" style={{ width: '6px', height: '6px' }} />
              LIVE TELEMETRY
            </span>
          ) : (
            <span className={`provenance-badge ${telem ? 'badge-simulation' : 'badge-invalid'}`}>
              {telem ? `${effectiveSourceMode} TELEMETRY` : 'AWAITING TELEMETRY'}
            </span>
          )}
          <span className="analytics-meta-pill" style={{ fontFamily: 'var(--font-mono)' }}>
            {selectedNode.nominalVoltageKv} kV / {selectedNode.ratedCapacityKva.toLocaleString()} kVA
          </span>
        </div>
      </div>

      {/* Primary 3-Phase AC Metrics Grid */}
      <div className="quick-metrics-row-four three-phase-kpi-grid">
        <div className="metric-box">
          <span className="metric-box-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Active Power (P)</span>
            <Activity size={13} color="var(--color-primary)" />
          </span>
          <span
            className="metric-box-val font-mono"
            style={{
              color: p === null ? 'var(--color-text-muted)' : p < 0 ? 'var(--color-accent-violet)' : isSolar ? 'var(--color-success)' : 'var(--color-text)'
            }}
          >
            {p !== null ? (
              <>
                {p.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <small>kW</small>
              </>
            ) : (
              '-- kW'
            )}
          </span>
          <span className="metric-box-sub">
            {isSolar ? 'Renewable Generation' : isBess && p !== null && p < 0 ? 'Charging Grid Energy' : 'Physical Active Draw'}
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-box-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Reactive Power (Q)</span>
            <Activity size={13} color="var(--color-warning)" />
          </span>
          <span className="metric-box-val font-mono" style={{ color: q !== null ? 'var(--color-warning)' : 'var(--color-text-muted)' }}>
            {q !== null ? (
              <>
                {q.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <small>kVAR</small>
              </>
            ) : (
              '-- kVAR'
            )}
          </span>
          <span className="metric-box-sub">
            Magnetizing / Inverter VARs
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-box-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Apparent Power (S)</span>
            <Gauge size={13} color="var(--color-accent-violet)" />
          </span>
          <span className="metric-box-val font-mono" style={{ color: s !== null ? 'var(--color-accent-violet)' : 'var(--color-text-muted)' }}>
            {s !== null ? (
              <>
                {s.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <small>kVA</small>
              </>
            ) : (
              '-- kVA'
            )}
          </span>
          <span className="metric-box-sub">
            Vector Sum: sqrt(P^2 + Q^2)
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-box-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Power Factor (PF)</span>
            <Percent size={13} color="var(--color-success)" />
          </span>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span
              className="metric-box-val font-mono"
              style={{
                color:
                  pf === null
                    ? 'var(--color-text-muted)'
                    : pf >= 0.95
                      ? 'var(--color-success)'
                      : pf >= 0.90
                        ? 'var(--color-warning)'
                        : 'var(--color-danger)'
              }}
            >
              {pf !== null ? pf.toFixed(3) : '--'}
            </span>
            <span className="analytics-meta-pill" style={{ height: '20px', fontSize: '10.5px', padding: '0 6px' }}>
              {pfLabel}
            </span>
          </div>
          <span className="metric-box-sub">
            Target: &gt;0.95 (IEEE 519)
          </span>
        </div>
      </div>

      {/* Secondary Physical Parameters */}
      <div
        style={{
          background: 'var(--color-surface-subtle)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-sm)',
          padding: '10px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Radio size={14} color="var(--color-primary, #2F81F7)" />
          <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text, #F0F6FC)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Physical 3-Phase Line & Grid Parameters
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
            gap: '12px',
            fontSize: '12px'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Line Voltage (V_L)</span>
            <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
              {v !== null ? `${v.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} V` : '-- V'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Phase Current (I_L)</span>
            <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
              {i !== null ? `${i.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} A` : '-- A'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Grid Frequency (f)</span>
            <span className="font-mono" style={{ fontWeight: 600, color: freq !== null ? 'var(--color-success, #3FB950)' : 'var(--color-text-muted)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              {freq !== null ? `${freq.toFixed(2)} Hz` : '-- Hz'}
              <span style={{ fontSize: '10px', padding: '1px 5px', borderRadius: '4px', background: 'rgba(63, 185, 80, 0.15)', color: freq !== null ? '#3FB950' : 'var(--color-text-muted)' }}>
                {freqStatus}
              </span>
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Voltage Unbalance</span>
            <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
              {vUnbalance !== null ? `${vUnbalance.toFixed(2)}%` : '--'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Current Unbalance</span>
            <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
              {iUnbalance !== null ? `${iUnbalance.toFixed(2)}%` : '--'}
            </span>
          </div>
        </div>
      </div>

      {/* Asset-Specific Domain Drawer */}
      <div
        style={{
          background: 'var(--color-surface-subtle)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-sm)',
          padding: '10px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {isSolar && <Sun size={14} color="#3FB950" />}
          {isBess && <BatteryCharging size={14} color="#BC8CFF" />}
          {isEv && <Car size={14} color="#E879F9" />}
          {isBuilding && <Building2 size={14} color="#38BDF8" />}
          {(isFeeder || isSubstation) && <GitFork size={14} color="#FCD34D" />}
          <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text, #F0F6FC)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Asset Domain Telemetry & Specification
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '12px',
            fontSize: '12px'
          }}
        >
          {isSolar && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Global Solar Irradiance</span>
                <span className="font-mono" style={{ fontWeight: 600, color: '#3FB950', marginTop: '2px' }}>
                  {typeof devMetrics.irradianceWm2 === 'number' ? `${devMetrics.irradianceWm2.toFixed(1)} W/m²` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Smart Inverter Efficiency</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof devMetrics.inverterEfficiencyPct === 'number' ? `${devMetrics.inverterEfficiencyPct.toFixed(1)}%` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Panel Orientation</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {devMetrics.orientation || nodeProps.orientation || '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Grid Code Standard</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {devMetrics.gridCode || nodeProps.gridCode || 'IEEE 1547-2018 Compliant'}
                </span>
              </div>
            </>
          )}

          {isBess && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>State of Charge (SOC)</span>
                <span className="font-mono" style={{ fontWeight: 600, color: '#BC8CFF', marginTop: '2px' }}>
                  {typeof devMetrics.stateOfChargePct === 'number' ? `${devMetrics.stateOfChargePct.toFixed(1)}%` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Operational Mode</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {devMetrics.operatingMode || '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Usable Energy Capacity</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof (devMetrics.usableCapacityKwh ?? nodeProps.usableCapacityKwh) === 'number'
                    ? `${Number(devMetrics.usableCapacityKwh ?? nodeProps.usableCapacityKwh).toLocaleString()} kWh`
                    : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Round-Trip Efficiency</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof (devMetrics.roundTripEfficiencyPct ?? nodeProps.roundTripEfficiencyPct) === 'number'
                    ? `${Number(devMetrics.roundTripEfficiencyPct ?? nodeProps.roundTripEfficiencyPct).toFixed(1)}%`
                    : '--'}
                </span>
              </div>
            </>
          )}

          {isEv && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Active Charging Plugs</span>
                <span className="font-mono" style={{ fontWeight: 600, color: '#E879F9', marginTop: '2px' }}>
                  {typeof devMetrics.activePlugs === 'number'
                    ? `${devMetrics.activePlugs} / ${typeof (devMetrics.totalPlugs ?? nodeProps.totalPlugs) === 'number' ? (devMetrics.totalPlugs ?? nodeProps.totalPlugs) : '--'} Plugs`
                    : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Plaza Utilization</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof devMetrics.utilizationRatePct === 'number' ? `${devMetrics.utilizationRatePct.toFixed(1)}%` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Charger Protocol</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {devMetrics.chargerProtocol || nodeProps.chargerProtocol || 'OCPP 2.0.1 Smart Charging'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Smart Curtailment Flag</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof devMetrics.smartThrottlingActive === 'boolean'
                    ? (devMetrics.smartThrottlingActive ? 'ACTIVE (THROTTLED)' : 'INACTIVE (FULL CHARGE)')
                    : '--'}
                </span>
              </div>
            </>
          )}

          {isBuilding && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>HVAC Chiller Load</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof devMetrics.hvacLoadKw === 'number' ? `${devMetrics.hvacLoadKw.toFixed(1)} kW` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Lighting & Ventilation</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof devMetrics.lightingLoadKw === 'number' ? `${devMetrics.lightingLoadKw.toFixed(1)} kW` : '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Building Category</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {devMetrics.category || nodeProps.category || '--'}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Contract Demand</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {typeof (devMetrics.contractDemandKW ?? nodeProps.contractDemandKW) === 'number'
                    ? `${Number(devMetrics.contractDemandKW ?? nodeProps.contractDemandKW).toLocaleString()} kW`
                    : '--'}
                </span>
              </div>
            </>
          )}

          {(isFeeder || isSubstation) && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Feeder Rated Capacity</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {selectedNode.ratedCapacityKva.toLocaleString()} kVA
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Rated Maximum Current</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  {selectedNode.ratedCurrentAmps.toFixed(1)} A
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '11px' }}>Cable Specification</span>
                <span className="font-mono" style={{ fontWeight: 600, color: 'var(--color-text, #F0F6FC)', marginTop: '2px' }}>
                  3C x 300 mm² XLPE AL
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span>SCADA Telemetry Status</span>
            <span className="font-mono" style={{ fontWeight: 600, color: telem ? 'var(--color-success, #3FB950)' : 'var(--color-text-muted)', marginTop: '2px' }}>
              {telem ? `${telem.qualityStatus} (IEC 60870-5-104)` : 'AWAITING TELEMETRY'}
            </span>
          </div>
        </>
      )}
    </div>
  </div>

  {/* Provenance & Data Honesty Footer */}
  <div
    style={{
      marginTop: 'auto',
      paddingTop: '10px',
      borderTop: '1px solid var(--color-border)',
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      fontSize: '11px',
      color: 'var(--color-text-muted)',
      fontFamily: 'var(--font-mono)'
    }}
  >
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
        <ShieldCheck size={13} color="var(--color-primary, #2F81F7)" />
        Mode: {telem ? effectiveSourceMode : 'AWAITING'}
      </span>
      <span>•</span>
      <span>Status: {telem?.qualityStatus || 'UNAVAILABLE'}</span>
    </div>

    <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
      <Clock size={12} color="var(--color-text-muted)" />
      <span>Observed: {telem?.observedAt ? new Date(telem.observedAt).toLocaleTimeString() : 'Awaiting telemetry'}</span>
    </div>
  </div>
    </div>
  );
};
