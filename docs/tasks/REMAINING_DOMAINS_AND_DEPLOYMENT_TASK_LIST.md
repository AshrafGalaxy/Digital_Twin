# Remaining Domains Audit & Deployment Task List

> **Status:** Active Execution Backlog (Next after ENH-18 / #116)
> **Scope:** Deferred Demo Access & Final Cloud Wiring + Verified Bugs, Mocks, Hardcoding, Security Gaps, and Unwired Features across Energy, Environment, Scenarios, Evaluation, Governance, Health, Operations Map Layers, and Platform Documentation.
> **Note:** Traffic core bugs through `BUG-75` (`#114`) are excluded; open backlog issues `#40` (`BUG-17`) and `#52` (`BUG-29`) are tracked alongside newly audited defects starting at `BUG-76`.

---

## Pillar A: Deferred Demo Access & Final Cloud Deployment Wiring (Requested to Hold for Later)

- **TASK-DEPLOY-01: Live Read-Only Demo Entry (`auth/demo-session` + Desktop Entry UI)**
  - **Scope:** `backend/api/v1/endpoints/auth.py`, `backend/core/config.py`, `frontend/src/components/views/AuthPageView.tsx`, `frontend/src/components/views/LandingPageView.tsx`
  - **Details:** Add rate-limited `POST /api/v1/auth/demo-session` gated by `DEMO_PUBLIC_ACCESS_ENABLED` issuing a short-lived read-only demo JWT (`Civic Observer` / read-only demo), plus an `"Open Live Demo"` button on desktop `#auth` / `#landing` (strictly blocked below `640px` via `DesktopViewportGuard`) without embedding plaintext passwords in client JS.
- **TASK-DEPLOY-02: Railway + Supabase + Vercel Production Wiring**
  - **Scope:** Railway service (`Dockerfile`, `railway.json`), Supabase (`aws-0-ap-northeast-2.pooler.supabase.com:5432`), Vercel (`digital-twin`, `prj_abitSmfh0yC5klwmTRmWlLovaY4p`)
  - **Details:** Deploy FastAPI container on Railway with `ENVIRONMENT=production`, `DATABASE_BACKEND=postgres`, Supabase Session Pooler `DATABASE_URL`, `TRUST_PROXY_HEADERS=true`, `CORS_ORIGINS`, `ALLOWED_HOSTS=<backend-host>,healthcheck.railway.app`; verify `init_db_schema()` seeds `transit_stops` (`0` rows currently in Supabase) and remaining tables; set `VITE_API_BASE`, `VITE_WS_BASE`, `VITE_MAPBOX_TOKEN` on Vercel and configure Deployment Protection / custom domain.

---

## Pillar B: Security, Authentication, & RBAC Gaps

- **OPEN #40 (`BUG-17`): Remove Built-In Plaintext Operational Demo Passwords**
  - `backend/api/v1/endpoints/auth.py:105-154, 277-283` still leaves all 5 `DEMO_USERS` (`traffic123`, `energy123`, `audit123`, `analyst123`, `observer123`) active when `ENVIRONMENT=production` (only `usr-demo-01` is blocked).
  - `frontend/src/components/views/AuthPageView.tsx:24-60` ships those 5 plaintext passwords in `DEV_ACCOUNTS` inside the production JS bundle.
  - `backend/core/auth.py:40-42` still defaults `DEMO_API_KEY` to `"twin-demo-secret-key-2026"` (`UserRole.ADMIN`) without failing fast in production.
- **OPEN #52 (`BUG-29`): Keep Session Tokens Out of `localStorage`**
  - `frontend/src/App.tsx:65-87, 318-319` and `frontend/src/services/api.ts` store and read bearer JWTs in `localStorage` (`digital_twin_auth_user`) instead of `HttpOnly; SameSite` cookies, and `App.tsx:78-86` checks expiry client-side without calling `/api/v1/auth/verify`.
- **BUG-76 (HIGH): Add Auth/RBAC Guards to Unprotected State-Mutating & Sensitive Endpoints**
  - `POST /api/v1/recommendations/evaluate` (`recommendations.py:131-137`)
  - `POST /api/v1/scenarios/run` (`scenarios.py:32`), `POST /api/v1/scenarios/runs/{run_id}/propose-advisory` (`scenarios.py:87-104`), `POST /api/v1/canonical_resources/scenario-runs` (`canonical_resources.py:206`)
  - `POST /api/v1/energy/dispatch/serialize-openadr`, `/serialize-modbus`, `/heartbeat` (`energy.py:598, 627, 664`)
  - `POST /api/v1/energy/power-balance/snapshot`, `POST /api/v1/energy/zones/{zone_id}/step` (`energy.py:299, 741`)
  - `POST /api/v1/analytics/rollups/compute` (`analytics.py:77`), `POST /api/v1/traffic/optimizer/webster` (`traffic.py:611`), `POST /api/v1/transit/stops/{stop_id}/observations` (`transit.py:116`)
  - `GET /api/v1/recommendations/audit/logs` (`recommendations.py:62`) & `GET /api/v1/recommendations/{rec_id}/dispatch-order` (`recommendations.py:293`) expose badge IDs/orders unauthenticated.
  - `study_areas.py:97, 118, 153, 212` permits `Civic Observer` to onboard/enrich study areas instead of restricting to `require_operational_officer` or `require_admin_or_analyst`.
- **BUG-77 (MEDIUM): Harden Inquiry Approval, Role Validation, Rate Limits, & Header Admin Visibility**
  - `inquiries.py:62, 189-249`: validate `assigned_role` against allowed roles (instead of defaulting unknown roles to `Municipal Analyst` in `auth.py:515`), persist `reviewer_notes` (`access_inquiries` schema lacks column; `AdminProvisioningModal.tsx:115` sends it), block `REJECTED <-> APPROVED` state flips, enforce restricted domains + rate limit on `POST /inquiries/request-access`, replace misleading `"credentials sent to email"` copy (`ProvisioningView.tsx:282`), and hide `"Admin Inquiries Console"` in `Header.tsx:467-481` for non-admin/analyst roles.

---

## Pillar C: Energy & Microgrid Domain Defects

- **[DONE #117] BUG-78 (HIGH): Fix Silent 401 on `Advance Step`, Thermal Schema Crash, & Broken Modbus/OpenADR Ticket Wiring**
  - `frontend/src/services/api.ts:1017`: `triggerEnergyTick()` omits `getAuthHeaders()`, causing `"Advance Step (+60s)"` and `"Auto-Advance"` (`EnergyAnalyticsView.tsx:262-289, 566-585`) to fail silently with HTTP 401; `advanceEnergyTelemetry` ignores `stepSeconds` and calls hardcoded `dt_sec = 5.0`.
  - `frontend/src/components/energy/ThermalComfortHeatmap.tsx:179-182`: overwrites `BuildingZoneThermalState` (`currentTempC`, `envelopeTempC`, etc.) with `ThermalState` (`tempIndoorC`, `tempEnvelopeC`, etc.) on `"Advance (15m)"`, causing `.toFixed()` runtime crashes; also sends `primaryZoneId` even when a sub-zone is selected.
  - `frontend/src/components/energy/DemandResponseDossierModal.tsx:148-181`: builds fallback hardcoded `BESS-PHOENIX-01` OpenADR/Modbus JSON instead of calling `GET /energy/advisories/{id}/dispatch-ticket`, and `"Dismiss Proposal"` (lines `826-861`) does not submit or update button action.
- **[DONE #118] BUG-79 (HIGH): Eliminate Client-Fabricated Energy Telemetry, Fake PR Diagnostics, & Synthetic Sub-Zones**
  - `EnergyAnalyticsView.tsx:57-130, 312-366`: stop synthesizing `currentKw` from `new Date().getHours()` when `activeTelemetry` is missing (which feeds fake `current_kw` to ML forecast APIs) and stop hardcoding `summaryFreq = 50.02`, `DEFAULT_FACILITIES`, `contractLimitKw = 6800`, and `Math.round(summaryEvLoadKw / 50)`.
  - `MicrogridSLDCanvas.tsx:198-241, 944-1336`: remove fabricated static totals (`gridImportKw = 3120`, `solarGenKw = 740`, `bessKw = -350`, `bessSoCPct = 72`), static proportions of `buildingLoadKw` (`* 0.45 / 0.35 / 0.20`), and hardcoded `"415.0 V AC | 50.00 Hz"`, `"Voltage/Slew OK"`, and `solarIrradianceWm2` key mismatch (`irradianceWm2`).
  - `ThreePhaseTelemetryCard.tsx:46-50, 86-90, 271-376`: stop hardcoding `LIVE TELEMETRY` in `SIMULATION` mode, `v = nominal`, `freq = 50`, `vUnbalance = 0.45`, and default drawer specifications (`720.0`, `98.2`, `78.5`, `88.5%`).
  - `SolarPVForecastPanel.tsx:77-85, 200-251`: PR Diagnostics synthesizes fake power from a `"PR Stress"` slider (`expectedPowerKw * measuredSampleRatio`) instead of real meter observations.
  - `ThermalComfortHeatmap.tsx:50-96, 140-168`: remove 12 fabricated client-side sub-zones and hardcoded `24.8 C / 350 pax / 650 ppm / 180 kW_th` fallbacks; align `building_thermal_service.py` defaults.
- **[DONE #119] BUG-80 (HIGH): Fix Energy Physics, Kirchhoff Loss Accounting, Solar POA Bug, & Capacity Conflicts**
  - `power_balance_service.py:191-207`: read `feederLengthKm` (`1.45-1.80 km` in `schema_migrator.py`) alongside `cableLengthMeters` (currently defaults all feeders to `750 m`), report unavailable/degraded loading instead of `0% NOMINAL` for dead meters, and use oldest contributing telemetry `observedAt` instead of `datetime.now()`.
  - `energy_topology_service.py:739-870`: reconcile substation 2.5% transformer loss vs feeder `3 * I^2 * R` losses, unify feeder loading metrics (`I/I_rated` vs `kW/kVA`), fix dawn solar `PF` distortion from `max(5.0, active_kw * 0.04)`, and unify `deviceMetrics` keys (`hvacLoadKw`, `totalPlugs`).
  - `solar_forecast_service.py:273-295, 368-375`: pass calculated `poa_wm2` (instead of raw `ghi_wm2`) into `compute_cell_temperature_c` and `compute_pv_output_kw` so tilt/azimuth actually affect PV yield.
  - `bess_optimizer.py:252-255, 305`: fix `initialSocPct` unit handling (`0.5` pct vs `0.5` fraction) and handle peak loads exceeding `P_contract + P_dis_max` gracefully via slack penalty instead of LP crash.
  - `energy_advisory_service.py:236-243` vs `grid_safety_gateway.py:166-173`: unify Modbus holding register maps (`40001..40006`) and wire the 7 unused BESS/OpenADR endpoints cleanly.
  - Unify building capacity mismatch (`6800/6010/4990 kW` in `energy_assets.json` & `forecaster.py` vs `2500/3000/1600 kW` in `schema_migrator.py` & SLD) and isolate pre-cooling vs setback savings in `building_thermal_service.py:631-716`.
- **[DONE #123] BUG-81 (MEDIUM): Scope Energy Topology, Power Balance, Thermal Zones, & Solar Arrays by `study_area_id`**
  - Pass `activeStudyArea` into `EnergyAnalyticsView`, accept `study_area_id` across `energy.py`, `assets.py`, `energy_topology_service.py`, `power_balance_service.py`, and seed/empty-state onboarded corridors instead of rendering hardcoded Pune/Phoenix entities (`BLD-PHOENIX-01`, `INR`, `IST`).

---

## Pillar D: Environment, Scenarios, & Pilot Evaluation Defects

- **[DONE #124] BUG-82 (HIGH): Replace Fabricated Environment Station Multipliers & Client-Side Z-Score with Real Station State & Isolation Forest**
  - `backend/api/v1/endpoints/canonical_resources.py:291-351`: stop multiplying a single Pune Open-Meteo reading by `"CENTRAL"`/`"CORRIDOR"` constants; query `environment_observations` / `entity_current_state` or station coordinates from DB, support `study_area_id`, and allow `force_refresh` past the 60s weather cache.
  - `EnvironmentContextView.tsx:94-99, 129-133, 280, 304, 490-585`: expose backend `EnvironmentalAnomalyDetector` (`anomaly_detector.py`) over REST instead of computing `(pm25 - 45)/12` client-side, remove `948` hPa and `temp + 1.2` fallbacks, wire `fetchEnvironmentStations()`, and stop labeling simulated diurnal fallback data as `LIVE` / `OPEN-METEO / CAAQMS`.
- **[DONE #125] BUG-83 (HIGH): Fix Scenario Studio Parameter Ignorance, Fallback Engine Transparency, & Negative Delta Bugs**
  - `simulation/runner.py:107-239`: apply `demand_multiplier` (`--scale`), dynamic `green_extension_sec`, and `coordination_offset_sec` in native SUMO runs (not just static XML files / `SEG-NR-EB-01` fallback), and return `engineUsed` (`SUMO_TRACI` vs `CALIBRATED_KINEMATIC_FALLBACK`) in `ScenarioRunResponse` so the UI does not falsely label algebraic runs as live SUMO TraCI physics.
  - `ScenarioStudioView.tsx:132-138, 761-791, 861-870` + `scenarios.py:41-42`: fix `maxGreenExtensionSec` vs `greenExtensionSec` mismatch for `SCEN-TSP-01`, fix `"saved"` suffix when delay increases (`delta >= 0`), disallow proposing advisories from `SCEN-BASE-01` zero-delta baseline runs, replace `sqlite3.connect` in `scenario_service.py:334-408` with async SQLAlchemy session persistence, and generalize templates/targets beyond hardcoded Pune URNs using `study_area_id`.
- **[DONE #126] BUG-84 (HIGH): Replace Synthetic Evaluation Benchmarks, Static Audit Table, & Incomplete Export Bundle**
  - `evaluation_service.py:108, 167, 198`: evaluate models against real database telemetry windows alongside generated benchmarks, expose `30m`/`60m` or clearly reflect supported horizons dynamically without placeholder rows, and support `study_area_id` in `evaluation.py` and `report_generator.py` (removing hardcoded `REP-PUNE-NR-*`, Pune length `1.8 km`, and Phoenix/Solitaire/Hyatt assets).
  - `PilotEvaluationView.tsx:865, 967-1033`: render Tab 3 `"Corridor Provenance & Asset Audit"` dynamically from `report` / API instead of 7 static Pune JSX rows, and separate backend fetch failure state from `"No active critical advisories"`.
  - `evaluation.py:52-72`: include GeoJSON topology assets and `auditLogs` in `/export/corridor-bundle`, replace raw `sqlite3` in `report_generator.py:25-56` with active DB session, check `quarantine_observations` before claiming 100% physical bound compliance (`line 196`), and fix `+-` throughput formatting (`line 260`).

---

## Pillar E: Recommendations Governance, Operations Map Layers, Health, & Platform Docs

- **[DONE #127] BUG-85 (HIGH): Fix Illusory Authorization Inputs, Dismiss-Issues-MDO Bug, & Non-Postgres Advisory Persistence**
  - `AuthorizeAdvisoryModal.tsx:41-115, 224-396` & `recommendations.py:158-212`: display actual authenticated JWT officer identity rather than overwriting discarded fake inputs (`MCC-OPS-4091` / `MCC-SUP-1088`), wire `reviewRecommendation()` (`POST /recommendations/{id}/review`) for `UNDER_REVIEW` and `DISMISSED` instead of routing them through `/authorize` to mint `MDO-*` dispatch orders, validate statutory safety bounds & checklist before authorizing (`rule_engine.py:548-550`), replace raw `sqlite3` in `rule_engine.py:939-983` with async active DB persistence, and scope `rule_engine.py` / `RecommendationsView.tsx` / `EntityDetailDrawer.tsx` + `/state/compare` by `activeStudyArea`.
  - `EntityDetailDrawer.tsx:68, 90-98, 474` & `state.py:349-359`: stop defaulting missing `liveStateA` to `SIMULATION`, stop fabricating defaults (`45 km/h`, `2200 veh/h`) in `/state/compare`, and use canonical segment LOS instead of hardcoded speed cutoffs or `"Divided Arterial"` text.
- **[DONE #128] BUG-86 (MEDIUM): Fix SystemHealthView Silent Failures, Hardcoded Counts, & Catalog Provenance Mismatches**
  - `backend/api/v1/endpoints/health.py:105-160`: query dynamic DB table count (45, not hardcoded `29`), load study-area/DB asset counts instead of hardcoded 10 Pune items, and handle non-Pune SUMO validation.
  - `frontend/src/components/views/SystemHealthView.tsx:139-157, 193-194, 569-772` & `api.ts:657-789`: propagate HTTP `401/403` errors instead of swallowing into `null` (so streamer controls & catalog show real error/empty states), query `fetchTrafficRollups` instead of proxying DB status, remove hardcoded `?? 10` / `0 Active` / `15m Traffic / 60m Energy` text, fix `datasets.py` path resolution, and fix duplicate `manifest_osm_network.json` + non-standard `DERIVED` / `LIVE_API` modes in `data/manifests/catalog.json`.
- **[DONE #129] BUG-87 (MEDIUM): Remove Hardcoded Pune Cutouts/Layers in `MapOperationsView` & Surface Missing Modules / Dead Controls**
  - `MapOperationsView.tsx:83-267, 485-501, 796-825` & `studyAreaGeoJson.ts:85-109, 148`: parameterize stoplines, junction boxes, zebra crossings, map bounds, and diorama mask cutout dynamically from `activeStudyArea` (and support `MultiPolygon` buildings), display a fallback warning when Mapbox token/load fails, stop substituting `0` crowd density in custom study area previews, and fix `PREDICTED`/`STALE`/`INVALID` labels in `CorridorMetricsCard.tsx:131, 148`.
  - Unwired / Dead Features & Spec Discrepancies: authenticate `POST /transit/stops/{id}/observations` (`transit.py:116`), return `404` on unknown transit `stop_id`, generalize `spatial.py` & `telemetry_streamer.py` & `shm_service.py` for custom study areas, seed/wire `shm_telemetry` and `GET /analytics/drift` or reconcile documentation in `AboutPlatformView.tsx`, remove/hide dead `CesiumCorridorViewer.tsx` / `SettingsModal.tsx` unwired toggles / `Header.tsx` unused props, and fix dead `AUDIT TRAIL` (`#contact`) scroll button in `AgencyCommandShowcase.tsx:426-436` + honest `"Illustrative Reference Benchmarks"` labeling on `LandingPageView.tsx`.
