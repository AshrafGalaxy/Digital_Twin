import React from 'react';
import { Radio, Zap } from 'lucide-react';

interface MapLegendProps {
  isDrawerOpen?: boolean;
  isComparisonMode?: boolean;
  is3DMode?: boolean;
}

export const MapLegend: React.FC<MapLegendProps> = ({
  isDrawerOpen = false,
  isComparisonMode = false,
  is3DMode = false
}) => {
  return (
    <aside
      className={`map-legend ${isDrawerOpen ? (isComparisonMode ? 'drawer-comparison-open' : 'drawer-open') : ''} ${is3DMode ? 'in-3d-mode' : ''}`}
      aria-label="Corridor Traffic Velocity Legend"
    >
      <div className="legend-pill-row">
        <div className="legend-item" title="Normal flow: speed above 35 km/h">
          <span className="legend-dot" style={{ backgroundColor: '#3FB950' }} aria-hidden="true" />
          <span className="font-mono">&gt; 35 km/h</span>
        </div>

        <div className="legend-item" title="Moderate flow: speed between 20 and 35 km/h">
          <span className="legend-dot" style={{ backgroundColor: '#D29922' }} aria-hidden="true" />
          <span className="font-mono">20-35</span>
        </div>

        <div className="legend-item" title="Congested or spillback: speed under 20 km/h">
          <span className="legend-dot" style={{ backgroundColor: '#F85149' }} aria-hidden="true" />
          <span className="font-mono">&lt; 20</span>
        </div>

        <span className="legend-pill-divider" aria-hidden="true" />

        <div className="legend-asset-chips">
          <span className="legend-asset-chip" title="Signalized intersection controller">
            <Radio size={11} aria-hidden="true" color="#38BDF8" />
            <span>Signals</span>
          </span>
          <span className="legend-asset-chip" title="Commercial building energy telemetry">
            <Zap size={11} aria-hidden="true" color="#F0883E" />
            <span>Energy</span>
          </span>
        </div>
      </div>
    </aside>
  );
};
