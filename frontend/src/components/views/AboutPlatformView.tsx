import React, { useMemo, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {
  BookOpen,
  Cpu,
  FunctionSquare,
  GitBranch,
  Layers,
  Map,
  Car,
  Zap,
  CloudSun,
  Sliders,
  ShieldAlert,
  FileText,
  Server,
  ShieldCheck,
  ArrowRight,
  Lock
} from 'lucide-react';
import { ROLE_ALLOWED_TABS, TabId } from '../Header';
import { MunicipalRole } from '../../types/twin';

interface AboutPlatformViewProps {
  userRole?: MunicipalRole;
  onNavigateTab?: (tab: TabId) => void;
}

type GuideSectionId = 'pipeline' | 'pages' | 'equations' | 'numbers' | 'advisories';

interface UiPartDetail {
  part: string;
  tag: string;
  explanation: string;
}

interface PageWalkthroughItem {
  tab: TabId;
  title: string;
  icon: React.ReactNode;
  purpose: string;
  uiParts: UiPartDetail[];
  keyReadouts: string;
}

interface EquationSymbol {
  symbol: string;
  meaning: string;
}

interface EquationItem {
  name: string;
  latex: string;
  symbols: EquationSymbol[];
  explanation: string;
}

interface EquationGroup {
  domain: string;
  categoryPill: string;
  items: EquationItem[];
}

const LatexFormula: React.FC<{ tex: string; ariaLabel?: string }> = ({ tex, ariaLabel }) => {
  const renderedHtml = useMemo(
    () =>
      katex.renderToString(tex, {
        displayMode: true,
        throwOnError: false,
        strict: false
      }),
    [tex]
  );

  return (
    <div
      className="about-equation-latex"
      aria-label={ariaLabel}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
};

const PROVENANCE_MODES = [
  {
    mode: 'LIVE',
    cls: 'badge-live',
    meaning: 'Direct validated telemetry or API feed within freshness window (traffic <= 180s, energy <= 900s).',
    neverClaims: 'Never used for simulation or forecast outputs.'
  },
  {
    mode: 'REPLAY',
    cls: 'badge-replay',
    meaning: 'Historical corridor telemetry replayed in strict chronological sequence for calibration and testing.',
    neverClaims: 'Never labeled as live field sensor telemetry.'
  },
  {
    mode: 'SIMULATION',
    cls: 'badge-simulation',
    meaning: 'Trajectory synthesized by microscopic physics engines (SUMO / TraCI kinematics or thermal simulation).',
    neverClaims: 'Never alters observed twin state or proves real-world commuter outcome.'
  },
  {
    mode: 'PREDICTED',
    cls: 'badge-predicted',
    meaning: 'Statistical machine learning inference (XGBoost point/quantile models with conformal bounds).',
    neverClaims: 'Never presented as an observed field measurement.'
  },
  {
    mode: 'STALE',
    cls: 'badge-stale',
    meaning: 'Previously valid reading whose age exceeded freshness threshold (> 180s traffic, > 900s energy).',
    neverClaims: 'Excluded from fresh operational baseline guarantees.'
  },
  {
    mode: 'INVALID',
    cls: 'badge-critical',
    meaning: 'Rejected during ingestion (e.g., speed outside 0-120 km/h, occupancy outside 0-100%, future timestamps).',
    neverClaims: 'Routed to Quarantine Log; never updates twin state.'
  }
];

const PAGE_WALKTHROUGHS: PageWalkthroughItem[] = [
  {
    tab: 'operations',
    title: 'Operations (Spatial Twin Canvas)',
    icon: <Map size={15} />,
    purpose: 'Interactive geospatial digital twin combining road segments, signalized intersections, transit stops, and grid-coupled facilities onto one synchronized workspace.',
    uiParts: [
      {
        part: 'Corridor Mode & Canvas Switcher',
        tag: 'Top Bar',
        explanation: 'Switches between 2D Mapbox canvas, 3D extruded building view, and Accessible Tabular View without reloading telemetry state.'
      },
      {
        part: 'Layers Popover (Basemap & Overlays)',
        tag: 'Toolbar',
        explanation: 'Toggles Satellite / Standard / Blueprint basemaps plus live spatial overlays: Signal Heads (SPaT rings), Lane Queues, Electrical Nodes, and Transit Crowd markers.'
      },
      {
        part: 'KPI Summary Strip & Legend Pill',
        tag: 'Overlay HUD',
        explanation: 'Displays active corridor average speed (km/h), total active vehicles, congested links, and speed color encoding (Green >= 35 km/h, Amber 20-35, Red < 20).'
      },
      {
        part: 'Entity Detail & Comparison Drawer',
        tag: 'Right Panel',
        explanation: 'Opens when clicking any intersection, road segment, or facility. Shows live telemetry, active phase timing, provenance tag, and side-by-side comparison mode.'
      }
    ],
    keyReadouts: 'Every asset click updates entity provenance and lets you jump directly to Segment Analytics or Advisory inspection.'
  },
  {
    tab: 'traffic',
    title: 'Traffic Analytics',
    icon: <Car size={15} />,
    purpose: 'Detailed arterial mobility console combining signal phase monitoring, short-horizon XGBoost forecasts, explainable drivers, and constrained signal timing plans.',
    uiParts: [
      {
        part: 'Corridor Traffic Metric Row & Segment Selector',
        tag: 'KPI Strip',
        explanation: 'Aggregates average corridor speed, peak volume (veh/h), saturation occupancy (%), and worst Level of Service (LOS A-F). Selecting a segment scopes all downstream cards.'
      },
      {
        part: 'Real-Time Signal Phase & Timing (SPaT) Monitor',
        tag: 'Controller Card',
        explanation: 'Shows current active movement phase (NS/EW/Protected Left), remaining green countdown ring, yellow/all-red clearance, and degree-of-saturation bars.'
      },
      {
        part: 'Live State & Predictive Inference',
        tag: 'ML Forecast',
        explanation: 'Plots 15-minute forecasted segment speed with shaded 80% / 90% conformal confidence bands plus signed (+/-) TreeSHAP bars explaining which lag or peak-hour feature moved the forecast.'
      },
      {
        part: 'Corridor Segment Health & Rankings Table',
        tag: 'Diagnostics',
        explanation: 'Ranks every directional arterial link by speed deficit, LOS grade, occupancy, and bottleneck priority so congested legs stand out immediately.'
      }
    ],
    keyReadouts: 'Compare observed speed vs. 15m predicted band; positive TreeSHAP bars accelerate predicted flow, negative bars push speed down.'
  },
  {
    tab: 'energy',
    title: 'Energy Analytics',
    icon: <Zap size={15} />,
    purpose: 'Three-phase AC electrical network twin coupling utility substations, distributed solar PV, battery storage (BESS), feeder thermal limits, and commercial HVAC zones.',
    uiParts: [
      {
        part: 'Electrical KPI Banner & Sub-Tab Switcher',
        tag: 'Top Banner',
        explanation: 'Tracks total site load (kW), power factor, transformer loading %, and switches between Topology & 3-Phase Telemetry vs. Thermal Comfort & Setback Heatmap.'
      },
      {
        part: 'Interactive Single-Line Diagram (SLD) & Hierarchy Tree',
        tag: 'Topology Canvas',
        explanation: 'Visualizes substation -> main feeder -> transformer -> rooftop solar / BESS / chiller branches. Clicking any node focuses the telemetry card on that asset.'
      },
      {
        part: '3-Phase AC Telemetry & Feeder Thermal Loading Cards',
        tag: 'Physics Panel',
        explanation: 'Reports Phase A/B/C line currents, bus voltage deviation, I^2*R line losses, ampacity loading ratio (<75% Nominal, 75-90% Warning, >=90% Critical), and kW headroom.'
      },
      {
        part: '60-Minute Predictive Demand & Diurnal Profile',
        tag: 'Forecast & DR',
        explanation: 'Compares 60m predicted kW demand against baseline load profiles and triggers advisory Demand Response curtailment workflows (OpenADR / Modbus work orders).'
      }
    ],
    keyReadouts: 'Kirchhoff conservation always holds across buses: Utility Import + Solar + BESS must equal Loads + Conductor Losses.'
  },
  {
    tab: 'environment',
    title: 'Environment Context',
    icon: <CloudSun size={15} />,
    purpose: 'Atmospheric pollutant and meteorological monitor tracking air quality indices alongside statistical outlier detection.',
    uiParts: [
      {
        part: 'Environmental Context KPI Row',
        tag: 'KPI Strip',
        explanation: 'Summarizes PM2.5 (ug/m^3), PM10 (ug/m^3), aggregate AQI category, ambient temperature (deg C), and humidity with explicit data source badges.'
      },
      {
        part: 'Particulate & Gaseous Concentrations Panel',
        tag: 'Time Series',
        explanation: 'Displays observed regional monitoring station curves side-by-side with corridor street-canyon context readings without conflating city-wide stations with roadside probes.'
      },
      {
        part: 'Atmospheric Anomaly Engine (Isolation Forest)',
        tag: 'Anomaly Card',
        explanation: 'Evaluates multivariate spikes using Isolation Forest + Z-score checks. Breaches raise an advisory flag and synthesize a reviewable REC-ENV-ANOMALY-* record.'
      },
      {
        part: 'Regional Attribution Caveat Popover',
        tag: 'Transparency',
        explanation: 'Documents geographic distance and sensor provenance boundaries whenever city-level station observations proxy arterial microclimate conditions.'
      }
    ],
    keyReadouts: 'Watch AQI threshold crossings and Isolation Forest anomaly flags to spot stagnation or high-particulate corridor intervals.'
  },
  {
    tab: 'scenarios',
    title: 'Scenario Studio',
    icon: <Sliders size={15} />,
    purpose: 'Controlled counterfactual sandbox that simulates proposed traffic interventions against a fixed-time baseline using microscopic simulation physics before any advisory is drafted.',
    uiParts: [
      {
        part: 'Intervention Parameters Panel & Recent Runs List',
        tag: 'Left Control',
        explanation: 'Selects approved scenario templates (SCEN-INT-01 Signal Optimization, SCEN-INT-02 Coordination, SCEN-TSP-01 Transit Priority), tunes green extension/offset/demand/seed sliders, and reloads prior RUN-* records.'
      },
      {
        part: 'Comparative KPI Evaluation Table',
        tag: 'Comparison',
        explanation: 'Places Baseline (SCEN-BASE-01) next to Scenario output across Average Delay (s/veh), P95 Queue Length (m), and Corridor Throughput (veh/h), computing exact +/- absolute and % deltas.'
      },
      {
        part: 'Propose Advisory Intervention Modal',
        tag: 'Governance Bridge',
        explanation: 'Packages verified simulation KPI deltas and safety constraint checks into a persistent REC-SCEN-* dossier routed to the Recommendations queue.'
      }
    ],
    keyReadouts: 'A negative delay or queue delta (-s / -%) indicates congestion improvement; positive throughput delta (+%) indicates more vehicles cleared per hour.'
  },
  {
    tab: 'recommendations',
    title: 'Recommendations & Governance',
    icon: <ShieldAlert size={15} />,
    purpose: 'Human-in-the-loop decision queue aggregating advisories across Traffic, Energy, Environment, and Scenarios with mandatory dual-officer verification.',
    uiParts: [
      {
        part: 'Severity Summary Cards & View Mode Switch',
        tag: 'Top Controls',
        explanation: 'Counts Active, Critical, Warning, and Scenario-derived dossiers and toggles between the Active Decision Queue and the immutable Dispatch Audit Trail.'
      },
      {
        part: 'Active Advisory Decision Queue Table',
        tag: 'Compact Queue',
        explanation: 'Lists Domain, Severity, Status, Target Entity, Parameter Delta (e.g. 18.0 -> 11.0 s), and action buttons: Inspect (full dossier) or Authorize.'
      },
      {
        part: 'Advisory Dossier Modal (Inspect)',
        tag: 'Detail Modal',
        explanation: 'Displays the plain-English action rationale, baseline vs. recommended delta, projected impact, statutory safety checklist ticks, telemetry evidence, and audit log.'
      },
      {
        part: 'Dual-Control Operator Authorization Workflow',
        tag: 'Sign-Off Modal',
        explanation: 'Requires primary officer notes plus a distinct concurring supervisor credential before sealing a SHA-256 tamper-evident MDO-* or EDO-* work order.'
      }
    ],
    keyReadouts: 'Authorizing here records governance sign-off only; field controllers and switchgear remain isolated under strict non-actuation rules.'
  },
  {
    tab: 'evaluation',
    title: 'Evaluation & Reports',
    icon: <FileText size={15} />,
    purpose: 'Audit console benchmarking machine learning forecasts honestly on held-out chronological data alongside uncertainty coverage and executive export.',
    uiParts: [
      {
        part: 'Horizon KPI Cards (15m / 30m / 60m & Coverage)',
        tag: 'Top Metrics',
        explanation: 'Shows Gain vs. Persistence for trained models (e.g. +32.4% at 15m speed) and explicitly marks untrained horizons (30m/60m traffic speed) as Unavailable / NO MODEL.'
      },
      {
        part: 'Chronological Holdout Model Benchmarks Table',
        tag: 'Metrics Table',
        explanation: 'Compares Model MAE and RMSE directly against the naive Persistence baseline on the final 10% holdout window, alongside Skill Score and unfloored R^2.'
      },
      {
        part: 'Conformal Uncertainty Calibration Bars',
        tag: 'Reliability',
        explanation: 'Verifies whether empirical test coverage matches target 80% / 90% prediction bands and reports exact +/- error half-widths.'
      },
      {
        part: 'Executive Briefing Preview, Markdown Source & Asset Audit',
        tag: 'Export & Scope',
        explanation: 'Renders the formatted municipal summary, raw downloadable .md / .json report, telemetry provenance counts, and configured physical corridor asset inventory.'
      }
    ],
    keyReadouts: 'Always inspect both Model MAE vs. Persistence MAE; a model is useful only when Skill > 0 and Gain vs. Base is positive.'
  },
  {
    tab: 'health',
    title: 'System & Data Health',
    icon: <Server size={15} />,
    purpose: 'Operational diagnostics tracking ingestion validation, quarantined records, distribution drift, and network study area registration.',
    uiParts: [
      {
        part: 'Subsystem Connectivity & Freshness Strip',
        tag: 'Status Header',
        explanation: 'Monitors database health, API latency, WebSocket stream heartbeat, and sensor freshness windows across corridor streams.'
      },
      {
        part: 'Telemetry Ingestion & Quality Validation Panel',
        tag: 'Quarantine Log',
        explanation: 'Surfaces rejected payloads violating physical bounds (speed > 120 km/h, negative flow, future timestamps) with rejection reasons so bad data never corrupts twin state.'
      },
      {
        part: 'Feature Drift (PSI) Diagnostic Matrix',
        tag: 'ML Stability',
        explanation: 'Compares incoming live feature distributions against the training reference window using Population Stability Index (<0.10 Stable, 0.10-0.25 Warning, >=0.25 Drift).'
      },
      {
        part: 'Dataset Governance & Study Area Provisioning',
        tag: 'Data Catalog',
        explanation: 'Lists licensed calibration datasets with explicit scope caveats and opens the Study Area onboarding inspector for municipal topologies.'
      }
    ],
    keyReadouts: 'Any PSI >= 0.25 or spike in Quarantine rejections signals sensor calibration shift or pipeline schema mismatch needing review.'
  }
];

const EQUATION_GROUPS: EquationGroup[] = [
  {
    domain: 'Signal Timing Optimization (Webster Constrained)',
    categoryPill: 'INTERSECTION KINEMATICS',
    items: [
      {
        name: 'Phase Flow Ratio & Critical Sum',
        latex: String.raw`\begin{aligned} y_j &= \frac{q_j}{S_j}, & Y &= \sum_{j \in \mathcal{C}} y_j \end{aligned}`,
        symbols: [
          { symbol: 'q_j', meaning: 'Arrival flow on phase j (veh/h)' },
          { symbol: 'S_j', meaning: 'Saturation flow rate (default 1800 veh/h/lane)' },
          { symbol: 'y_j', meaning: 'Phase utilization demand ratio' },
          { symbol: 'Y', meaning: 'Critical phase sum across intersection' }
        ],
        explanation: 'Divides each phase demand by lane saturation capacity and sums the critical conflict group to quantify intersection congestion pressure.'
      },
      {
        name: 'Optimal Cycle Length (C₀)',
        latex: String.raw`C_0 = \min\!\left(150,\; \max\!\left(60,\; \frac{1.5\,L + 5}{1 - Y}\right)\right) \quad [\text{s}]`,
        symbols: [
          { symbol: 'C_0', meaning: 'Optimal total signal cycle length (seconds)' },
          { symbol: 'L', meaning: 'Total lost time per cycle (yellow + all-red clearance)' },
          { symbol: '1 - Y', meaning: 'Remaining effective green capacity margin' }
        ],
        explanation: 'Webster delay-minimization formula bounded strictly to [60 s, 150 s] so cycle timings neither starve clearance phases nor induce excessive cross-street waiting.'
      },
      {
        name: 'Phase Green Split & Statutory Safety Bounds',
        latex: String.raw`\begin{aligned} g_j &= \frac{y_j}{Y}\,(C_0 - L), & g_{\text{ped}} &\ge 4.0 + \frac{w_{\text{cross}}}{1.2}, & x_j &= \frac{q_j\,C_0}{S_j\,g_j} \le 0.85 \end{aligned}`,
        symbols: [
          { symbol: 'g_j', meaning: 'Allocated effective green split for phase j (s)' },
          { symbol: 'w_cross', meaning: 'Crosswalk distance (m) walked at 1.2 m/s' },
          { symbol: 'x_j', meaning: 'Degree of saturation capped at 0.85' }
        ],
        explanation: 'Distributes available green proportional to phase demand while enforcing mandatory pedestrian crossing times, minimum green floors, and non-oversaturation margins.'
      }
    ]
  },
  {
    domain: '3-Phase AC Distribution & Thermal Balance',
    categoryPill: 'ELECTRICAL NETWORK PHYSICS',
    items: [
      {
        name: 'Kirchhoff Active Power Conservation',
        latex: String.raw`P_{\text{grid}} + P_{\text{solar}} + P_{\text{bess}} = P_{\text{loads}} + P_{\text{losses}} \quad [\text{kW}]`,
        symbols: [
          { symbol: 'P_grid', meaning: 'Utility substation active import (kW)' },
          { symbol: 'P_solar', meaning: 'On-site solar PV active generation (kW)' },
          { symbol: 'P_bess', meaning: 'Battery discharge (+) or charge (-) power (kW)' },
          { symbol: 'P_loads + P_losses', meaning: 'Metered facility loads plus conductor heat losses (kW)' }
        ],
        explanation: 'First-law energy conservation enforced across every bus node: supplied power always equals consumed facility demand plus resistive distribution losses.'
      },
      {
        name: '3-Phase Technical Conductor Loss',
        latex: String.raw`P_{\text{loss}} = \frac{3\,I_{\text{actual}}^{2}\,R}{1000} \quad [\text{kW}]`,
        symbols: [
          { symbol: 'I_actual', meaning: 'Measured RMS per-phase current (A)' },
          { symbol: 'R', meaning: 'Effective conductor resistance per phase (0.065 Ohm default XLPE)' }
        ],
        explanation: 'Models resistive Joule heating losses along balanced 3-phase feeder cables, rising quadratically as line current climbs during peak chiller or EV demand.'
      },
      {
        name: 'Ampacity Thermal Ratio & Capacity Headroom',
        latex: String.raw`\begin{aligned} \rho_{\text{amp}} &= \frac{I_{\text{actual}}}{I_{\text{rated}}}, & H_{\text{kW}} &= \frac{\sqrt{3}\,V_{\text{line}}\,\max(0,\,I_{\text{rated}} - I_{\text{actual}})\,\text{PF}}{1000} \quad [\text{kW}] \end{aligned}`,
        symbols: [
          { symbol: 'I_rated', meaning: 'Continuous thermal ampacity limit of feeder (A)' },
          { symbol: 'rho_amp', meaning: 'Thermal load ratio (<0.75 Nominal, 0.75-0.90 Warning, >=0.90 Critical)' },
          { symbol: 'V_line', meaning: 'Line-to-line RMS feeder voltage (V)' },
          { symbol: 'PF', meaning: 'Operating power factor (cos phi)' }
        ],
        explanation: 'Monitors conductor thermal stress thresholds and converts remaining current margin directly into available active kilowatt capacity headroom.'
      }
    ]
  },
  {
    domain: 'Forecasting Benchmarks, Uncertainty & Drift',
    categoryPill: 'STATISTICAL VERIFICATION',
    items: [
      {
        name: 'Persistence Baseline & Gain vs Base',
        latex: String.raw`\begin{aligned} \hat{y}_{\text{pers}}(t + h) &= y(t), & \text{Gain}_{\text{pct}} &= \left(\frac{\text{MAE}_{\text{pers}} - \text{MAE}_{\text{model}}}{\text{MAE}_{\text{pers}}}\right) \times 100\% \end{aligned}`,
        symbols: [
          { symbol: 'y(t)', meaning: 'Current observed value carried forward across horizon h' },
          { symbol: 'MAE', meaning: 'Mean Absolute Error measured on the 10% holdout test split' },
          { symbol: 'Gain_pct', meaning: 'Percentage error reduction relative to naive persistence' }
        ],
        explanation: 'Tests whether the trained ML forecaster genuinely beats carrying forward the last known measurement; positive Gain (e.g. +32.4%) proves measurable forecast skill.'
      },
      {
        name: 'Forecast Skill Score & Unfloored Coefficient of Determination',
        latex: String.raw`\begin{aligned} \text{Skill} &= \max\!\left(-1.0,\; 1 - \frac{\text{MAE}_{\text{model}}}{\text{MAE}_{\text{pers}}}\right), & R^{2} &= 1 - \frac{\sum_{i}(y_i - \hat{y}_i)^2}{\sum_{i}(y_i - \bar{y})^2} \end{aligned}`,
        symbols: [
          { symbol: 'Skill', meaning: '0 equals baseline persistence, 1 denotes zero forecast error' },
          { symbol: 'y_bar', meaning: 'Mean outcome across the chronological test window' },
          { symbol: 'R^2', meaning: 'Unfloored explained variance metric (negative if worse than test mean)' }
        ],
        explanation: 'Leaves R^2 unfloored so poor models are exposed transparently rather than clamped to zero, while Skill normalizes MAE lift across corridors.'
      },
      {
        name: 'Split Conformal Prediction Interval & Feature Drift (PSI)',
        latex: String.raw`\begin{aligned} k &= \left\lceil (n + 1)(1 - \alpha) \right\rceil, & q_{\alpha} &= |y_{\text{val}} - \hat{y}_{\text{val}}|_{(k)}, & \text{PSI} &= \sum_{b=1}^{B} \left(p_b^{\text{curr}} - p_b^{\text{ref}}\right)\ln\!\left(\frac{p_b^{\text{curr}}}{p_b^{\text{ref}}}\right) \end{aligned}`,
        symbols: [
          { symbol: 'alpha', meaning: 'Allowed miscoverage rate (0.10 yields 90% prediction interval)' },
          { symbol: 'q_alpha', meaning: 'k-th smallest absolute residual yielding +/- interval half-width' },
          { symbol: 'p_b', meaning: 'Share of observations falling inside histogram bin b' },
          { symbol: 'PSI', meaning: 'Drift score (<0.10 Stable, 0.10-0.25 Warning, >=0.25 Drift)' }
        ],
        explanation: 'Split Conformal calibration guarantees empirical +/- error bounds on held-out calibration residuals, while PSI alerts operators when live distributions shift away from training data.'
      }
    ]
  }
];

const NUMBERS_DECODER = [
  {
    token: '+32.4% (Gain vs Base)',
    where: 'Evaluation & Reports (15m Horizon Speed / Table)',
    meaning: 'Positive error reduction compared to the naive persistence baseline. Higher positive values indicate stronger forecasting lift.'
  },
  {
    token: 'Unavailable / NO MODEL',
    where: 'Evaluation & Reports (30m & 60m Horizon Speed)',
    meaning: 'Honest disclosure that no trained corridor speed artifact exists for 30m or 60m; the platform refuses to synthesize fake metrics.'
  },
  {
    token: '-29.2% Projected Delay',
    where: 'Scenario Studio & Advisory Dossiers',
    meaning: 'Negative delta on delay or queue means delay went DOWN (improvement). For throughput, positive delta is an increase.'
  },
  {
    token: '18.0 -> 11.0 s (-7.0 s)',
    where: 'Webster Controller Adjustment Delta',
    meaning: 'Recommended green split change from Baseline (18s) to Target (11s) on a specific phase to reclaim unused time for congested movements.'
  },
  {
    token: '+/- 2.4 km/h (at 90%)',
    where: 'Conformal Uncertainty Interval',
    meaning: 'Calibrated error half-width computed from validation residuals. 90% of held-out outcomes fall within [prediction - width, prediction + width].'
  },
  {
    token: 'RUN-<HEX> / REC-SCEN-* / MDO-*',
    where: 'Scenario Studio, Recommendations & Audit Trail',
    meaning: 'Short traceable identifiers: RUN- identifies a SUMO simulation run, REC- an advisory dossier, MDO- a signal work order, EDO- an energy DR order.'
  }
];

export const AboutPlatformView: React.FC<AboutPlatformViewProps> = ({
  userRole = 'Municipal Analyst',
  onNavigateTab
}) => {
  const [section, setSection] = useState<GuideSectionId>('pipeline');
  const allowedTabs = ROLE_ALLOWED_TABS[userRole] || ROLE_ALLOWED_TABS['Municipal Analyst'];

  return (
    <div className="view-container about-view">
      {/* Header */}
      <div className="view-header">
        <div>
          <h1 className="view-title">Platform Guide, Mathematical Reference &amp; Architecture</h1>
          <p className="view-subtitle">
            Operational manual explaining data provenance, UI panels part-by-part, rendered equations, model uncertainty bounds, and advisory governance.
          </p>
        </div>
        <div className="view-header-badges">
          <span className="provenance-badge badge-live">READ-ONLY ADVISORY ARCHITECTURE</span>
        </div>
      </div>

      {/* Section Navigation Switcher */}
      <div className="recommendations-toolbar">
        <div className="analytics-mode-switch" role="tablist" aria-label="Platform Guide Sections">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'pipeline'}
            className={`analytics-mode-btn ${section === 'pipeline' ? 'active' : ''}`}
            onClick={() => setSection('pipeline')}
          >
            <GitBranch size={13} />
            <span>Pipeline &amp; Provenance</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'pages'}
            className={`analytics-mode-btn ${section === 'pages' ? 'active' : ''}`}
            onClick={() => setSection('pages')}
          >
            <Layers size={13} />
            <span>Page-by-Page Guide</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'equations'}
            className={`analytics-mode-btn ${section === 'equations' ? 'active' : ''}`}
            onClick={() => setSection('equations')}
          >
            <FunctionSquare size={13} />
            <span>Equations &amp; Physics</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'numbers'}
            className={`analytics-mode-btn ${section === 'numbers' ? 'active' : ''}`}
            onClick={() => setSection('numbers')}
          >
            <Cpu size={13} />
            <span>Models &amp; Numbers</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'advisories'}
            className={`analytics-mode-btn ${section === 'advisories' ? 'active' : ''}`}
            onClick={() => setSection('advisories')}
          >
            <ShieldCheck size={13} />
            <span>Advisories &amp; Actuation</span>
          </button>
        </div>
      </div>

      {/* Section 1: Pipeline & Provenance */}
      {section === 'pipeline' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div className="analytics-card-title-group">
                <span className="analytics-heading-icon" aria-hidden="true">
                  <GitBranch size={14} />
                </span>
                <span className="card-title">End-to-End Platform Architecture (6 Stages)</span>
              </div>
              <span className="analytics-meta-pill">STRICT STATE SEPARATION</span>
            </div>
            <div className="about-pipeline-grid">
              {[
                {
                  step: '01',
                  title: 'Telemetry & Replay Ingestion',
                  desc: 'MQTT / REST payloads undergo physical bounds checks (speed 0-120 km/h, occupancy 0-100%, no future timestamps). Invalid records go to Quarantine.'
                },
                {
                  step: '02',
                  title: 'Authoritative System of Record',
                  desc: 'SQLite / TimescaleDB separates LIVE/REPLAY observations, SIMULATION runs, and PREDICTED forecasts into isolated tables.'
                },
                {
                  step: '03',
                  title: 'Deterministic & ML Compute',
                  desc: 'XGBoost point/quantile models + Split Conformal bounds run alongside 3-phase Kirchhoff AC physics and constrained Webster signal math.'
                },
                {
                  step: '04',
                  title: 'SUMO Simulation Sandbox',
                  desc: 'Controlled intervention templates (SCEN-INT-01/02, SCEN-TSP-01) simulate delay, queue, and throughput deltas against fixed-time baseline.'
                },
                {
                  step: '05',
                  title: 'Advisory Rule Synthesis',
                  desc: 'Traffic, Energy, Environment, and Scenario engines emit human-readable dossiers (REC-*) attached to SafetyConstraintChecklist gates.'
                },
                {
                  step: '06',
                  title: 'Dual-Control Governance Lock',
                  desc: 'No controller or breaker is ever actuated automatically. Authorizations require two distinct officers and write SHA-256 hashes to advisory_audit_log.'
                }
              ].map((stage) => (
                <div key={stage.step} className="about-stage-card">
                  <div className="about-stage-num">STAGE {stage.step}</div>
                  <div className="about-stage-title">{stage.title}</div>
                  <p className="about-stage-desc">{stage.desc}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="analytics-card">
            <div className="analytics-card-header">
              <div className="analytics-card-title-group">
                <span className="analytics-heading-icon" aria-hidden="true">
                  <BookOpen size={14} />
                </span>
                <span className="card-title">Provenance Badge Contract (What Every Label Guarantees)</span>
              </div>
            </div>
            <div className="table-responsive analytics-table-frame">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Badge</th>
                    <th>Meaning in Pipeline</th>
                    <th>Strict Honesty Boundary</th>
                  </tr>
                </thead>
                <tbody>
                  {PROVENANCE_MODES.map((row) => (
                    <tr key={row.mode}>
                      <td>
                        <span className={`provenance-badge compact ${row.cls}`}>{row.mode}</span>
                      </td>
                      <td style={{ color: 'var(--color-text)' }}>{row.meaning}</td>
                      <td style={{ color: 'var(--color-text-secondary)' }}>{row.neverClaims}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Section 2: Page-by-Page Console Walkthrough */}
      {section === 'pages' && (
        <div className="about-pages-grid">
          {PAGE_WALKTHROUGHS.map((page) => {
            const canOpen = Boolean(onNavigateTab && allowedTabs.includes(page.tab));
            return (
              <div key={page.tab} className="analytics-card about-page-card">
                <div className="analytics-card-header" style={{ marginBottom: 0 }}>
                  <div className="analytics-card-title-group">
                    <span className="analytics-heading-icon" aria-hidden="true">
                      {page.icon}
                    </span>
                    <span className="card-title">{page.title}</span>
                  </div>
                  {canOpen && (
                    <button
                      type="button"
                      className="eval-action-btn eval-action-neutral"
                      style={{ height: '26px', padding: '0 9px', fontSize: '11px' }}
                      onClick={() => onNavigateTab?.(page.tab)}
                    >
                      <span>Open</span>
                      <ArrowRight size={11} />
                    </button>
                  )}
                </div>
                <p className="about-card-prose">{page.purpose}</p>

                <div className="about-parts-list" aria-label={`${page.title} UI Breakdown`}>
                  {page.uiParts.map((sub) => (
                    <div key={sub.part} className="about-part-item">
                      <div className="about-part-title">
                        <span>{sub.part}</span>
                        <span className="about-part-badge">{sub.tag}</span>
                      </div>
                      <span className="about-meta-text">{sub.explanation}</span>
                    </div>
                  ))}
                </div>

                <div className="about-meta-block">
                  <span className="about-meta-label">Operational Takeaway</span>
                  <span className="about-meta-text">{page.keyReadouts}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Section 3: Equations & Physics */}
      {section === 'equations' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {EQUATION_GROUPS.map((group) => (
            <div key={group.domain} className="analytics-card" style={{ gap: '12px' }}>
              <div className="analytics-card-header" style={{ marginBottom: 0 }}>
                <div className="analytics-card-title-group">
                  <span className="analytics-heading-icon" aria-hidden="true">
                    <FunctionSquare size={14} />
                  </span>
                  <span className="card-title">{group.domain}</span>
                </div>
                <span className="analytics-meta-pill">{group.categoryPill}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {group.items.map((eq) => (
                  <div key={eq.name} className="about-equation-box">
                    <div className="about-equation-name">{eq.name}</div>
                    <LatexFormula tex={eq.latex} ariaLabel={`${eq.name} mathematical formula`} />
                    <div className="about-equation-symbols">
                      {eq.symbols.map((sym) => (
                        <span key={sym.symbol} className="about-symbol-chip">
                          <strong>{sym.symbol}</strong>: {sym.meaning}
                        </span>
                      ))}
                    </div>
                    <p className="about-equation-desc">{eq.explanation}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Section 4: Models, Predictions & Numbers Decoder */}
      {section === 'numbers' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div className="analytics-card-title-group">
                <span className="analytics-heading-icon" aria-hidden="true">
                  <Cpu size={14} />
                </span>
                <span className="card-title">How Machine Learning Models Are Trained &amp; Verified</span>
              </div>
              <span className="analytics-meta-pill">80 / 10 / 10 CHRONOLOGICAL</span>
            </div>
            <div className="about-pipeline-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              <div className="about-stage-card">
                <div className="about-stage-num">SPLIT DISCIPLINE</div>
                <div className="about-stage-title">Strict Chronological Partition</div>
                <p className="about-stage-desc">
                  Time series data is never randomly shuffled. First 80% trains XGBoost trees, middle 10% fits Split Conformal error quantiles, and final 10% scores true future holdout accuracy.
                </p>
              </div>
              <div className="about-stage-card">
                <div className="about-stage-num">EXPLAINABILITY</div>
                <div className="about-stage-title">TreeSHAP Feature Attribution</div>
                <p className="about-stage-desc">
                  Each prediction surfaces top contributing features (lags, rolling volatility, peak-hour flags) showing exact +/- signed push relative to baseline expectation.
                </p>
              </div>
              <div className="about-stage-card">
                <div className="about-stage-num">HONESTY POLICY</div>
                <div className="about-stage-title">Untrained Horizons Stay Unavailable</div>
                <p className="about-stage-desc">
                  Only 15m corridor speed and 60m commercial load have trained XGBoost artifacts for holdout benchmarking. 30m and 60m corridor speed remain marked NO MODEL / Unavailable.
                </p>
              </div>
            </div>
          </div>

          <div className="analytics-card">
            <div className="analytics-card-header">
              <span className="card-title">Signs, Codes &amp; Numbers Quick Decoder</span>
            </div>
            <div className="table-responsive analytics-table-frame">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Metric / Code Format</th>
                    <th>Where It Appears</th>
                    <th>What It Means Operationally</th>
                  </tr>
                </thead>
                <tbody>
                  {NUMBERS_DECODER.map((item) => (
                    <tr key={item.token}>
                      <td className="mono-cell" style={{ fontWeight: 700, color: 'var(--color-primary)' }}>
                        {item.token}
                      </td>
                      <td style={{ color: 'var(--color-text)' }}>{item.where}</td>
                      <td style={{ color: 'var(--color-text-secondary)' }}>{item.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Section 5: Advisories & Non-Actuation Governance */}
      {section === 'advisories' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="analytics-card">
            <div className="analytics-card-header">
              <div className="analytics-card-title-group">
                <span className="analytics-heading-icon" aria-hidden="true">
                  <Lock size={14} />
                </span>
                <span className="card-title">How Advisories Are Synthesized &amp; Authorized (Zero Autonomous Actuation)</span>
              </div>
            </div>
            <div className="about-pipeline-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
              <div className="about-stage-card">
                <div className="about-stage-num">SOURCE 1: TRAFFIC</div>
                <div className="about-stage-title">Speed Threshold &amp; Webster Plan</div>
                <p className="about-stage-desc">
                  Triggered when 15m forecasted speed drops below 20 km/h or Webster optimization computes a feasible timing plan satisfying pedestrian walk time, min green, and saturation x &lt;= 0.85.
                </p>
              </div>
              <div className="about-stage-card">
                <div className="about-stage-num">SOURCE 2: SCENARIO STUDIO</div>
                <div className="about-stage-title">SUMO Comparative Run (REC-SCEN-*)</div>
                <p className="about-stage-desc">
                  Clicking Propose Advisory packages simulated KPI deltas (RUN-&lt;HEX&gt;) and safety validation checks into a persistent advisory dossier for operator review.
                </p>
              </div>
              <div className="about-stage-card">
                <div className="about-stage-num">SOURCE 3: ENERGY &amp; ENV</div>
                <div className="about-stage-title">Load Peak &amp; Particulate Anomaly</div>
                <p className="about-stage-desc">
                  Energy advisories activate when 60m load crosses contracted threshold (or DR events generate EDO-* orders). Environment monitors trigger REC-ENV-ANOMALY-* via Isolation Forest + Z-score.
                </p>
              </div>
            </div>
          </div>

          <div className="analytics-card" style={{ gap: '10px' }}>
            <div className="analytics-card-header" style={{ marginBottom: 0 }}>
              <span className="card-title">Dual-Control Work Order Gate &amp; Storage Map</span>
            </div>
            <p className="about-card-prose" style={{ margin: 0 }}>
              1. <strong>Statutory Safety Refusal:</strong> Any advisory missing SafetyConstraintChecklist or violating a physical safety invariant returns HTTP 409 and cannot be dispatched.
              {' '}2. <strong>Dual-Officer Binding:</strong> Authorization binds two distinct authenticated JWT accounts (Primary Officer + Concurring Supervisor). Identical badges or accounts are rejected.
              {' '}3. <strong>Tamper-Evident Sealing:</strong> The canonical manifest is hashed with SHA-256 into an immutable MDO- / EDO- record persisted inside advisory_audit_log. Field implementation remains strictly manual outside the platform.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
