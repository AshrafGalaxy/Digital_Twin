# Cloud Deployment Architecture & Operations Guide

This platform uses a three-service split designed for low cost, WebSocket stability, and predictable request budgets across free/hobby service tiers:

1. **Frontend (Static SPA) on Vercel:** Builds from `frontend/` (`npm run build` -> `dist/`) using [frontend/vercel.json](../frontend/vercel.json) and serves static Vite + Cesium + Mapbox bundles via CDN.
2. **Backend (FastAPI + WebSocket + Telemetry Worker) on Railway (or Render):** Runs a single persistent container from the root [Dockerfile](../Dockerfile) and [railway.json](../railway.json) so WebSockets (`/api/v1/stream/state`), `telemetry_streamer`, ML inference, and `SlidingWindowRateLimiter` run coherently in-process without serverless timeout or cold-start fragmentation.
3. **Database (PostgreSQL + Pooler) on Supabase:** Persists authoritative observed state, advisory logs, and audit records via Supabase Supavisor Session Pooler (`aws-0-<region>.pooler.supabase.com:5432`) for IPv4 container compatibility.

---

## 1. Supabase Setup (PostgreSQL Persistence)

Supabase already has project provisioning support via `backend/core/database.py` (`is_hosted_pooler_url()` and `build_postgres_engine_kwargs()` configure `statement_cache_size=0`, `ssl=require`, bounded pool size 5, max overflow 5, and 300s connection recycling).

Use the **Session Pooler** connection string (IPv4-compatible) from Supabase Dashboard -> Project Settings -> Database -> Connection String:

```text
DATABASE_BACKEND=postgres
DATABASE_URL=postgresql+asyncpg://postgres.<PROJECT_REF>:<DB_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres
```

Important notes:
- Do not rely on `db.<PROJECT_REF>.supabase.co:5432` from IPv4-only container networks (it may resolve to IPv6 only).
- Set `DATABASE_BACKEND=postgres` explicitly in cloud environments so ephemeral containers never fall back silently to local SQLite.
- Schema parity: `infrastructure/postgres/init.sql` includes all 45 relational and telemetry tables (including `advisory_recommendations`), matching the SQLite schema in `backend/core/schema_migrator.py`.

---

## 2. Backend Setup on Railway (or Render Docker Service)

Deploy from the repository root (`Dockerfile` + `railway.json`). `.dockerignore` excludes `frontend/`, `node_modules/`, `.venv/`, `mlruns/`, and local `data/*.db` files so the container builds fast (~15 MB app/data/model payload).

### Required Production Environment Variables

| Variable | Example / Requirement | Reason |
| :--- | :--- | :--- |
| `ENVIRONMENT` | `production` | Activates production startup guards (`validate_production_security()`). |
| `DATABASE_BACKEND` | `postgres` | Forces Supabase PostgreSQL without SQLite fallback. |
| `DATABASE_URL` | `postgresql+asyncpg://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres` | IPv4-compatible Supavisor Session Pooler URL. |
| `MUNICIPAL_JWT_SECRET` | `<32+ byte hex secret>` | Signs and validates municipal session tokens. |
| `MQTT_PASSWORD` | `<non-default strong password>` | Required by `validate_production_security()` (refuses `twin_secret_dev`). |
| `MQTT_USERNAME` | `twin_service` | Required in production mode. |
| `ALLOWED_HOSTS` | `<your-backend>.up.railway.app,healthcheck.railway.app` | Must include your public domain and `healthcheck.railway.app` so `TrustedHostControlMiddleware` accepts Railway health probes on `/health`. |
| `CORS_ORIGINS` | `https://<your-frontend>.vercel.app` | Exact Vercel frontend origin(s), comma-separated. |
| `TRUST_PROXY_HEADERS` | `true` | Extracts real client IP from `X-Forwarded-For` behind Railway/Render load balancers so all users do not share one rate-limit IP bucket. |
| `TELEMETRY_STREAMER_ENABLED` | `true` | Runs the 5-second corridor telemetry streamer loop. |
| `TELEMETRY_STREAMER_INTERVAL_SEC` | `5.0` | Matches WebSocket push cadence cleanly. |
| `AUTH_ENABLED` | `true` | Enforces stakeholder authentication in hosted environments. |

---

## 3. Frontend Setup on Vercel

Create the Vercel project pointing to **Root Directory: `frontend`** (Framework Preset: `Vite`).

### Required Vercel Environment Variables

| Variable | Example Value | Purpose |
| :--- | :--- | :--- |
| `VITE_MAPBOX_TOKEN` | `pk.eyJ...` | Mapbox GL vector tiles and 3D terrain/buildings. |
| `VITE_API_BASE` | `https://<your-backend>.up.railway.app/api/v1` | Direct REST target (avoids Vercel proxy rewrites on telemetry calls). |
| `VITE_WS_BASE` | `wss://<your-backend>.up.railway.app/api/v1/stream/state` | Direct secure WebSocket target to the persistent FastAPI container. |

---

## 4. Built-In Rate-Limit & Request-Budget Protections

To prevent hitting Vercel Hobby limits or backend `RateLimitMiddleware` ceilings (`120` compute requests / `60s` per client IP) during page updates and multi-tab usage:

- **Direct Origin Separation:** Browser REST and WebSocket traffic hits FastAPI directly via `VITE_API_BASE` / `VITE_WS_BASE` instead of hopping through Vercel Edge rewrites on every telemetry frame.
- **Zero Requests on Landing & Mobile Lockout:** `App.tsx` defers asset initialization (`loadAssets`) and WebSocket streaming (`connectStateStream`) until an authenticated desktop console session is active. Public `#landing` / `#provisioning` visitors and blocked mobile viewports fire zero dashboard API or WebSocket requests.
- **Strict Mobile Console Lockout:** Phone viewports narrower than `640px` keep the responsive landing and provisioning views accessible while strictly blocking console/auth routes and offering native desktop link handoff (`Share`, `Copy Link`, `Email to Self`).
- **General Read Rate-Limit & Cache-Control:** `RateLimitMiddleware` enforces `RATE_LIMIT_READ_REQUESTS` (`240` / `60s` per IP across `/api/v1/*`, excluding health probes) alongside existing `auth` (`25` / `60s`) and `compute` (`120` / `60s`) tiers, and attaches `Cache-Control` headers (`30s` on static asset/spatial endpoints, `5s` on live telemetry snapshot GETs).
- **WebSocket-First SPaT Updates:** `MapOperationsView` and `TrafficAnalyticsView` apply `SPAT_PHASE_CHANGED` and `TRANSIT_STOP_UPDATED` frames from `/api/v1/stream/state` and suppress high-frequency 2s-2.5s SPaT REST polling whenever WebSocket `streamState === 'connected'`.
- **Tab-Visibility Gating:** Background browser tabs pause periodic polling (`SPaT`, `LOS`, `transit`, and `energy` intervals) whenever `document.visibilityState === 'hidden'`, triggering a single refresh on tab focus.
- **Relaxed Analytical Cadence:** Heavy compute intervals (`corridor/los` and multi-call `energy` polling) run on `30s` and `15s` visible cadences rather than `5s-15s` bursts.
