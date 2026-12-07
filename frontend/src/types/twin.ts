export type SourceMode = 'LIVE' | 'REPLAY' | 'SIMULATION' | 'PREDICTED' | 'STALE' | 'INVALID';

export type MunicipalRole =
  | 'Municipal Analyst'
  | 'Traffic Systems Engineer'
  | 'Energy Grid Manager'
  | 'Executive Auditor'
  | 'Civic Observer';

export type QualityStatus = 'VALID' | 'STALE' | 'DEGRADED' | 'INVALID';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: MunicipalRole;
  department: string;
  token?: string;
  authenticatedAt: string;
  clearance?: string;
  workspaces?: string[];
}


export interface EntityCurrentState {
  entityId: string;
  entityType: string;
  sourceMode: SourceMode;
  observedAt: string;
  updatedAt: string;
  metrics: {
    averageSpeedKmh?: number;
    vehicleFlowPerHour?: number;
    occupancyPercent?: number;
    queueLengthMeters?: number;
    approachStorageMeters?: number;
    spillbackMeters?: number;
    congestionIndex?: number;
    densityVehKm?: number;
    levelOfService?: string;
    activePhase?: number;
    activePhaseName?: string;
    phaseColor?: string;
    timeToNextPhaseSec?: number;
    cycleLengthSec?: number;
    controllerMode?: string;
    activePowerKw?: number;
    reactivePowerKvar?: number;
    powerFactor?: number;
    energyConsumptionKwh?: number;
  };
  qualityStatus: QualityStatus;
  freshnessSeconds: number;
}

export interface IntersectionAsset {
  id: string;
  name: string;
  controlType: string;
  coordinates: [number, number];
  cycleTimeSec: number;
  connectedSegments?: string[];
  phases?: number;
}

export interface RoadSegmentAsset {
  id: string;
  name: string;
  direction: string;
  lanes: number;
  speedLimitKmh: number;
  capacityVehPerHour?: number;
  freeFlowSpeedKmh?: number;
  coordinates: [number, number][];
}

export interface TrafficSensorAsset {
  id: string;
  name: string;
  linkedSegmentId: string;
  direction: string;
  coordinates: [number, number];
}

export interface BuildingAsset {
  id: string;
  type?: string;
  name: string;
  category: string;
  location?: {
    type: string;
    coordinates: [number, number];
  };
  grossFloorAreaSqMeters: number;
  occupancyType?: string;
  electricalConnection?: {
    substation: string;
    sanctionedLoadKVA: number;
    contractDemandKW: number;
  };
  baselineMetrics: {
    averageDaytimeDemandKW: number;
    peakEveningDemandKW: number;
    nightBaseDemandKW: number;
    powerFactor?: number;
  };
  dataClassification?: string;
  sourceMode?: SourceMode;
  provenanceNotice: string;
}

export interface ScenarioTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  parametersSchema: Record<string, any>;
  defaultParameters: Record<string, any>;
}

export interface ScenarioKPIs {
  average_travel_time_sec: number;
  average_delay_sec: number;
  p95_queue_length_meters: number;
  throughput_veh_per_hour: number;
  car_average_delay_sec?: number;
  bus_average_delay_sec?: number;
  total_person_delay_hours?: number;
  transit_punctuality_score?: number;
}

export interface ScenarioDeltas {
  travel_time_delta_pct?: number;
  travel_time_saved_sec?: number;
  delay_delta_pct?: number;
  delay_saved_sec?: number;
  queue_length_delta_pct?: number;
  queue_reduced_meters?: number;
  throughput_delta_pct?: number;
  additional_throughput_vph?: number;
  bus_delay_delta_pct?: number;
  bus_delay_saved_sec?: number;
  person_delay_delta_pct?: number;
  person_delay_saved_hours?: number;
  transit_punctuality_score?: number;
  overall_verdict: string;
}

export interface ScenarioRunResult {
  runId: string;
  templateId: string;
  studyAreaId?: string;
  name: string;
  status: string;
  sourceMode: SourceMode;
  engineUsed?: 'SUMO_TRACI' | 'CALIBRATED_KINEMATIC_FALLBACK' | string;
  governanceNotice: string;
  randomSeed: number;
  networkVersion: string;
  demandVersion: string;
  executedAt: string;
  parameters: Record<string, any>;
  baseline: {
    templateId: string;
    kpis: ScenarioKPIs;
  };
  intervention: {
    templateId: string;
    kpis: ScenarioKPIs;
  };
  deltas: ScenarioDeltas;
}

export interface ConformalInterval {
  lower: number;
  upper: number;
  margin: number;
  coverageTarget: number;
  empiricalTestCoverage: number | null;
  empiricalTestCoveragePct?: number | null;
  coverageSplit?: string | null;
  calibrationSamples?: number;
  testSamples?: number;
}

export interface ConformalIntervalsPayload {
  available: boolean;
  reason?: string | null;
  calibrationSplit?: string | null;
  testSplit?: string | null;
  calibrationSamples?: number;
  testSamples?: number;
  interval80: ConformalInterval | null;
  interval90: ConformalInterval | null;
}

export interface FeatureContribution {
  feature: string;
  displayName: string;
  contribution: number;
  impact: 'INCREASES' | 'DECREASES';
}

export interface LocalExplanation {
  available?: boolean;
  baseValue: number | null;
  rawPredictedValue?: number;
  unclippedAttributionSum?: number;
  referenceTarget?: string;
  matchesDisplayedPrediction?: boolean;
  topContributors: FeatureContribution[];
  allAttributions?: FeatureContribution[];
  error?: string;
}

export interface TrafficForecast {
  entityId: string;
  targetMetric: string;
  sourceMode: SourceMode;
  generatedAt: string;
  targetTimestamp: string;
  horizonMinutes: number;
  predictedValue: number;
  confidenceLower: number;
  confidenceUpper: number;
  rawPredictedValue?: number;
  rawConfidenceLower?: number;
  rawConfidenceUpper?: number;
  boundClipped?: boolean;
  conformalIntervals?: ConformalIntervalsPayload;
  explanation?: LocalExplanation;
  unit: string;
  modelVersion: string;
  inputQualityStatus: string;
  baselineComparison: {
    persistenceValue?: number;
    modelTestMae?: number;
    persistenceMae?: number;
    accuracyGainPct?: number;
  };
  localityNotice: string;
}

export interface EnergyForecast {
  entityId: string;
  targetMetric: string;
  sourceMode: SourceMode;
  generatedAt: string;
  targetTimestamp: string;
  horizonMinutes: number;
  predictedValue: number;
  confidenceLower: number;
  confidenceUpper: number;
  rawPredictedValue?: number;
  rawConfidenceLower?: number;
  rawConfidenceUpper?: number;
  boundClipped?: boolean;
  conformalIntervals?: ConformalIntervalsPayload;
  explanation?: LocalExplanation;
  unit: string;
  modelVersion: string;
  inputQualityStatus: string;
  contractDemandKw?: number | null;
  isPeakDemandAlert: boolean;
  peakThresholdKw?: number | null;
  baselineComparison: {
    persistenceValue?: number;
    modelTestMae?: number;
    persistenceMae?: number;
    sameHourMae?: number;
    accuracyGainPct?: number;
  };
  sourceLimitation: string;
}

export interface ModelVersion {
  modelId: string;
  domain: string;
  targetMetric: string;
  horizonMinutes: number;
  unit: string;
  status: string;
  testMae?: number | null;
  testRmse?: number | null;
  improvementVsPersistencePct?: number | null;
  trainedAt: string;
  localityCaveat?: string;
}

export type RecommendationDomain = 'TRAFFIC' | 'ENERGY' | 'ENVIRONMENT';
export type RecommendationSeverity = 'INFO' | 'WARNING' | 'CRITICAL';
export type RecommendationStatus = 'ACTIVE' | 'UNDER_REVIEW' | 'ACKNOWLEDGED' | 'DISMISSED';

export interface RecommendationEvidence {
  sourceMode: SourceMode;
  metricName: string;
  observedOrPredictedValue: number;
  threshold: number;
  unit: string;
  horizonMinutes?: number;
  modelVersion?: string;
  scenarioId?: string;
  confidenceScore?: number;
  timestamp: string;
}

export interface AuditLogEntry {
  timestamp: string;
  previousStatus: RecommendationStatus;
  newStatus: RecommendationStatus;
  reviewer: string;
  notes?: string;
}

export interface ProposedParameterChange {
  phaseId?: number;
  parameter: string;
  currentValue: number;
  recommendedValue: number;
  unit: string;
}

export interface ConformalPredictedImpact {
  delayDeltaPct: number;
  delayDeltaCI?: [number, number] | null;
  queueDeltaMeters?: number | null;
  fuelSavedLitersPerHr?: number | null;
}

export interface SafetyConstraintChecklist {
  pedestrianPhaseSafe: boolean;
  maxWaitThresholdSafe: boolean;
  emergencyPreemptionClear: boolean;
  minGreenSatisfied: boolean;
}

export interface FeatureAttribution {
  feature: string;
  impact: number;
}

export interface AdvisoryRecommendation {
  recommendationId: string;
  domain: RecommendationDomain;
  severity: RecommendationSeverity;
  status: RecommendationStatus;
  targetEntityId: string;
  title: string;
  description: string;
  triggerRule: string;
  evidence: RecommendationEvidence;
  suggestedAction: string;
  proposedChange?: ProposedParameterChange;
  predictedImpact?: ConformalPredictedImpact;
  safetyChecklist?: SafetyConstraintChecklist;
  topFeatures?: FeatureAttribution[];
  dispatchOrderId?: string;
  tamperEvidentHash?: string;
  humanApprovalRequired: boolean;
  governanceNotice: string;
  auditTrail: AuditLogEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface OfficerCredentials {
  officerName: string;
  badgeId: string;
  department?: string;
}

export interface AuthorizeAdvisoryPayload {
  primaryOfficer?: OfficerCredentials;
  concurringOfficer?: OfficerCredentials;
  concurringToken?: string;
  badgeId?: string;
  shiftId: string;
  reviewer?: string;
  decision: RecommendationStatus;
  notes?: string;
}

export interface DispatchWorkOrder {
  dispatchOrderId: string;
  recommendationId: string;
  targetEntityId: string;
  authorizedBy: string;
  badgeId: string;
  shiftId: string;
  issuedAt: string;
  decision: RecommendationStatus;
  proposedChange?: ProposedParameterChange;
  predictedImpact?: ConformalPredictedImpact;
  safetyChecklist?: SafetyConstraintChecklist;
  notes?: string;
  tamperEvidentHash: string;
  governanceDisclaimer: string;
}

export interface AdvisoryAuditLogRecord {
  id?: number;
  auditId: string;
  recommendationId: string;
  targetEntityId: string;
  actionType: string;
  previousStatus: string;
  newStatus: string;
  authorizedBy: string;
  badgeId?: string;
  shiftId?: string;
  justificationNotes?: string;
  dispatchOrderId?: string;
  dispatchPayloadJson: Record<string, any>;
  tamperEvidentHash: string;
  createdAt: string;
}

export interface AdvisorySummary {
  totalActive: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  byDomain: Record<string, number>;
}

export interface AirQualityStationAsset {
  id: string;
  name: string;
  type: string;
  agency: string;
  coordinates: [number, number];
  distanceKm: number;
  direction: string;
  status: string;
  studyAreaId?: string;
}

export interface EnvironmentalAnomalyEvaluation {
  sensorId: string;
  sourceMode: string;
  isSyntheticBaseline: boolean;
  baselineSource: string;
  inputQualityStatus: string;
  hasImputedFeatures: boolean;
  imputedFeatures: string[];
  isAnomaly: boolean;
  severity: string;
  zScore: number;
  isolationScore: number;
  reasons: string[];
  baselineStats: {
    pm25Mean: number;
    pm25Std: number;
  };
  modelVersion?: string;
  contaminationRatio?: number;
}

export interface EnvironmentState {
  stationId: string;
  stationName: string;
  stationAgency?: string;
  temperatureC: number;
  humidityPct?: number | null;
  apparentTempC?: number | null;
  surfacePressureHpa?: number | null;
  windSpeedKmh?: number | null;
  windDir?: string | null;
  windDirectionDeg?: number | null;
  pm25: number;
  pm10?: number | null;
  no2?: number | null;
  co?: number | null;
  so2?: number | null;
  o3?: number | null;
  aqi: number;
  aqiCategory: string;
  determiningPollutant?: string;
  sourceMode: SourceMode;
  sourceId?: string;
  observedAt: string;
  lastSynced?: string;
  dataHonestyCaveat?: string;
  anomalyEvaluation?: EnvironmentalAnomalyEvaluation | null;
}

export type SignalColor = 'GREEN' | 'YELLOW' | 'RED' | 'FLASHING_YELLOW';

export interface SPaTState {
  intersectionId: string;
  intersectionName: string;
  activePhase: number;
  activePhaseName: string;
  phaseColor: SignalColor;
  timeToNextPhaseSec: number;
  cycleLengthSec: number;
  elapsedCycleSec: number;
  controllerMode: string;
  freshnessStatus: 'VALID' | 'STALE' | 'DISCONNECTED';
  freshnessSeconds: number;
  observedAt: string;
  sourceMode: SourceMode;
  provenance?: {
    sourceMode: SourceMode;
    protocol: string;
    qualityStatus: string;
    freshnessThresholdSec: number;
    disconnectThresholdSec: number;
  };
}

export interface SPaTHistoryRecord {
  id: number;
  intersectionId: string;
  phaseId: number;
  phaseName: string;
  color: SignalColor;
  durationSec: number;
  startTime: string;
  endTime: string;
  sourceMode: string;
  qualityStatus: string;
}

export interface TransitStopStatus {
  stopId: string;
  studyAreaId?: string | null;
  segmentId?: string | null;
  sumoBusStopId?: string | null;
  tspDetectorId?: string | null;
  junctionId?: string | null;
  stopName: string;
  observedAt: string;
  apcAvailable?: boolean;
  waitingPassengers: number | null;
  alightingEstimate: number | null;
  platformAreaM2: number;
  crowdDensityPaxM2: number | null;
  surgeRisk: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL' | string;
  surgeAlertActive: boolean;
  alertCode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  routes: string[];
  expectedDwellSec?: number | null;
  confidenceInterval90?: number[] | null;
  provenance: {
    sourceMode: SourceMode;
    sensorType?: string;
    qualityStatus: string;
    qualityScore?: number;
    unit?: string;
  };
  advisoryNotice: string;
}

export interface TransitStopsListResponse {
  count: number;
  surgeAlertsCount: number;
  surgeThresholdPaxM2: number;
  stops: TransitStopStatus[];
}

export type EnergyNodeType =
  | 'SUBSTATION'
  | 'FEEDER'
  | 'SOLAR_PV'
  | 'BESS'
  | 'BUILDING_LOAD'
  | 'EV_HUB';

export interface EnergyAssetTelemetry {
  assetId: string;
  name?: string;
  nodeType?: EnergyNodeType;
  nominalVoltageKv?: number;
  ratedCapacityKva?: number;
  ratedCurrentAmps?: number;
  loadingPct?: number;
  activePowerKw: number;
  reactivePowerKvar: number;
  apparentPowerKva: number;
  powerFactor: number;
  voltageV: number;
  currentA: number;
  frequencyHz: number;
  voltageUnbalancePct: number;
  currentUnbalancePct: number;
  deviceMetrics?: Record<string, any>;
  observedAt: string;
  sourceMode: SourceMode;
  qualityStatus: QualityStatus;
}

export interface EnergyNodeAsset {
  nodeId: string;
  name: string;
  nodeType: EnergyNodeType;
  parentNodeId?: string | null;
  nominalVoltageKv: number;
  ratedCapacityKva: number;
  ratedCurrentAmps: number;
  loadingPct: number;
  coordinates?: [number, number];
  properties?: Record<string, any>;
  telemetry?: EnergyAssetTelemetry | null;
  children?: EnergyNodeAsset[];
}

export interface EnergyTopologyTreeResponse {
  studyAreaId: string;
  substation: EnergyNodeAsset | null;
  totalNodes: number;
  generatedAt: string;
}

export interface MicrogridSummary {
  gridImportKw: number;
  solarGenerationKw: number;
  bessPowerKw: number;
  bessStateOfChargePct: number;
  evChargingLoadKw: number;
  buildingLoadKw: number;
  netPowerFactor: number;
  frequencyHz?: number | null;
  evActivePlugs?: number | null;
  evTotalPlugs?: number | null;
  solarIrradianceWm2?: number | null;
  renewableSelfConsumptionPct: number;
  carbonOffsetKgPerHour: number;
  sourceMode: SourceMode;
  qualityStatus: QualityStatus;
  observedAt: string;
}

export interface WebsterPhaseResult {
  phaseId: number;
  approachId: string;
  description: string;
  greenSec: number;
  baselineGreenSec?: number;
  splitRatio: number;
  flowRatioY: number;
  saturationX: number;
  delaySecVeh: number;
  pedClearanceSec: number;
}

export interface WebsterTimingPlan {
  recommendationId: string;
  intersectionId: string;
  generatedAt: string;
  targetCycleSec: number;
  baselineCycleSec: number;
  totalLostTimeSec: number;
  phaseCount?: number;
  criticalFlowRatioY: number;
  phases: WebsterPhaseResult[];
  baselineDelaySecVeh: number;
  optimalDelaySecVeh: number;
  estimatedDelayReductionSec: number;
  estimatedDelayReductionPct: number;
  safetyValidation: {
    maxSaturation: number;
    saturationCapSatisfied: boolean;
    pedestrianInvariantVerified: boolean;
    minGreenSatisfied: boolean;
    cycleBounded: boolean;
    oversaturatedRegime?: boolean;
    advisoryNote?: string;
  };
  provenance: {
    sourceMode: string;
    optimizerVersion: string;
    formula: string;
  };
  status: string;
}

export type EnergyAdvisoryStatus = 'PENDING_REVIEW' | 'AUTHORIZED' | 'REJECTED' | 'EXPIRED';

export interface SafetyInterlocks {
  voltageCompliant: boolean;
  voltageValueV: number;
  rampRateCompliant: boolean;
  rampRatePctPerMin: number;
  socBounded: boolean;
  currentSocPct: number;
  comfortPreserved: boolean;
  projectedIndoorTempC: number;
}

export interface DispatchScheduleSlot {
  timeSlot: string;
  bessAction: 'CHARGE' | 'DISCHARGE' | 'IDLE';
  bessKw: number;
  hvacSetbackDeltaC: number;
}

export interface EnergyAdvisoryDossier {
  advisoryId: string;
  facilityId: string;
  facilityName: string;
  feederId?: string;
  generatedAt: string;
  status: EnergyAdvisoryStatus;
  recommendedAction: string;
  projectedSavingsInr: number;
  peakReductionKw: number;
  batteryWearCycles: number;
  avoidedCarbonKg: number;
  safetyChecks: SafetyInterlocks;
  schedule: DispatchScheduleSlot[];
  auditHash?: string;
  dispatchOrderId?: string;
  authorizedBy?: string;
  badgeId?: string;
  shiftId?: string;
  notes?: string;
  governanceNotice: string;
}

export interface AuthorizeEnergyAdvisoryPayload {
  primaryOfficer?: OfficerCredentials;
  concurringOfficer?: OfficerCredentials;
  concurringToken?: string;
  reviewer?: string;
  badgeId?: string;
  shiftId: string;
  decision: EnergyAdvisoryStatus;
  notes?: string;
}

export interface EnergyDispatchWorkOrder {
  dispatchOrderId: string;
  advisoryId: string;
  facilityId: string;
  facilityName: string;
  authorizedBy: string;
  badgeId: string;
  shiftId: string;
  issuedAt: string;
  decision: EnergyAdvisoryStatus;
  primaryOfficer?: OfficerCredentials;
  concurringOfficer?: OfficerCredentials;
  schedule: DispatchScheduleSlot[];
  safetyChecks: SafetyInterlocks;
  projectedSavingsInr: number;
  peakReductionKw: number;
  avoidedCarbonKg: number;
  tamperEvidentHash: string;
  openAdrPayload: Record<string, any>;
  modbusRegisters: Record<string, number>;
  governanceDisclaimer: string;
}

export interface StudyAreaSummary {
  id: string;
  name: string;
  city: string;
  state: string;
  country: string;
  primaryHighway?: string | null;
  corridorLengthKm: number;
  activeTopologyVersion: string;
  crs: string;
  intersectionsCount: number;
  roadSegmentsCount: number;
  isVerified: boolean;
  canPromoteToAdvisory: boolean;
  verificationLayers: Record<string, boolean>;
  centerLatitude?: number | null;
  centerLongitude?: number | null;
  timezone: string;
  status: string;
  hasRichGis?: boolean;
  createdAt: string;
}

export interface OsmTopologySummary {
  intersectionsCount: number;
  roadSegmentsCount: number;
  buildingsCount: number;
  secondaryStreetsCount: number;
  transitStopsCount: number;
  centerLatitude: number;
  centerLongitude: number;
  corridorLengthKm: number;
}

export interface StudyAreaOnboardRequest {
  id: string;
  name: string;
  city: string;
  state?: string;
  country: string;
  primaryHighway?: string;
  timezone?: string;
  version?: string;
  sumoNetFile?: string | null;
  crosswalkWidthM: number;
  minWalkTimeSec: number;
  calibrationParams?: Record<string, unknown>;
  networkGeojson: Record<string, unknown>;
}

export interface StudyAreaTopology {
  topologyId: string;
  studyAreaId: string;
  version: string;
  networkGeojson: Record<string, unknown>;
  sumoNetFile?: string | null;
  intersectionsCount: number;
  roadSegmentsCount: number;
  isVerified: boolean;
  canPromoteToAdvisory: boolean;
  verificationLayers: Record<string, boolean>;
  calibrationParams: Record<string, unknown>;
  centerLatitude: number;
  centerLongitude: number;
  timezone: string;
  status: string;
  createdAt: string;
}
