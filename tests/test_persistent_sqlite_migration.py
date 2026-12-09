import asyncio
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from backend.core.schema_migrator import _migrate_sqlite
from backend.main import app
from backend.services.shm_service import shm_service


def test_persistent_legacy_sqlite_migration_upgrades_before_indexing(tmp_path: Path) -> None:
    """
    Reproduces BUG-97: pre-study_area_id persistent SQLite tables must have
    ALTER TABLE column additions and backfills applied BEFORE CREATE INDEX DDL.
    """
    legacy_db = tmp_path / "legacy_persistent.db"
    conn = sqlite3.connect(legacy_db)
    try:
        conn.executescript(
            """
            CREATE TABLE study_areas (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL
            );
            INSERT INTO study_areas (id, name) VALUES ('urn:ngsi-ld:StudyArea:TEST:AREA', 'Test Corridor');

            CREATE TABLE building_zones (
                id TEXT PRIMARY KEY,
                study_area_id TEXT REFERENCES study_areas(id),
                building_name TEXT NOT NULL
            );
            INSERT INTO building_zones (id, study_area_id, building_name)
            VALUES ('urn:ngsi-ld:Building:TEST:BLD-01', 'urn:ngsi-ld:StudyArea:TEST:AREA', 'Test Facility');

            CREATE TABLE traffic_15m_aggregates (
                bucket_15m TIMESTAMP NOT NULL,
                segment_id TEXT NOT NULL,
                avg_speed_kmh REAL,
                PRIMARY KEY (bucket_15m, segment_id)
            );

            CREATE TABLE building_thermal_zones (
                id TEXT PRIMARY KEY,
                building_id TEXT NOT NULL,
                zone_name TEXT NOT NULL,
                floor_number INTEGER NOT NULL,
                floor_area_sqm REAL NOT NULL,
                thermal_capacitance_cin REAL NOT NULL,
                thermal_capacitance_cenv REAL NOT NULL,
                thermal_resistance_r1 REAL NOT NULL,
                thermal_resistance_r2 REAL NOT NULL
            );
            INSERT INTO building_thermal_zones
            VALUES ('ZONE-1', 'urn:ngsi-ld:Building:TEST:BLD-01', 'Zone 1', 1, 500.0, 100.0, 200.0, 0.5, 1.0);

            CREATE TABLE solar_pv_arrays (
                id TEXT PRIMARY KEY,
                facility_id TEXT NOT NULL,
                inverter_id TEXT NOT NULL,
                collector_area_sqm REAL NOT NULL,
                rated_peak_power_kw REAL NOT NULL
            );
            INSERT INTO solar_pv_arrays
            VALUES ('PV-1', 'urn:ngsi-ld:Building:TEST:BLD-01', 'INV-1', 250.0, 45.0);

            CREATE TABLE shm_telemetry (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                structure_id TEXT NOT NULL,
                structure_name TEXT,
                span_id TEXT NOT NULL,
                sensor_id TEXT NOT NULL,
                observed_at TIMESTAMP NOT NULL,
                vibration_ppv_mms REAL NOT NULL,
                strain_microstrain REAL NOT NULL,
                resonant_freq_hz REAL NOT NULL,
                resonant_baseline_hz REAL NOT NULL,
                resonant_drift_pct REAL NOT NULL,
                temperature_celsius REAL NOT NULL,
                hcv_axle_load_tonnes REAL,
                integrity_status TEXT NOT NULL DEFAULT 'NOMINAL',
                source_mode TEXT NOT NULL DEFAULT 'LIVE',
                quality_score REAL NOT NULL DEFAULT 1.0,
                provenance_metadata TEXT NOT NULL DEFAULT '{}'
            );
            INSERT INTO shm_telemetry (
                structure_id, structure_name, span_id, sensor_id, observed_at,
                vibration_ppv_mms, strain_microstrain, resonant_freq_hz,
                resonant_baseline_hz, resonant_drift_pct, temperature_celsius
            ) VALUES (
                'urn:ngsi-ld:Building:TEST:BLD-01', 'Test Overpass', 'SPAN-1', 'SHM-S1',
                '2026-12-08T10:00:00Z', 1.1, 80.0, 4.48, 4.50, -0.44, 26.0
            );
            """
        )
        conn.commit()
    finally:
        conn.close()

    async def _run_upgrade() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{legacy_db.as_posix()}", echo=False)
        factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
        try:
            async with factory() as session:
                await _migrate_sqlite(session)
                # Second execution verifies strict idempotency on upgraded schemas
                await _migrate_sqlite(session)

                for table in ("building_thermal_zones", "solar_pv_arrays", "shm_telemetry"):
                    col_res = await session.execute(text(f"PRAGMA table_info({table})"))
                    col_names = [row[1] for row in col_res.fetchall()]
                    assert "study_area_id" in col_names

                    backfill = await session.execute(text(f"SELECT study_area_id FROM {table} LIMIT 1"))
                    assert backfill.scalar() == "urn:ngsi-ld:StudyArea:TEST:AREA"

                idx_res = await session.execute(
                    text("SELECT name FROM sqlite_master WHERE type = 'index'")
                )
                index_names = {row[0] for row in idx_res.fetchall()}
                assert "idx_thermal_zones_study_area" in index_names
                assert "idx_solar_arrays_study_area" in index_names
                assert "idx_scenario_kpis_run" in index_names
                assert "idx_ingestion_errors_time" in index_names
                assert "idx_audit_events_time" in index_names

                structures = await shm_service.get_monitored_structures(
                    session, study_area_id="urn:ngsi-ld:StudyArea:TEST:AREA"
                )
                assert len(structures) == 1
                assert structures[0].structureId == "urn:ngsi-ld:Building:TEST:BLD-01"
        finally:
            await engine.dispose()

    asyncio.run(_run_upgrade())


def test_shm_structures_endpoint_returns_200_after_migration() -> None:
    """Verifies GET /api/v1/shm/structures succeeds cleanly with 200 OK."""
    client = TestClient(app)
    res = client.get("/api/v1/shm/structures")
    assert res.status_code == 200
    assert isinstance(res.json(), list)
