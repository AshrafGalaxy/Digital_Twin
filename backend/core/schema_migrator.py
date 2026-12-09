"""
schema_migrator.py

Automatic database schema initializer and spatial asset seeder for the Digital Twin Platform (P4-A).
Ensures all 18 tables are properly initialized and authoritative corridor assets
are seeded upon application startup across PostgreSQL/TimescaleDB and SQLite.
"""

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .database import get_active_backend, persistence_manager

logger = logging.getLogger("digital_twin.migrator")

# Locate data directory relative to project root or current working dir
BASE_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BASE_DIR / "data"
if not DATA_DIR.exists() and (Path.cwd() / "data").exists():
    DATA_DIR = Path.cwd() / "data"

SQLITE_TABLE_DDL = [
    # 1. Study Areas
    """
    CREATE TABLE IF NOT EXISTS study_areas (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        country TEXT NOT NULL,
        primary_highway TEXT,
        corridor_length_km REAL,
        boundary_version TEXT NOT NULL,
        crs TEXT NOT NULL DEFAULT 'EPSG:4326',
        geom TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 2. Intersections
    """
    CREATE TABLE IF NOT EXISTS intersections (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        name TEXT NOT NULL,
        control_type TEXT NOT NULL DEFAULT 'SIGNALIZED',
        cycle_time_sec INTEGER DEFAULT 120,
        phases_count INTEGER DEFAULT 4,
        geom TEXT NOT NULL,
        properties TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 3. Road Segments
    """
    CREATE TABLE IF NOT EXISTS road_segments (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        name TEXT NOT NULL,
        direction TEXT NOT NULL,
        from_intersection TEXT REFERENCES intersections(id),
        to_intersection TEXT REFERENCES intersections(id),
        length_meters REAL NOT NULL,
        lane_count INTEGER NOT NULL DEFAULT 3,
        speed_limit_kmh REAL NOT NULL DEFAULT 50.0,
        free_flow_speed_kmh REAL NOT NULL DEFAULT 45.0,
        capacity_veh_per_hour INTEGER DEFAULT 3600,
        osm_highway TEXT DEFAULT 'primary',
        geom TEXT NOT NULL,
        properties TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 4. Sensors
    """
    CREATE TABLE IF NOT EXISTS sensors (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        name TEXT NOT NULL,
        linked_segment_id TEXT REFERENCES road_segments(id),
        direction TEXT NOT NULL,
        sensor_type TEXT NOT NULL DEFAULT 'INDUCTIVE_LOOP_EMULATION',
        supported_source_modes TEXT NOT NULL DEFAULT '["REPLAY", "SIMULATION", "LIVE"]',
        sampling_interval_sec INTEGER NOT NULL DEFAULT 60,
        freshness_threshold_sec INTEGER NOT NULL DEFAULT 180,
        geom TEXT NOT NULL,
        properties TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 5. Building Zones
    """
    CREATE TABLE IF NOT EXISTS building_zones (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'COMMERCIAL_RETAIL',
        gross_floor_area_sqm REAL NOT NULL,
        occupancy_type TEXT,
        sanctioned_load_kva REAL,
        contract_demand_kw REAL,
        geom TEXT,
        properties TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 6. Entity Current State
    """
    CREATE TABLE IF NOT EXISTS entity_current_state (
        entity_id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        source_mode TEXT NOT NULL,
        observed_at TIMESTAMP NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        metrics TEXT NOT NULL DEFAULT '{}',
        quality_status TEXT NOT NULL DEFAULT 'VALID',
        freshness_seconds REAL DEFAULT 0.0
    );
    """,
    # 7. Traffic Observations
    """
    CREATE TABLE IF NOT EXISTS traffic_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observed_at TIMESTAMP NOT NULL,
        sensor_id TEXT NOT NULL,
        segment_id TEXT NOT NULL,
        source_mode TEXT NOT NULL,
        average_speed_kmh REAL,
        vehicle_flow_per_hour REAL,
        occupancy_percent REAL,
        queue_length_meters REAL,
        congestion_index REAL,
        quality_flag TEXT NOT NULL DEFAULT 'VALID',
        raw_payload TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 8. Energy Observations
    """
    CREATE TABLE IF NOT EXISTS energy_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observed_at TIMESTAMP NOT NULL,
        building_id TEXT NOT NULL,
        source_mode TEXT NOT NULL,
        active_power_kw REAL NOT NULL,
        reactive_power_kvar REAL,
        power_factor REAL,
        energy_consumption_kwh REAL,
        quality_flag TEXT NOT NULL DEFAULT 'VALID',
        raw_payload TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 9. Environment Observations
    """
    CREATE TABLE IF NOT EXISTS environment_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observed_at TIMESTAMP NOT NULL,
        station_id TEXT NOT NULL,
        source_mode TEXT NOT NULL,
        aqi_value REAL,
        pm25 REAL,
        pm10 REAL,
        temperature_c REAL,
        relative_humidity_pct REAL,
        precipitation_mm REAL,
        quality_flag TEXT NOT NULL DEFAULT 'VALID',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 10. Model Versions
    """
    CREATE TABLE IF NOT EXISTS model_versions (
        id TEXT PRIMARY KEY,
        domain TEXT NOT NULL,
        algorithm TEXT NOT NULL,
        horizon_minutes INTEGER NOT NULL,
        training_data_version TEXT NOT NULL,
        metrics TEXT NOT NULL DEFAULT '{}',
        is_active INTEGER NOT NULL DEFAULT 0,
        approved_for_demo INTEGER NOT NULL DEFAULT 0,
        model_card_path TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 11. Forecasts
    """
    CREATE TABLE IF NOT EXISTS forecasts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        generated_at TIMESTAMP NOT NULL,
        target_timestamp TIMESTAMP NOT NULL,
        entity_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        model_version_id TEXT REFERENCES model_versions(id),
        horizon_minutes INTEGER NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'PREDICTED',
        predicted_value REAL NOT NULL,
        unit TEXT NOT NULL,
        confidence_lower REAL,
        confidence_upper REAL,
        input_quality_status TEXT NOT NULL DEFAULT 'VALID',
        features_used TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 12. Scenario Templates
    """
    CREATE TABLE IF NOT EXISTS scenario_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        category TEXT NOT NULL DEFAULT 'MOBILITY_SIGNAL',
        parameters_schema TEXT NOT NULL,
        default_parameters TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 13. Scenario Runs
    """
    CREATE TABLE IF NOT EXISTS scenario_runs (
        id TEXT PRIMARY KEY,
        template_id TEXT REFERENCES scenario_templates(id),
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        source_mode TEXT NOT NULL DEFAULT 'SIMULATION',
        network_version TEXT NOT NULL,
        demand_version TEXT NOT NULL,
        random_seed INTEGER NOT NULL DEFAULT 42,
        parameters TEXT NOT NULL,
        started_at TIMESTAMP,
        completed_at TIMESTAMP,
        error_message TEXT,
        artifact_paths TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 14. Scenario KPIs
    """
    CREATE TABLE IF NOT EXISTS scenario_kpis (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scenario_run_id TEXT REFERENCES scenario_runs(id),
        is_baseline INTEGER NOT NULL DEFAULT 0,
        average_travel_time_sec REAL,
        average_delay_sec REAL,
        p95_queue_length_meters REAL,
        throughput_veh_per_hour REAL,
        delta_vs_baseline TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 15. Recommendations
    """
    CREATE TABLE IF NOT EXISTS recommendations (
        id TEXT PRIMARY KEY,
        generated_at TIMESTAMP NOT NULL,
        domain TEXT NOT NULL,
        urgency TEXT NOT NULL DEFAULT 'MEDIUM',
        title TEXT NOT NULL,
        rationale TEXT NOT NULL,
        advisory_action TEXT NOT NULL,
        evidence TEXT NOT NULL,
        human_approval_required INTEGER NOT NULL DEFAULT 1,
        review_status TEXT NOT NULL DEFAULT 'PENDING',
        reviewed_at TIMESTAMP,
        reviewer_notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 16. Ingestion Errors
    """
    CREATE TABLE IF NOT EXISTS ingestion_errors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        topic TEXT NOT NULL,
        source_mode TEXT,
        raw_payload TEXT,
        error_reason TEXT NOT NULL,
        validation_failures TEXT DEFAULT '{}'
    );
    """,
    # 17. Audit Events
    """
    CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        emitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        event_type TEXT NOT NULL,
        source_service TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '{}'
    );
    """,
    # 18. Quarantine Observations
    """
    CREATE TABLE IF NOT EXISTS quarantine_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quarantined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        entity_id TEXT,
        entity_type TEXT,
        source_mode TEXT,
        observed_at TIMESTAMP,
        rejection_reason TEXT NOT NULL,
        raw_payload TEXT NOT NULL,
        validation_details TEXT DEFAULT '{}'
    );
    """,
    # 19. Continuous 15m Aggregates (P4-B)
    """
    CREATE TABLE IF NOT EXISTS traffic_15m_aggregates (
        bucket_15m TIMESTAMP NOT NULL,
        segment_id TEXT NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'REPLAY',
        sample_count INTEGER NOT NULL DEFAULT 1,
        avg_speed_kmh REAL NOT NULL,
        p85_speed_kmh REAL,
        total_flow_veh REAL NOT NULL,
        avg_occupancy_percent REAL NOT NULL,
        avg_queue_length_meters REAL NOT NULL,
        max_queue_length_meters REAL NOT NULL,
        avg_congestion_index REAL NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (bucket_15m, segment_id, source_mode)
    );
    """,
    # 20. Spatial Road Segment Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_road_segment_map (
        segment_id TEXT PRIMARY KEY,
        sumo_edge_id TEXT NOT NULL,
        name TEXT NOT NULL,
        direction TEXT NOT NULL,
        from_junction TEXT,
        to_junction TEXT,
        length_meters REAL NOT NULL,
        lane_count INTEGER NOT NULL,
        speed_limit_kmh REAL NOT NULL,
        osm_highway TEXT DEFAULT 'primary',
        coordinates TEXT NOT NULL,
        lanes_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 21. Spatial Intersection Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_intersection_map (
        intersection_id TEXT PRIMARY KEY,
        sumo_junction_id TEXT NOT NULL,
        name TEXT NOT NULL,
        control_type TEXT NOT NULL DEFAULT 'SIGNALIZED',
        coordinates TEXT NOT NULL,
        cycle_time_sec INTEGER DEFAULT 120,
        phases_count INTEGER DEFAULT 4,
        approach_edges TEXT NOT NULL DEFAULT '[]',
        departure_edges TEXT NOT NULL DEFAULT '[]',
        tls_program_id TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 22. Spatial Signal Controller Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_signal_controller_map (
        controller_id TEXT PRIMARY KEY,
        intersection_id TEXT NOT NULL,
        sumo_tls_id TEXT NOT NULL,
        cycle_time_sec INTEGER DEFAULT 120,
        signal_groups_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 23. Spatial Building Zone Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_building_zone_map (
        building_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'COMMERCIAL_RETAIL',
        gross_floor_area_sqm REAL NOT NULL,
        contract_demand_kw REAL NOT NULL,
        height_meters REAL NOT NULL DEFAULT 28.0,
        building_levels INTEGER NOT NULL DEFAULT 6,
        model_fidelity_level TEXT NOT NULL DEFAULT 'B2',
        roof_type TEXT DEFAULT 'FLAT_COMMERCIAL',
        color_tint TEXT DEFAULT '#2A4B54',
        centroid TEXT NOT NULL,
        footprint_polygon TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 24. Spatial Sensor Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_sensor_map (
        sensor_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        segment_id TEXT,
        sumo_edge_id TEXT,
        direction TEXT NOT NULL DEFAULT 'EASTBOUND',
        coordinates TEXT NOT NULL,
        elevation_meters REAL DEFAULT 1.5,
        sensor_type TEXT NOT NULL,
        sampling_interval_sec INTEGER DEFAULT 60,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 25. Spatial Scenario Geometry Map (Phase 8A)
    """
    CREATE TABLE IF NOT EXISTS spatial_scenario_geometry_map (
        scenario_template_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        corridor_edge_ids TEXT NOT NULL DEFAULT '[]',
        junction_ids TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 26. Segment Level of Service History (TASK-01)
    """
    CREATE TABLE IF NOT EXISTS segment_los_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id TEXT NOT NULL,
        observed_at TIMESTAMP NOT NULL,
        volume_capacity_ratio REAL NOT NULL,
        density_veh_km REAL NOT NULL,
        congestion_index REAL NOT NULL,
        los_grade TEXT NOT NULL,
        operational_condition TEXT NOT NULL,
        policy_standard TEXT NOT NULL DEFAULT 'INDO_HCM',
        source_mode TEXT NOT NULL DEFAULT 'REPLAY',
        quality_score REAL NOT NULL DEFAULT 0.98,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 27. Signal Timing Recommendations (TASK-02)
    """
    CREATE TABLE IF NOT EXISTS timing_recommendations (
        id TEXT PRIMARY KEY,
        intersection_id TEXT NOT NULL,
        generated_at TIMESTAMP NOT NULL,
        target_cycle_sec INTEGER NOT NULL,
        baseline_cycle_sec INTEGER NOT NULL,
        total_lost_time_sec INTEGER NOT NULL,
        critical_flow_ratio_y REAL NOT NULL,
        phases_json TEXT NOT NULL,
        baseline_delay_sec_veh REAL NOT NULL,
        optimal_delay_sec_veh REAL NOT NULL,
        estimated_delay_reduction_sec REAL NOT NULL,
        estimated_delay_reduction_pct REAL NOT NULL,
        max_saturation REAL NOT NULL,
        pedestrian_invariant_verified INTEGER NOT NULL DEFAULT 1,
        source_mode TEXT NOT NULL DEFAULT 'PREDICTED',
        status TEXT NOT NULL DEFAULT 'REQUIRES_HUMAN_APPROVAL',
        reviewed_by TEXT,
        reviewed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 28. Signal Phase History (TASK-08 / SPaT Controller Ingestion)
    """
    CREATE TABLE IF NOT EXISTS signal_phase_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        intersection_id TEXT NOT NULL,
        phase_id INTEGER NOT NULL,
        phase_name TEXT NOT NULL,
        color TEXT NOT NULL,
        duration_sec REAL NOT NULL,
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'REPLAY',
        quality_status TEXT NOT NULL DEFAULT 'VALID',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 29. Advisory Audit Log (TASK-10 / Human-in-the-Loop Operator Authorization)
    """
    CREATE TABLE IF NOT EXISTS advisory_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        audit_id TEXT UNIQUE NOT NULL,
        recommendation_id TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        previous_status TEXT NOT NULL,
        new_status TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        badge_id TEXT,
        shift_id TEXT,
        justification_notes TEXT,
        dispatch_order_id TEXT,
        dispatch_payload_json TEXT NOT NULL,
        tamper_evident_hash TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 30. Canonical Electrical Network Nodes (Energy TASK-01)
    """
    CREATE TABLE IF NOT EXISTS energy_network_nodes (
        node_id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        name TEXT NOT NULL,
        node_type TEXT NOT NULL,
        parent_node_id TEXT REFERENCES energy_network_nodes(node_id),
        nominal_voltage_kv REAL NOT NULL,
        rated_capacity_kva REAL NOT NULL,
        rated_current_amps REAL NOT NULL,
        phase_count INTEGER NOT NULL DEFAULT 3,
        coordinates TEXT,
        properties TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 31. Multi-Asset Electrical Telemetry (Energy TASK-01)
    """
    CREATE TABLE IF NOT EXISTS energy_asset_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_id TEXT NOT NULL REFERENCES energy_network_nodes(node_id),
        observed_at TIMESTAMP NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'SIMULATION',
        active_power_kw REAL NOT NULL,
        reactive_power_kvar REAL NOT NULL,
        apparent_power_kva REAL NOT NULL,
        power_factor REAL NOT NULL,
        voltage_v REAL NOT NULL,
        current_a REAL NOT NULL,
        frequency_hz REAL NOT NULL DEFAULT 50.00,
        voltage_unbalance_pct REAL NOT NULL DEFAULT 0.50,
        current_unbalance_pct REAL NOT NULL DEFAULT 1.20,
        device_metrics_json TEXT NOT NULL DEFAULT '{}',
        quality_status TEXT NOT NULL DEFAULT 'VALID',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 32. Access Inquiries
    """
    CREATE TABLE IF NOT EXISTS access_inquiries (
        id TEXT PRIMARY KEY,
        organization TEXT NOT NULL,
        work_email TEXT NOT NULL,
        contact_name TEXT NOT NULL,
        jurisdiction TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'Integrated Multi-Domain Digital Twin',
        infrastructure_scale TEXT DEFAULT '1-10 Intersections / Corridors',
        message TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'PENDING',
        assigned_role TEXT DEFAULT 'Municipal Analyst',
        reviewed_by TEXT,
        reviewed_at TIMESTAMP,
        rejection_reason TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 33. Magic Access Tokens
    """
    CREATE TABLE IF NOT EXISTS magic_access_tokens (
        token TEXT PRIMARY KEY,
        inquiry_id TEXT REFERENCES access_inquiries(id),
        email TEXT NOT NULL,
        contact_name TEXT NOT NULL,
        assigned_role TEXT NOT NULL DEFAULT 'Municipal Analyst',
        department TEXT NOT NULL DEFAULT 'Agency Operations',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        expires_at TIMESTAMP NOT NULL,
        redeemed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 34. Energy Power Balance History (Energy TASK-02)
    """
    CREATE TABLE IF NOT EXISTS energy_power_balance_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observed_at TIMESTAMP NOT NULL,
        substation_id TEXT NOT NULL,
        grid_import_kw REAL NOT NULL,
        solar_generation_kw REAL NOT NULL,
        bess_net_power_kw REAL NOT NULL,
        facility_total_load_kw REAL NOT NULL,
        technical_losses_kw REAL NOT NULL,
        power_balance_residual_kw REAL NOT NULL,
        feeder_metrics_json TEXT NOT NULL DEFAULT '[]',
        max_feeder_loading_ratio REAL NOT NULL,
        critical_feeder_id TEXT,
        thermal_alert_status TEXT NOT NULL DEFAULT 'NOMINAL',
        source_mode TEXT NOT NULL DEFAULT 'SIMULATION',
        quality_status TEXT NOT NULL DEFAULT 'VALID',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 35. Structural Health Monitoring (SHM) Telemetry (Traffic TASK-07)
    """
    CREATE TABLE IF NOT EXISTS shm_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        study_area_id TEXT REFERENCES study_areas(id),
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
        provenance_metadata TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 36. Building Thermal Zones (Energy TASK-03 / ENERGY-03)
    """
    CREATE TABLE IF NOT EXISTS building_thermal_zones (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        building_id TEXT NOT NULL,
        zone_name TEXT NOT NULL,
        floor_number INTEGER NOT NULL,
        floor_area_sqm REAL NOT NULL,
        thermal_capacitance_cin REAL NOT NULL,
        thermal_capacitance_cenv REAL NOT NULL,
        thermal_resistance_r1 REAL NOT NULL,
        thermal_resistance_r2 REAL NOT NULL,
        chiller_cooling_cop REAL NOT NULL DEFAULT 4.2,
        nominal_setpoint_c REAL NOT NULL DEFAULT 24.0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 37. Zone Occupancy and Thermal Telemetry (Energy TASK-03 / ENERGY-03)
    """
    CREATE TABLE IF NOT EXISTS zone_occupancy_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        zone_id TEXT NOT NULL,
        observed_at TIMESTAMP NOT NULL,
        occupant_count INTEGER NOT NULL,
        co2_ppm REAL NOT NULL,
        occupancy_density_pax_sqm REAL NOT NULL,
        hvac_mode TEXT NOT NULL,
        current_temp_c REAL NOT NULL,
        envelope_temp_c REAL NOT NULL,
        cooling_kw_th REAL NOT NULL,
        chiller_electrical_kw REAL NOT NULL,
        ashrae55_compliant BOOLEAN NOT NULL DEFAULT 1,
        source_mode TEXT NOT NULL DEFAULT 'SIMULATION',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 38. Solar PV Arrays (Energy TASK-05 / ENERGY-05)
    """
    CREATE TABLE IF NOT EXISTS solar_pv_arrays (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        facility_id TEXT NOT NULL,
        inverter_id TEXT NOT NULL,
        collector_area_sqm REAL NOT NULL,
        nominal_efficiency REAL NOT NULL DEFAULT 0.185,
        thermal_derating_coeff REAL NOT NULL DEFAULT 0.004,
        tilt_degrees REAL NOT NULL DEFAULT 18.0,
        azimuth_degrees REAL NOT NULL DEFAULT 180.0,
        rated_peak_power_kw REAL NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 39. Solar PV Forecasts (Energy TASK-05 / ENERGY-05)
    """
    CREATE TABLE IF NOT EXISTS solar_pv_forecasts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        array_id TEXT REFERENCES solar_pv_arrays(id),
        forecast_generated_at TIMESTAMP NOT NULL,
        target_timestamp TIMESTAMP NOT NULL,
        expected_power_kw REAL NOT NULL,
        ghi_w_per_sqm REAL NOT NULL,
        cell_temperature_c REAL NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'PREDICTED',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 40. Replay Sessions (ENH-07: Multi-worker and restart-safe playback state)
    """
    CREATE TABLE IF NOT EXISTS replay_sessions (
        session_id TEXT PRIMARY KEY DEFAULT 'default',
        is_playing BOOLEAN NOT NULL DEFAULT 0,
        minutes_ago INTEGER NOT NULL DEFAULT 0,
        speed REAL NOT NULL DEFAULT 1.0,
        source_mode TEXT NOT NULL DEFAULT 'SIMULATION',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 41. Study Area Topologies (TASK-11: Location-agnostic network onboarding)
    """
    CREATE TABLE IF NOT EXISTS study_area_topologies (
        id TEXT PRIMARY KEY,
        study_area_id TEXT NOT NULL REFERENCES study_areas(id),
        version TEXT NOT NULL,
        network_geojson TEXT NOT NULL,
        sumo_net_file TEXT,
        intersections_count INTEGER NOT NULL DEFAULT 0,
        road_segments_count INTEGER NOT NULL DEFAULT 0,
        is_verified BOOLEAN NOT NULL DEFAULT 0,
        verification_layers_json TEXT NOT NULL DEFAULT '{}',
        calibration_params_json TEXT NOT NULL DEFAULT '{}',
        center_latitude REAL NOT NULL DEFAULT 0.0,
        center_longitude REAL NOT NULL DEFAULT 0.0,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        status TEXT NOT NULL DEFAULT 'UNVERIFIED_IMPORT',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 42. Transit Stops Registry (TASK-06: Corridor-generalized bus stops)
    """
    CREATE TABLE IF NOT EXISTS transit_stops (
        id TEXT PRIMARY KEY,
        study_area_id TEXT REFERENCES study_areas(id),
        segment_id TEXT,
        sumo_bus_stop_id TEXT,
        tsp_detector_id TEXT,
        junction_id TEXT,
        stop_name TEXT NOT NULL,
        platform_area_m2 REAL NOT NULL DEFAULT 45.0,
        latitude REAL NOT NULL DEFAULT 0.0,
        longitude REAL NOT NULL DEFAULT 0.0,
        routes_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 43. Transit Stop Observations (TASK-06: Privacy-preserving ToF optical crowd flow, segregated)
    """
    CREATE TABLE IF NOT EXISTS transit_stop_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stop_id TEXT NOT NULL REFERENCES transit_stops(id),
        observed_at TIMESTAMP NOT NULL,
        waiting_passengers INTEGER NOT NULL,
        alighting_estimate INTEGER NOT NULL DEFAULT 0,
        platform_area_m2 REAL NOT NULL DEFAULT 45.0,
        crowd_density_pax_m2 REAL NOT NULL,
        surge_risk TEXT NOT NULL DEFAULT 'LOW',
        surge_alert_triggered BOOLEAN NOT NULL DEFAULT 0,
        source_mode TEXT NOT NULL DEFAULT 'REPLAY',
        sensor_type TEXT NOT NULL DEFAULT 'TOF_OPTICAL_GRID',
        quality_score REAL NOT NULL DEFAULT 0.99,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 44. Transit Dwell Forecasts (TASK-06: PREDICTED dwell & T_ready outputs, segregated)
    """
    CREATE TABLE IF NOT EXISTS transit_dwell_forecasts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stop_id TEXT NOT NULL REFERENCES transit_stops(id),
        route_id TEXT NOT NULL DEFAULT 'BUS-CORRIDOR-01',
        model_version_id TEXT REFERENCES model_versions(id),
        forecast_generated_at TIMESTAMP NOT NULL,
        expected_dwell_sec REAL NOT NULL,
        lower_90_sec REAL NOT NULL,
        upper_90_sec REAL NOT NULL,
        predicted_boarding REAL NOT NULL,
        predicted_alighting REAL NOT NULL,
        t_ready_offset_sec REAL NOT NULL,
        crowd_density_pax_m2 REAL NOT NULL,
        surge_risk TEXT NOT NULL DEFAULT 'LOW',
        source_mode TEXT NOT NULL DEFAULT 'PREDICTED',
        shap_attributions_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """,
    # 45. Persistent Advisory Recommendations (survive restarts & reloads)
    """
    CREATE TABLE IF NOT EXISTS advisory_recommendations (
        recommendation_id TEXT PRIMARY KEY,
        domain TEXT NOT NULL,
        status TEXT NOT NULL,
        is_fixture INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """
]

SQLITE_INDEX_DDL = [
    "CREATE INDEX IF NOT EXISTS idx_traffic_obs_segment_time ON traffic_observations (segment_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_traffic_obs_sensor_time ON traffic_observations (sensor_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_energy_obs_building_time ON energy_observations (building_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_forecasts_target_entity ON forecasts (entity_id, target_timestamp DESC);",
    "CREATE INDEX IF NOT EXISTS idx_quarantine_rejection_reason ON quarantine_observations(rejection_reason);",
    "CREATE INDEX IF NOT EXISTS idx_quarantine_quarantined_at ON quarantine_observations(quarantined_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_quarantine_entity_id ON quarantine_observations(entity_id);",
    "CREATE INDEX IF NOT EXISTS idx_traffic_15m_seg_time ON traffic_15m_aggregates (segment_id, bucket_15m DESC, source_mode);",
    "CREATE INDEX IF NOT EXISTS idx_spatial_road_sumo_edge ON spatial_road_segment_map(sumo_edge_id);",
    "CREATE INDEX IF NOT EXISTS idx_spatial_inter_sumo_junc ON spatial_intersection_map(sumo_junction_id);",
    "CREATE INDEX IF NOT EXISTS idx_spatial_signal_tls ON spatial_signal_controller_map(sumo_tls_id);",
    "CREATE INDEX IF NOT EXISTS idx_segment_los_hist ON segment_los_history (segment_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_timing_rec_int ON timing_recommendations (intersection_id, generated_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_signal_phase_hist ON signal_phase_history (intersection_id, start_time DESC);",
    "CREATE INDEX IF NOT EXISTS idx_advisory_audit_rec ON advisory_audit_log (recommendation_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_advisory_audit_time ON advisory_audit_log (created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_advisory_recs_status ON advisory_recommendations (is_fixture, domain, status, updated_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_energy_nodes_parent ON energy_network_nodes (parent_node_id);",
    "CREATE INDEX IF NOT EXISTS idx_energy_nodes_study_area ON energy_network_nodes (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_energy_nodes_type ON energy_network_nodes (node_type);",
    "CREATE INDEX IF NOT EXISTS idx_energy_telemetry_asset_time ON energy_asset_telemetry (asset_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_energy_telemetry_obs ON energy_asset_telemetry (observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_inquiries_status ON access_inquiries (status, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_inquiries_email ON access_inquiries (work_email);",
    "CREATE INDEX IF NOT EXISTS idx_magic_tokens_status ON magic_access_tokens (status, expires_at);",
    "CREATE INDEX IF NOT EXISTS idx_magic_tokens_email ON magic_access_tokens (email);",
    "CREATE INDEX IF NOT EXISTS idx_power_balance_sub_time ON energy_power_balance_history (substation_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_power_balance_alert ON energy_power_balance_history (thermal_alert_status, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_shm_struct_time ON shm_telemetry (structure_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_shm_status ON shm_telemetry (integrity_status, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_shm_span_time ON shm_telemetry (span_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_zone_occ_zone_time ON zone_occupancy_telemetry (zone_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_thermal_zones_bld ON building_thermal_zones (building_id);",
    "CREATE INDEX IF NOT EXISTS idx_thermal_zones_study_area ON building_thermal_zones (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_solar_arrays_study_area ON solar_pv_arrays (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_env_obs_station_time ON environment_observations (station_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_road_segments_study_area ON road_segments (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_road_segments_from_intersection ON road_segments (from_intersection);",
    "CREATE INDEX IF NOT EXISTS idx_road_segments_to_intersection ON road_segments (to_intersection);",
    "CREATE INDEX IF NOT EXISTS idx_sensors_linked_segment ON sensors (linked_segment_id);",
    "CREATE INDEX IF NOT EXISTS idx_sensors_study_area ON sensors (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_solar_forecasts_array_time ON solar_pv_forecasts (array_id, target_timestamp DESC);",
    "CREATE INDEX IF NOT EXISTS idx_study_area_topologies_area ON study_area_topologies (study_area_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_transit_stops_area ON transit_stops (study_area_id);",
    "CREATE INDEX IF NOT EXISTS idx_transit_obs_stop_time ON transit_stop_observations (stop_id, observed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_transit_dwell_stop_time ON transit_dwell_forecasts (stop_id, forecast_generated_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_scenario_kpis_run ON scenario_kpis (scenario_run_id, is_baseline);",
    "CREATE INDEX IF NOT EXISTS idx_ingestion_errors_time ON ingestion_errors (occurred_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events (emitted_at DESC, event_type);"
]


async def _migrate_sqlite(session: AsyncSession) -> int:
    """Creates tables, upgrades legacy columns, and creates indexes on SQLite."""
    tables_count = 0
    for stmt in SQLITE_TABLE_DDL:
        await session.execute(text(stmt))
        tables_count += 1
    try:
        check = await session.execute(text("PRAGMA table_info(traffic_15m_aggregates)"))
        cols = [r[1] for r in check.fetchall()]
        if cols and "source_mode" not in cols:
            await session.execute(text("ALTER TABLE traffic_15m_aggregates ADD COLUMN source_mode TEXT NOT NULL DEFAULT 'REPLAY'"))
    except Exception:
        pass
    for tbl_name, col_match in (
        ("building_thermal_zones", "building_id"),
        ("solar_pv_arrays", "facility_id"),
        ("shm_telemetry", "structure_id"),
    ):
        try:
            tbl_info = await session.execute(text(f"PRAGMA table_info({tbl_name})"))
            tbl_cols = [r[1] for r in tbl_info.fetchall()]
            if tbl_cols and "study_area_id" not in tbl_cols:
                await session.execute(text(f"ALTER TABLE {tbl_name} ADD COLUMN study_area_id TEXT REFERENCES study_areas(id)"))
            if tbl_cols:
                await session.execute(
                    text(
                        f"UPDATE {tbl_name} SET study_area_id = COALESCE("
                        f"(SELECT study_area_id FROM building_zones bz WHERE bz.id = {tbl_name}.{col_match} LIMIT 1), "
                        f"CASE WHEN {tbl_name}.{col_match} LIKE '%:PUNE:%' "
                        f"THEN 'urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR' ELSE NULL END"
                        f") WHERE study_area_id IS NULL"
                    )
                )
        except Exception:
            pass
    for stmt in SQLITE_INDEX_DDL:
        await session.execute(text(stmt))
    await session.commit()
    return tables_count


async def _migrate_postgres(session: AsyncSession) -> int:
    """Executes PostgreSQL DDL script if running on PostgreSQL."""
    init_sql_path = BASE_DIR / "infrastructure" / "postgres" / "init.sql"
    if init_sql_path.exists():
        sql_content = init_sql_path.read_text(encoding="utf-8")
        # Execute line-by-line or section-by-section
        for stmt in sql_content.split(";"):
            cleaned = stmt.strip()
            if cleaned:
                try:
                    await session.execute(text(cleaned + ";"))
                    await session.commit()
                except Exception as ex:
                    await session.rollback()
                    logger.debug("PostgreSQL statement notice: %s", ex)
    for pg_stmt in (
        "ALTER TABLE building_thermal_zones ADD COLUMN IF NOT EXISTS study_area_id VARCHAR(128);",
        "ALTER TABLE solar_pv_arrays ADD COLUMN IF NOT EXISTS study_area_id VARCHAR(128);",
        "ALTER TABLE shm_telemetry ADD COLUMN IF NOT EXISTS study_area_id VARCHAR(128);",
        "UPDATE building_thermal_zones SET study_area_id = 'urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR' WHERE study_area_id IS NULL AND building_id LIKE '%:PUNE:%';",
        "UPDATE solar_pv_arrays SET study_area_id = 'urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR' WHERE study_area_id IS NULL AND facility_id LIKE '%:PUNE:%';",
        "UPDATE shm_telemetry SET study_area_id = 'urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR' WHERE study_area_id IS NULL AND structure_id LIKE '%:PUNE:%';",
        "CREATE INDEX IF NOT EXISTS idx_thermal_zones_study_area ON building_thermal_zones (study_area_id);",
        "CREATE INDEX IF NOT EXISTS idx_solar_arrays_study_area ON solar_pv_arrays (study_area_id);",
        "CREATE INDEX IF NOT EXISTS idx_scenario_kpis_run ON scenario_kpis (scenario_run_id, is_baseline);",
        "CREATE INDEX IF NOT EXISTS idx_ingestion_errors_time ON ingestion_errors (occurred_at DESC);",
        "CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events (emitted_at DESC, event_type);",
    ):
        try:
            await session.execute(text(pg_stmt))
            await session.commit()
        except Exception as ex:
            await session.rollback()
            logger.debug("PostgreSQL study_area_id migration notice: %s", ex)
    return 31


async def _seed_study_area(session: AsyncSession, is_pg: bool) -> bool:
    study_file = DATA_DIR / "study_area.geojson"
    if not study_file.exists():
        return False
    try:
        with open(study_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            feat = data["features"][0]
            props = feat["properties"]
            geom_str = json.dumps(feat["geometry"])

            if is_pg:
                stmt = text("""
                    INSERT INTO study_areas (
                        id, name, city, state, country, primary_highway,
                        corridor_length_km, boundary_version, crs, geom
                    ) VALUES (
                        :id, :name, :city, :state, :country, :primary_highway,
                        :corridor_length_km, :boundary_version, :crs,
                        ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)
                    ) ON CONFLICT (id) DO NOTHING;
                """)
            else:
                stmt = text("""
                    INSERT OR IGNORE INTO study_areas (
                        id, name, city, state, country, primary_highway,
                        corridor_length_km, boundary_version, crs, geom
                    ) VALUES (
                        :id, :name, :city, :state, :country, :primary_highway,
                        :corridor_length_km, :boundary_version, :crs, :geom
                    );
                """)
            await session.execute(stmt, {
                "id": props["id"],
                "name": props["name"],
                "city": props["city"],
                "state": props["state"],
                "country": props["country"],
                "primary_highway": props.get("primaryHighway", "Pune-Ahmednagar Road"),
                "corridor_length_km": props.get("corridorLengthKm", 1.8),
                "boundary_version": props.get("boundaryVersion", "1.0.0"),
                "crs": props.get("crs", "EPSG:4326"),
                "geom": geom_str
            })
            return True
    except Exception as e:
        logger.warning("Study area seeding notice: %s", e)
        return False


async def _seed_corridor_assets(session: AsyncSession, is_pg: bool) -> Dict[str, int]:
    counts = {"intersections": 0, "road_segments": 0}
    corridor_file = DATA_DIR / "samples" / "corridor_assets.json"
    if not corridor_file.exists():
        return counts

    try:
        with open(corridor_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            study_area_id = data.get("studyAreaId", "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR")

            # Intersections
            for item in data.get("intersections", []):
                point_geom = json.dumps({"type": "Point", "coordinates": item["coordinates"]})
                if is_pg:
                    stmt = text("""
                        INSERT INTO intersections (
                            id, study_area_id, name, control_type,
                            cycle_time_sec, phases_count, geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :control_type,
                            :cycle_time_sec, :phases_count,
                            ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326), :properties
                        ) ON CONFLICT (id) DO NOTHING;
                    """)
                else:
                    stmt = text("""
                        INSERT OR IGNORE INTO intersections (
                            id, study_area_id, name, control_type,
                            cycle_time_sec, phases_count, geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :control_type,
                            :cycle_time_sec, :phases_count, :geom, :properties
                        );
                    """)
                await session.execute(stmt, {
                    "id": item["id"],
                    "study_area_id": study_area_id,
                    "name": item["name"],
                    "control_type": item.get("controlType", "SIGNALIZED"),
                    "cycle_time_sec": item.get("cycleTimeSec", 120),
                    "phases_count": item.get("phases", 4),
                    "geom": point_geom,
                    "properties": json.dumps({"connectedSegments": item.get("connectedSegments", [])})
                })
                counts["intersections"] += 1

            # Road Segments
            for seg in data.get("roadSegments", []):
                line_geom = json.dumps({"type": "LineString", "coordinates": seg["coordinates"]})
                if is_pg:
                    stmt = text("""
                        INSERT INTO road_segments (
                            id, study_area_id, name, direction, from_intersection,
                            to_intersection, length_meters, lane_count, speed_limit_kmh,
                            free_flow_speed_kmh, capacity_veh_per_hour, osm_highway, geom
                        ) VALUES (
                            :id, :study_area_id, :name, :direction, :from_intersection,
                            :to_intersection, :length_meters, :lane_count, :speed_limit_kmh,
                            :free_flow_speed_kmh, :capacity_veh_per_hour, :osm_highway,
                            ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)
                        ) ON CONFLICT (id) DO NOTHING;
                    """)
                else:
                    stmt = text("""
                        INSERT OR IGNORE INTO road_segments (
                            id, study_area_id, name, direction, from_intersection,
                            to_intersection, length_meters, lane_count, speed_limit_kmh,
                            free_flow_speed_kmh, capacity_veh_per_hour, osm_highway, geom
                        ) VALUES (
                            :id, :study_area_id, :name, :direction, :from_intersection,
                            :to_intersection, :length_meters, :lane_count, :speed_limit_kmh,
                            :free_flow_speed_kmh, :capacity_veh_per_hour, :osm_highway, :geom
                        );
                    """)
                await session.execute(stmt, {
                    "id": seg["id"],
                    "study_area_id": study_area_id,
                    "name": seg["name"],
                    "direction": seg["direction"],
                    "from_intersection": seg.get("fromIntersection"),
                    "to_intersection": seg.get("toIntersection"),
                    "length_meters": seg["lengthMeters"],
                    "lane_count": seg.get("laneCount", 3),
                    "speed_limit_kmh": seg.get("speedLimitKmh", 50.0),
                    "free_flow_speed_kmh": seg.get("freeFlowSpeedKmh", 45.0),
                    "capacity_veh_per_hour": seg.get("capacityVehPerHour", 3600),
                    "osm_highway": seg.get("osmHighway", "primary"),
                    "geom": line_geom
                })
                counts["road_segments"] += 1
    except Exception as e:
        logger.warning("Corridor assets seeding notice: %s", e)

    return counts


async def _seed_sensors(session: AsyncSession, is_pg: bool) -> int:
    sensor_file = DATA_DIR / "samples" / "sensor_registry.json"
    if not sensor_file.exists():
        return 0

    count = 0
    try:
        with open(sensor_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            study_area_id = data.get("studyAreaId", "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR")
            for s in data.get("sensors", []):
                point_geom = json.dumps({"type": "Point", "coordinates": s["coordinates"]})
                if is_pg:
                    stmt = text("""
                        INSERT INTO sensors (
                            id, study_area_id, name, linked_segment_id, direction,
                            sensor_type, supported_source_modes, sampling_interval_sec,
                            freshness_threshold_sec, geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :linked_segment_id, :direction,
                            :sensor_type, :supported_source_modes, :sampling_interval_sec,
                            :freshness_threshold_sec,
                            ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326), :properties
                        ) ON CONFLICT (id) DO NOTHING;
                    """)
                else:
                    stmt = text("""
                        INSERT OR IGNORE INTO sensors (
                            id, study_area_id, name, linked_segment_id, direction,
                            sensor_type, supported_source_modes, sampling_interval_sec,
                            freshness_threshold_sec, geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :linked_segment_id, :direction,
                            :sensor_type, :supported_source_modes, :sampling_interval_sec,
                            :freshness_threshold_sec, :geom, :properties
                        );
                    """)
                await session.execute(stmt, {
                    "id": s["id"],
                    "study_area_id": study_area_id,
                    "name": s["name"],
                    "linked_segment_id": s["linkedSegmentId"],
                    "direction": s["direction"],
                    "sensor_type": s["sensorType"],
                    "supported_source_modes": json.dumps(s.get("supportedSourceModes", ["REPLAY", "SIMULATION", "LIVE"])) if not is_pg else s.get("supportedSourceModes", ["REPLAY", "SIMULATION", "LIVE"]),
                    "sampling_interval_sec": s["samplingIntervalSec"],
                    "freshness_threshold_sec": s["freshnessThresholdSec"],
                    "geom": point_geom,
                    "properties": json.dumps({"metrics": s.get("metrics", [])})
                })
                count += 1
    except Exception as e:
        logger.warning("Sensor registry seeding notice: %s", e)
    return count


async def _seed_energy_assets(session: AsyncSession, is_pg: bool) -> int:
    energy_file = DATA_DIR / "samples" / "energy_assets.json"
    if not energy_file.exists():
        return 0

    count = 0
    try:
        with open(energy_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            study_area_id = data.get("studyAreaId", "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR")
            for b in data.get("entities", []):
                point_geom = json.dumps(b["location"])
                if is_pg:
                    stmt = text("""
                        INSERT INTO building_zones (
                            id, study_area_id, name, category, gross_floor_area_sqm,
                            occupancy_type, sanctioned_load_kva, contract_demand_kw,
                            geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :category, :gross_floor_area_sqm,
                            :occupancy_type, :sanctioned_load_kva, :contract_demand_kw,
                            ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326), :properties
                        ) ON CONFLICT (id) DO NOTHING;
                    """)
                else:
                    stmt = text("""
                        INSERT OR IGNORE INTO building_zones (
                            id, study_area_id, name, category, gross_floor_area_sqm,
                            occupancy_type, sanctioned_load_kva, contract_demand_kw,
                            geom, properties
                        ) VALUES (
                            :id, :study_area_id, :name, :category, :gross_floor_area_sqm,
                            :occupancy_type, :sanctioned_load_kva, :contract_demand_kw,
                            :geom, :properties
                        );
                    """)
                await session.execute(stmt, {
                    "id": b["id"],
                    "study_area_id": study_area_id,
                    "name": b["name"],
                    "category": b.get("category", "COMMERCIAL_RETAIL"),
                    "gross_floor_area_sqm": b["grossFloorAreaSqMeters"],
                    "occupancy_type": b.get("occupancyType", "RETAIL_ENTERTAINMENT"),
                    "sanctioned_load_kva": b.get("electricalConnection", {}).get("sanctionedLoadKVA"),
                    "contract_demand_kw": b.get("electricalConnection", {}).get("contractDemandKW"),
                    "geom": point_geom,
                    "properties": json.dumps(b.get("baselineMetrics", {}))
                })
                count += 1
    except Exception as e:
        logger.warning("Energy asset seeding notice: %s", e)
    return count


async def _seed_scenario_templates(session: AsyncSession) -> int:
    templates = [
        {
            "id": "SCEN-BASE-01",
            "name": "Evening Peak Fixed-Time Baseline (Viman Nagar Chowk)",
            "description": "Standard historical evening peak cycle timing with 120-second fixed progression.",
            "category": "MOBILITY_SIGNAL",
            "parameters_schema": json.dumps({"type": "object", "properties": {"cycle_time_sec": {"type": "integer", "default": 120}}}),
            "default_parameters": json.dumps({"cycle_time_sec": 120, "split_ratio_eb": 0.45})
        },
        {
            "id": "SCEN-INT-01",
            "name": "Adaptive Green Extension (Eastbound Nagar Road)",
            "description": "Dynamically extends EB green phase by 15s during detected high-queue conditions.",
            "category": "MOBILITY_SIGNAL",
            "parameters_schema": json.dumps({"type": "object", "properties": {"green_extension_sec": {"type": "integer", "default": 15}}}),
            "default_parameters": json.dumps({"green_extension_sec": 15, "priority_corridor": "EASTBOUND"})
        },
        {
            "id": "SCEN-INT-02",
            "name": "Corridor Platoon Coordination (VN Chowk to Somnath Nagar)",
            "description": "Synchronizes signal offsets to establish a continuous green wave across adjacent junctions.",
            "category": "MOBILITY_PROGRESSION",
            "parameters_schema": json.dumps({"type": "object", "properties": {"offset_sec": {"type": "integer", "default": 24}}}),
            "default_parameters": json.dumps({"offset_sec": 24, "target_speed_kmh": 45.0})
        },
        {
            "id": "SCEN-TSP-01",
            "name": "Multimodal Transit Signal Priority (PMPML)",
            "description": "TraCI Transit Signal Priority (max +15s green extension, 150m upstream detection, 15s min green guard).",
            "category": "MOBILITY_TRANSIT",
            "parameters_schema": json.dumps({"type": "object", "properties": {"green_extension_sec": {"type": "number", "default": 15.0}}}),
            "default_parameters": json.dumps({"green_extension_sec": 15.0, "detector_distance_m": 150.0})
        }
    ]
    count = 0
    for t in templates:
        stmt = text("""
            INSERT OR IGNORE INTO scenario_templates (
                id, name, description, category, parameters_schema, default_parameters
            ) VALUES (
                :id, :name, :description, :category, :parameters_schema, :default_parameters
            );
        """)
        try:
            await session.execute(stmt, t)
            count += 1
        except Exception:
            pass
    return count


async def _seed_initial_current_state(session: AsyncSession) -> int:
    """
    Seeds initial authoritative corridor state in entity_current_state so that
    GET /api/v1/state/current returns instant operational metrics.
    All seeded states are strictly marked REPLAY with quality VALID per AGENTS.md §7.1.
    """
    now_utc = datetime.now(timezone.utc).isoformat()
    segments = [
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01", "RoadSegment", 42.5, 1820.0, 32.0, 15.0, 0.35),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-02", "RoadSegment", 38.0, 2100.0, 48.0, 45.0, 0.52),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-03", "RoadSegment", 44.0, 1650.0, 28.0, 10.0, 0.28),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-01", "RoadSegment", 41.0, 1750.0, 35.0, 20.0, 0.39),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02", "RoadSegment", 36.5, 2250.0, 52.0, 60.0, 0.58),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-03", "RoadSegment", 43.5, 1700.0, 30.0, 12.0, 0.31),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-NB-01", "RoadSegment", 28.0, 950.0, 55.0, 40.0, 0.62),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-VN-SB-01", "RoadSegment", 32.0, 880.0, 42.0, 25.0, 0.48),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-SN-NB-01", "RoadSegment", 30.5, 780.0, 38.0, 18.0, 0.44),
        ("urn:ngsi-ld:RoadSegment:PUNE:SEG-SN-SB-01", "RoadSegment", 34.0, 720.0, 32.0, 12.0, 0.36),
    ]

    count = 0
    for seg_id, entity_type, speed, flow, occ, queue, cong in segments:
        metrics = {
            "averageSpeedKmh": speed,
            "vehicleFlowPerHour": flow,
            "occupancyPercent": occ,
            "queueLengthMeters": queue,
            "congestionIndex": cong
        }
        stmt = text("""
            INSERT OR IGNORE INTO entity_current_state (
                entity_id, entity_type, source_mode, observed_at, updated_at,
                metrics, quality_status, freshness_seconds
            ) VALUES (
                :entity_id, :entity_type, :source_mode, :observed_at, :updated_at,
                :metrics, :quality_status, :freshness_seconds
            );
        """)
        await session.execute(stmt, {
            "entity_id": seg_id,
            "entity_type": entity_type,
            "source_mode": "REPLAY",
            "observed_at": now_utc,
            "updated_at": now_utc,
            "metrics": json.dumps(metrics),
            "quality_status": "VALID",
            "freshness_seconds": 12.0
        })
        count += 1

    # Energy entity
    energy_metrics = {
        "activePowerKw": 3450.0,
        "reactivePowerKvar": 1120.0,
        "powerFactor": 0.95,
        "energyConsumptionKwh": 82800.0
    }
    stmt = text("""
        INSERT OR IGNORE INTO entity_current_state (
            entity_id, entity_type, source_mode, observed_at, updated_at,
            metrics, quality_status, freshness_seconds
        ) VALUES (
            :entity_id, :entity_type, :source_mode, :observed_at, :updated_at,
            :metrics, :quality_status, :freshness_seconds
        );
    """)
    # Seed Phoenix Marketcity current energy state (Canonical URN + Spatial/Legacy Aliases)
    bld_urns = [
        ("urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01", "Building"),
        ("urn:ngsi-ld:BuildingZone:PUNE:BLD-PHOENIX-01", "BuildingZone"),
        ("urn:ngsi-ld:BuildingZone:PUNE:PHOENIX-01", "BuildingZone"),
    ]
    for bld_id, bld_type in bld_urns:
        await session.execute(stmt, {
            "entity_id": bld_id,
            "entity_type": bld_type,
            "source_mode": "REPLAY",
            "observed_at": now_utc,
            "updated_at": now_utc,
            "metrics": json.dumps(energy_metrics),
            "quality_status": "VALID",
            "freshness_seconds": 15.0
        })
        count += 1

    return count


async def _seed_spatial_registry(session: AsyncSession, is_pg: bool) -> Dict[str, int]:
    """
    Seeds the spatial mapping tables (Phase 8A) from corridor_spatial_registry.json.
    Establishes versioned PostGIS <-> SUMO mappings for segments, junctions, signals, and buildings.
    """
    counts = {"segments": 0, "intersections": 0, "signals": 0, "buildings": 0, "sensors": 0}
    registry_file = DATA_DIR / "spatial" / "corridor_spatial_registry.json"
    if not registry_file.exists():
        return counts

    try:
        with open(registry_file, "r", encoding="utf-8") as f:
            data = json.load(f)

        # 1. Road Segments
        for seg in data.get("roadSegmentMappings", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_road_segment_map (
                    segment_id, sumo_edge_id, name, direction, from_junction,
                    to_junction, length_meters, lane_count, speed_limit_kmh,
                    osm_highway, coordinates, lanes_json
                ) VALUES (
                    :segment_id, :sumo_edge_id, :name, :direction, :from_junction,
                    :to_junction, :length_meters, :lane_count, :speed_limit_kmh,
                    :osm_highway, :coordinates, :lanes_json
                );
            """)
            await session.execute(stmt, {
                "segment_id": seg["segmentId"],
                "sumo_edge_id": seg["sumoEdgeId"],
                "name": seg["name"],
                "direction": seg["direction"],
                "from_junction": seg.get("fromJunction"),
                "to_junction": seg.get("toJunction"),
                "length_meters": seg["lengthMeters"],
                "lane_count": seg["laneCount"],
                "speed_limit_kmh": seg["speedLimitKmh"],
                "osm_highway": seg.get("osmHighway", "primary"),
                "coordinates": json.dumps(seg.get("coordinates", [])),
                "lanes_json": json.dumps(seg.get("lanes", []))
            })
            counts["segments"] += 1

        # 2. Intersections
        for inter in data.get("intersectionMappings", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_intersection_map (
                    intersection_id, sumo_junction_id, name, control_type,
                    coordinates, cycle_time_sec, phases_count, approach_edges,
                    departure_edges, tls_program_id
                ) VALUES (
                    :intersection_id, :sumo_junction_id, :name, :control_type,
                    :coordinates, :cycle_time_sec, :phases_count, :approach_edges,
                    :departure_edges, :tls_program_id
                );
            """)
            await session.execute(stmt, {
                "intersection_id": inter["intersectionId"],
                "sumo_junction_id": inter["sumoJunctionId"],
                "name": inter["name"],
                "control_type": inter["controlType"],
                "coordinates": json.dumps(inter.get("coordinates", [])),
                "cycle_time_sec": inter.get("cycleTimeSec", 120),
                "phases_count": inter.get("phasesCount", 4),
                "approach_edges": json.dumps(inter.get("approachEdges", [])),
                "departure_edges": json.dumps(inter.get("departureEdges", [])),
                "tls_program_id": inter.get("tlsProgramId")
            })
            counts["intersections"] += 1

        # 3. Signal Controllers
        for tsc in data.get("signalControllers", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_signal_controller_map (
                    controller_id, intersection_id, sumo_tls_id, cycle_time_sec, signal_groups_json
                ) VALUES (
                    :controller_id, :intersection_id, :sumo_tls_id, :cycle_time_sec, :signal_groups_json
                );
            """)
            await session.execute(stmt, {
                "controller_id": tsc["controllerId"],
                "intersection_id": tsc["intersectionId"],
                "sumo_tls_id": tsc["sumoTlsId"],
                "cycle_time_sec": tsc.get("cycleTimeSec", 120),
                "signal_groups_json": json.dumps(tsc.get("signalGroups", []))
            })
            counts["signals"] += 1

        # 4. Building Zones
        for bld in data.get("buildingZoneMappings", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_building_zone_map (
                    building_id, name, category, gross_floor_area_sqm,
                    contract_demand_kw, height_meters, building_levels,
                    model_fidelity_level, roof_type, color_tint,
                    centroid, footprint_polygon
                ) VALUES (
                    :building_id, :name, :category, :gross_floor_area_sqm,
                    :contract_demand_kw, :height_meters, :building_levels,
                    :model_fidelity_level, :roof_type, :color_tint,
                    :centroid, :footprint_polygon
                );
            """)
            await session.execute(stmt, {
                "building_id": bld["buildingId"],
                "name": bld["name"],
                "category": bld.get("category", "COMMERCIAL_RETAIL"),
                "gross_floor_area_sqm": bld["grossFloorAreaSqm"],
                "contract_demand_kw": bld["contractDemandKw"],
                "height_meters": bld.get("heightMeters", 28.0),
                "building_levels": bld.get("buildingLevels", 6),
                "model_fidelity_level": bld.get("modelFidelityLevel", "B2"),
                "roof_type": bld.get("roofType", "FLAT_COMMERCIAL"),
                "color_tint": bld.get("colorTint", "#2A4B54"),
                "centroid": json.dumps(bld.get("centroid", [])),
                "footprint_polygon": json.dumps(bld.get("footprintPolygon", []))
            })
            counts["buildings"] += 1

        # 5. Sensors
        for sns in data.get("sensorMappings", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_sensor_map (
                    sensor_id, name, segment_id, sumo_edge_id, direction,
                    coordinates, elevation_meters, sensor_type, sampling_interval_sec
                ) VALUES (
                    :sensor_id, :name, :segment_id, :sumo_edge_id, :direction,
                    :coordinates, :elevation_meters, :sensor_type, :sampling_interval_sec
                );
            """)
            await session.execute(stmt, {
                "sensor_id": sns["sensorId"],
                "name": sns["name"],
                "segment_id": sns.get("segmentId"),
                "sumo_edge_id": sns.get("sumoEdgeId"),
                "direction": sns.get("direction", "EASTBOUND"),
                "coordinates": json.dumps(sns.get("coordinates", [])),
                "elevation_meters": sns.get("elevationMeters", 1.5),
                "sensor_type": sns.get("sensorType", "INDUCTIVE_LOOP_EMULATION"),
                "sampling_interval_sec": sns.get("samplingIntervalSec", 60)
            })
            counts["sensors"] += 1

        # 6. Scenario Geometry
        for sc in data.get("scenarioGeometryMappings", []):
            stmt = text("""
                INSERT OR IGNORE INTO spatial_scenario_geometry_map (
                    scenario_template_id, name, corridor_edge_ids, junction_ids
                ) VALUES (
                    :scenario_template_id, :name, :corridor_edge_ids, :junction_ids
                );
            """)
            await session.execute(stmt, {
                "scenario_template_id": sc["scenarioTemplateId"],
                "name": sc["name"],
                "corridor_edge_ids": json.dumps(sc.get("corridorEdgeIds", [])),
                "junction_ids": json.dumps(sc.get("junctionIds", []))
            })

    except Exception as e:
        logger.warning("Spatial registry seeding notice: %s", e)

    return counts


CANONICAL_ENERGY_NETWORK_NODES = [
    {
        "node_id": "SUB-NR-22KV",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Nagar Road 22kV Primary Substation",
        "node_type": "SUBSTATION",
        "parent_node_id": None,
        "nominal_voltage_kv": 22.0,
        "rated_capacity_kva": 15000.0,
        "rated_current_amps": 393.65,
        "phase_count": 3,
        "coordinates": [73.9150, 18.5580],
        "properties": {
            "utilityProvider": "MSEDCL",
            "transformerConfiguration": "Delta-Wye Grounded",
            "coolingType": "ONAN/ONAF",
            "feederCount": 3
        }
    },
    {
        "node_id": "FDR-NR-RETAIL-11KV",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Feeder A: Retail & Commercial Distribution Feeder",
        "node_type": "FEEDER",
        "parent_node_id": "SUB-NR-22KV",
        "nominal_voltage_kv": 11.0,
        "rated_capacity_kva": 5000.0,
        "rated_current_amps": 262.43,
        "phase_count": 3,
        "coordinates": [73.9165, 18.5590],
        "properties": {
            "cableType": "3C x 300 sq.mm XLPE Aluminum Underground",
            "feederLengthKm": 1.45,
            "automationStatus": "SCADA_MONITORED"
        }
    },
    {
        "node_id": "FDR-NR-ENTERPRISE-11KV",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Feeder B: IT Park & Enterprise Distribution Feeder",
        "node_type": "FEEDER",
        "parent_node_id": "SUB-NR-22KV",
        "nominal_voltage_kv": 11.0,
        "rated_capacity_kva": 5000.0,
        "rated_current_amps": 262.43,
        "phase_count": 3,
        "coordinates": [73.9210, 18.5615],
        "properties": {
            "cableType": "3C x 300 sq.mm XLPE Aluminum Underground",
            "feederLengthKm": 1.80,
            "automationStatus": "SCADA_MONITORED"
        }
    },
    {
        "node_id": "FDR-NR-HOSPITALITY-11KV",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Feeder C: Hospitality & Corridor Mobility Feeder",
        "node_type": "FEEDER",
        "parent_node_id": "SUB-NR-22KV",
        "nominal_voltage_kv": 11.0,
        "rated_capacity_kva": 5000.0,
        "rated_current_amps": 262.43,
        "phase_count": 3,
        "coordinates": [73.9260, 18.5640],
        "properties": {
            "cableType": "3C x 300 sq.mm XLPE Aluminum Underground",
            "feederLengthKm": 1.60,
            "automationStatus": "SCADA_MONITORED"
        }
    },
    {
        "node_id": "AST-PV-PHOENIX-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Rooftop Solar PV Array 1 (1.2 MWp)",
        "node_type": "SOLAR_PV",
        "parent_node_id": "FDR-NR-RETAIL-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 1200.0,
        "rated_current_amps": 1669.45,
        "phase_count": 3,
        "coordinates": [73.9172, 18.5595],
        "properties": {
            "peakCapacityKWp": 1200.0,
            "inverterTechnology": "Multi-MPPT Smart Inverter (IEEE 1547)",
            "panelTiltDegrees": 18.5,
            "orientation": "SOUTH_FACING",
            "efficiencyPct": 21.4
        }
    },
    {
        "node_id": "AST-BLD-PHOENIX-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Commercial Retail Zone Load (Phoenix)",
        "node_type": "BUILDING_LOAD",
        "parent_node_id": "FDR-NR-RETAIL-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 3000.0,
        "rated_current_amps": 4173.63,
        "phase_count": 3,
        "coordinates": [73.9168, 18.5592],
        "properties": {
            "buildingEntityId": "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            "category": "COMMERCIAL_RETAIL",
            "contractDemandKW": 2500.0,
            "complexContractDemandKW": 6800.0,
            "capacityScope": "FEEDER_TAP_SUBMETER",
            "powerFactorTarget": 0.98
        }
    },
    {
        "node_id": "AST-BESS-SOLITAIRE-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Substation Support BESS 2 MWh / 1 MW",
        "node_type": "BESS",
        "parent_node_id": "FDR-NR-ENTERPRISE-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 1250.0,
        "rated_current_amps": 1739.01,
        "phase_count": 3,
        "coordinates": [73.9215, 18.5620],
        "properties": {
            "usableCapacityKWh": 2000.0,
            "ratedPowerKW": 1000.0,
            "batteryChemistry": "Lithium Iron Phosphate (LFP)",
            "roundTripEfficiencyPct": 88.5,
            "cRate": 0.5
        }
    },
    {
        "node_id": "AST-BLD-SOLITAIRE-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Commercial Enterprise Zone Load (Solitaire Business Hub)",
        "node_type": "BUILDING_LOAD",
        "parent_node_id": "FDR-NR-ENTERPRISE-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 3500.0,
        "rated_current_amps": 4869.24,
        "phase_count": 3,
        "coordinates": [73.9205, 18.5612],
        "properties": {
            "buildingEntityId": "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01",
            "category": "COMMERCIAL_OFFICE",
            "contractDemandKW": 3000.0,
            "complexContractDemandKW": 6010.0,
            "capacityScope": "FEEDER_TAP_SUBMETER",
            "powerFactorTarget": 0.99
        }
    },
    {
        "node_id": "AST-EV-HUB-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Corridor DC Fast-Charging Plaza (12 Plugs)",
        "node_type": "EV_HUB",
        "parent_node_id": "FDR-NR-HOSPITALITY-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 720.0,
        "rated_current_amps": 1001.67,
        "phase_count": 3,
        "coordinates": [73.9255, 18.5638],
        "properties": {
            "chargerCount": 12,
            "maxPlugPowerKW": 60.0,
            "protocol": "OCPP 2.0.1",
            "smartChargingSupported": True
        }
    },
    {
        "node_id": "AST-BLD-HYATT-01",
        "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
        "name": "Commercial Hospitality Zone Load (Hyatt Regency)",
        "node_type": "BUILDING_LOAD",
        "parent_node_id": "FDR-NR-HOSPITALITY-11KV",
        "nominal_voltage_kv": 0.415,
        "rated_capacity_kva": 2000.0,
        "rated_current_amps": 2782.42,
        "phase_count": 3,
        "coordinates": [73.9265, 18.5645],
        "properties": {
            "buildingEntityId": "urn:ngsi-ld:Building:PUNE:BLD-HYATT-01",
            "category": "COMMERCIAL_HOSPITALITY",
            "contractDemandKW": 1600.0,
            "complexContractDemandKW": 4990.0,
            "capacityScope": "FEEDER_TAP_SUBMETER",
            "powerFactorTarget": 0.97
        }
    }
]


async def _seed_energy_network_nodes(session: AsyncSession, is_pg: bool) -> int:
    count = 0
    for node in CANONICAL_ENERGY_NETWORK_NODES:
        coords = json.dumps(node["coordinates"]) if node.get("coordinates") else None
        props = json.dumps(node.get("properties", {}))
        if is_pg:
            stmt = text("""
                INSERT INTO energy_network_nodes (
                    node_id, study_area_id, name, node_type, parent_node_id,
                    nominal_voltage_kv, rated_capacity_kva, rated_current_amps,
                    phase_count, coordinates, properties
                ) VALUES (
                    :node_id, :study_area_id, :name, :node_type, :parent_node_id,
                    :nominal_voltage_kv, :rated_capacity_kva, :rated_current_amps,
                    :phase_count, :coordinates, :properties
                ) ON CONFLICT (node_id) DO NOTHING;
            """)
        else:
            stmt = text("""
                INSERT OR IGNORE INTO energy_network_nodes (
                    node_id, study_area_id, name, node_type, parent_node_id,
                    nominal_voltage_kv, rated_capacity_kva, rated_current_amps,
                    phase_count, coordinates, properties
                ) VALUES (
                    :node_id, :study_area_id, :name, :node_type, :parent_node_id,
                    :nominal_voltage_kv, :rated_capacity_kva, :rated_current_amps,
                    :phase_count, :coordinates, :properties
                );
            """)
        await session.execute(stmt, {
            "node_id": node["node_id"],
            "study_area_id": node["study_area_id"],
            "name": node["name"],
            "node_type": node["node_type"],
            "parent_node_id": node["parent_node_id"],
            "nominal_voltage_kv": node["nominal_voltage_kv"],
            "rated_capacity_kva": node["rated_capacity_kva"],
            "rated_current_amps": node["rated_current_amps"],
            "phase_count": node["phase_count"],
            "coordinates": coords,
            "properties": props
        })
        count += 1
    return count


async def _seed_initial_energy_telemetry(session: AsyncSession, is_pg: bool) -> int:
    import math
    now_utc = datetime.now(timezone.utc)
    sample_records: List[Dict[str, Any]] = [
        {"asset_id": "SUB-NR-22KV", "p": 6250.0, "q": 1950.0, "v": 22000.0, "metrics": {"powerDirection": "IMPORT", "feederLoadingAvgPct": 56.4}},
        {"asset_id": "FDR-NR-RETAIL-11KV", "p": 2180.0, "q": 680.0, "v": 11000.0, "metrics": {"feederLoadingPct": 45.6}},
        {"asset_id": "FDR-NR-ENTERPRISE-11KV", "p": 2450.0, "q": 720.0, "v": 11000.0, "metrics": {"feederLoadingPct": 51.1}},
        {"asset_id": "FDR-NR-HOSPITALITY-11KV", "p": 1620.0, "q": 550.0, "v": 11000.0, "metrics": {"feederLoadingPct": 34.2}},
        {"asset_id": "AST-PV-PHOENIX-01", "p": 780.0, "q": 40.0, "v": 415.0, "metrics": {"irradianceWm2": 720.0, "inverterEfficiencyPct": 98.2}},
        {"asset_id": "AST-BLD-PHOENIX-01", "p": 1400.0, "q": 450.0, "v": 415.0, "metrics": {"hvacLoadKW": 720.0, "lightingLoadKW": 280.0}},
        {"asset_id": "AST-BESS-SOLITAIRE-01", "p": -250.0, "q": 10.0, "v": 415.0, "metrics": {"stateOfChargePct": 78.5, "operatingMode": "SOLAR_ABSORPTION"}},
        {"asset_id": "AST-BLD-SOLITAIRE-01", "p": 2200.0, "q": 710.0, "v": 415.0, "metrics": {"dataCenterLoadKW": 850.0, "tenantLoadKW": 1350.0}},
        {"asset_id": "AST-EV-HUB-01", "p": 360.0, "q": 85.0, "v": 415.0, "metrics": {"activePlugs": 6, "totalPlugs": 12, "avgSessionKW": 60.0}},
        {"asset_id": "AST-BLD-HYATT-01", "p": 1260.0, "q": 465.0, "v": 415.0, "metrics": {"guestRoomsLoadKW": 520.0, "banquetKitchenKW": 740.0}},
    ]
    count = 0
    for r in sample_records:
        p = r["p"]
        q = r["q"]
        v = r["v"]
        s = math.sqrt(p * p + q * q)
        pf = abs(p / s) if s > 0 else 1.0
        i = (s * 1000.0) / (math.sqrt(3.0) * v) if v > 0 else 0.0
        obs_time = now_utc if is_pg else now_utc.isoformat()
        metrics_json = json.dumps(r.get("metrics", {}))
        stmt = text("""
            INSERT INTO energy_asset_telemetry (
                asset_id, observed_at, source_mode, active_power_kw,
                reactive_power_kvar, apparent_power_kva, power_factor,
                voltage_v, current_a, frequency_hz, voltage_unbalance_pct,
                current_unbalance_pct, device_metrics_json, quality_status
            ) VALUES (
                :asset_id, :observed_at, 'SIMULATION', :p, :q, :s, :pf,
                :v, :i, 50.02, 0.45, 1.15, :metrics_json, 'VALID'
            );
        """)
        await session.execute(stmt, {
            "asset_id": r["asset_id"],
            "observed_at": obs_time,
            "p": round(p, 2),
            "q": round(q, 2),
            "s": round(s, 2),
            "pf": round(pf, 3),
            "v": round(v, 2),
            "i": round(i, 2),
            "metrics_json": metrics_json
        })
        count += 1
    return count


async def _seed_building_thermal_zones(session: AsyncSession, is_pg: bool) -> int:
    """
    Seeds canonical reference building thermal zones and initial occupancy telemetry.
    Adheres strictly to zero emojis and zero em dashes.
    """
    now_utc = datetime.now(timezone.utc)
    obs_time = now_utc if is_pg else now_utc.isoformat()

    zones: List[Dict[str, Any]] = [
        {
            "id": "ZONE-PHOENIX-RETAIL-01",
            "building_id": "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            "zone_name": "Phoenix Retail Concourse",
            "floor_number": 1,
            "floor_area_sqm": 12500.0,
            "thermal_capacitance_cin": 150000.0,
            "thermal_capacitance_cenv": 850000.0,
            "thermal_resistance_r1": 0.008,
            "thermal_resistance_r2": 0.003,
            "chiller_cooling_cop": 4.2,
            "nominal_setpoint_c": 24.0,
            "telemetry": {
                "occupant_count": 650,
                "co2_ppm": 680.0,
                "occupancy_density_pax_sqm": 0.052,
                "hvac_mode": "DYNAMIC_SETBACK",
                "current_temp_c": 24.8,
                "envelope_temp_c": 25.2,
                "cooling_kw_th": 260.0,
                "chiller_electrical_kw": 61.90,
                "ashrae55_compliant": True,
            }
        },
        {
            "id": "ZONE-SOLITAIRE-OFFICE-01",
            "building_id": "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01",
            "zone_name": "Solitaire Corporate Office Floor",
            "floor_number": 4,
            "floor_area_sqm": 4500.0,
            "thermal_capacitance_cin": 60000.0,
            "thermal_capacitance_cenv": 350000.0,
            "thermal_resistance_r1": 0.015,
            "thermal_resistance_r2": 0.006,
            "chiller_cooling_cop": 4.2,
            "nominal_setpoint_c": 24.0,
            "telemetry": {
                "occupant_count": 540,
                "co2_ppm": 820.0,
                "occupancy_density_pax_sqm": 0.120,
                "hvac_mode": "COMFORT",
                "current_temp_c": 23.9,
                "envelope_temp_c": 24.1,
                "cooling_kw_th": 310.0,
                "chiller_electrical_kw": 73.81,
                "ashrae55_compliant": True,
            }
        },
        {
            "id": "ZONE-HYATT-BALLROOM-01",
            "building_id": "urn:ngsi-ld:Building:PUNE:BLD-HYATT-01",
            "zone_name": "Hyatt Regency Grand Ballroom",
            "floor_number": 2,
            "floor_area_sqm": 2800.0,
            "thermal_capacitance_cin": 40000.0,
            "thermal_capacitance_cenv": 220000.0,
            "thermal_resistance_r1": 0.020,
            "thermal_resistance_r2": 0.008,
            "chiller_cooling_cop": 4.2,
            "nominal_setpoint_c": 24.0,
            "telemetry": {
                "occupant_count": 120,
                "co2_ppm": 540.0,
                "occupancy_density_pax_sqm": 0.0429,
                "hvac_mode": "DYNAMIC_SETBACK",
                "current_temp_c": 25.4,
                "envelope_temp_c": 25.8,
                "cooling_kw_th": 95.0,
                "chiller_electrical_kw": 22.62,
                "ashrae55_compliant": True,
            }
        }
    ]

    count = 0
    for z in zones:
        if is_pg:
            stmt_zone = text("""
                INSERT INTO building_thermal_zones (
                    id, study_area_id, building_id, zone_name, floor_number, floor_area_sqm,
                    thermal_capacitance_cin, thermal_capacitance_cenv,
                    thermal_resistance_r1, thermal_resistance_r2,
                    chiller_cooling_cop, nominal_setpoint_c
                ) VALUES (
                    :id, :study_area_id, :building_id, :zone_name, :floor_number, :floor_area_sqm,
                    :cin, :cenv, :r1, :r2, :cop, :setpoint
                ) ON CONFLICT (id) DO NOTHING;
            """)
        else:
            stmt_zone = text("""
                INSERT OR IGNORE INTO building_thermal_zones (
                    id, study_area_id, building_id, zone_name, floor_number, floor_area_sqm,
                    thermal_capacitance_cin, thermal_capacitance_cenv,
                    thermal_resistance_r1, thermal_resistance_r2,
                    chiller_cooling_cop, nominal_setpoint_c
                ) VALUES (
                    :id, :study_area_id, :building_id, :zone_name, :floor_number, :floor_area_sqm,
                    :cin, :cenv, :r1, :r2, :cop, :setpoint
                );
            """)

        await session.execute(stmt_zone, {
            "id": z["id"],
            "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
            "building_id": z["building_id"],
            "zone_name": z["zone_name"],
            "floor_number": z["floor_number"],
            "floor_area_sqm": z["floor_area_sqm"],
            "cin": z["thermal_capacitance_cin"],
            "cenv": z["thermal_capacitance_cenv"],
            "r1": z["thermal_resistance_r1"],
            "r2": z["thermal_resistance_r2"],
            "cop": z["chiller_cooling_cop"],
            "setpoint": z["nominal_setpoint_c"],
        })

        t = z["telemetry"]
        stmt_tel = text("""
            INSERT INTO zone_occupancy_telemetry (
                zone_id, observed_at, occupant_count, co2_ppm,
                occupancy_density_pax_sqm, hvac_mode, current_temp_c,
                envelope_temp_c, cooling_kw_th, chiller_electrical_kw,
                ashrae55_compliant, source_mode
            ) VALUES (
                :zone_id, :observed_at, :occupant_count, :co2_ppm,
                :occupancy_density_pax_sqm, :hvac_mode, :current_temp_c,
                :envelope_temp_c, :cooling_kw_th, :chiller_electrical_kw,
                :ashrae55_compliant, 'SIMULATION'
            );
        """)
        await session.execute(stmt_tel, {
            "zone_id": z["id"],
            "observed_at": obs_time,
            "occupant_count": t["occupant_count"],
            "co2_ppm": t["co2_ppm"],
            "occupancy_density_pax_sqm": t["occupancy_density_pax_sqm"],
            "hvac_mode": t["hvac_mode"],
            "current_temp_c": t["current_temp_c"],
            "envelope_temp_c": t["envelope_temp_c"],
            "cooling_kw_th": t["cooling_kw_th"],
            "chiller_electrical_kw": t["chiller_electrical_kw"],
            "ashrae55_compliant": 1 if t["ashrae55_compliant"] else 0,
        })
        count += 1
    return count


async def _seed_model_versions(session: AsyncSession, is_pg: bool) -> int:
    """
    Idempotently seeds ML model registry records in model_versions so foreign keys
    in forecasts(model_version_id) remain satisfied across clean checkouts and existing DBs.
    """
    models: List[Dict[str, Any]] = [
        {
            "id": "energy-quantile-xgb-v2",
            "domain": "ENERGY",
            "algorithm": "XGBoost Multi-Horizon Quantile Regressor (p10/p50/p90)",
            "horizon_minutes": 1440,
            "training_data_version": "multi-facility-normalized-v2",
            "metrics": json.dumps({
                "horizonsMinutes": [15, 60, 240, 1440],
                "quantiles": [0.10, 0.50, 0.90],
            }),
            "is_active": True if is_pg else 1,
            "approved_for_demo": True if is_pg else 1,
            "model_card_path": "docs/tasks/energy-microgrid/TASK-04-quantile-load-forecasting.md",
        },
        {
            "id": "transit-dwell-xgb-v1",
            "domain": "TRAFFIC",
            "algorithm": "XGBoost + Conformal Transit Stop Dwell Forecaster",
            "horizon_minutes": 15,
            "training_data_version": "corridor-transit-dwell-v1",
            "metrics": json.dumps({
                "tDoorSec": 3.5,
                "boardingRateSecPerPax": 1.8,
                "alightingRateSecPerPax": 1.2,
                "surgeDensityThresholdPaxM2": 2.5,
            }),
            "is_active": True if is_pg else 1,
            "approved_for_demo": True if is_pg else 1,
            "model_card_path": "docs/tasks/traffic-mobility/TASK-06-multimodal-transit-crowd-forecaster.md",
        },
    ]
    count = 0
    for model_entry in models:
        if is_pg:
            stmt = text("""
                INSERT INTO model_versions (
                    id, domain, algorithm, horizon_minutes, training_data_version,
                    metrics, is_active, approved_for_demo, model_card_path
                ) VALUES (
                    :id, :domain, :algorithm, :horizon_minutes, :training_data_version,
                    CAST(:metrics AS jsonb), :is_active, :approved_for_demo, :model_card_path
                ) ON CONFLICT (id) DO NOTHING;
            """)
        else:
            stmt = text("""
                INSERT OR IGNORE INTO model_versions (
                    id, domain, algorithm, horizon_minutes, training_data_version,
                    metrics, is_active, approved_for_demo, model_card_path
                ) VALUES (
                    :id, :domain, :algorithm, :horizon_minutes, :training_data_version,
                    :metrics, :is_active, :approved_for_demo, :model_card_path
                );
            """)
        await session.execute(stmt, model_entry)
        count += 1
    return count


async def _seed_solar_pv_arrays(session: AsyncSession, is_pg: bool) -> int:
    """
    Idempotently seeds rooftop solar PV arrays with collector geometry, efficiency,
    and Sandia thermal derating coefficients (TASK-05 / ENERGY-05).
    Rated peak power satisfies P_rated = eta_sys * A_pv * 1.0 kW/m2 at STC (25 deg C).
    """
    arrays: List[Dict[str, Any]] = [
        {
            "id": "AST-PV-PHOENIX-01",
            "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
            "facility_id": "urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            "inverter_id": "INV-PHOENIX-ROOF-01",
            "collector_area_sqm": 6486.49,
            "nominal_efficiency": 0.185,
            "thermal_derating_coeff": 0.004,
            "tilt_degrees": 18.0,
            "azimuth_degrees": 180.0,
            "rated_peak_power_kw": 1200.0,
        },
        {
            "id": "AST-PV-SOLITAIRE-01",
            "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
            "facility_id": "urn:ngsi-ld:Building:PUNE:BLD-SOLITAIRE-01",
            "inverter_id": "INV-SOLITAIRE-ROOF-01",
            "collector_area_sqm": 4324.32,
            "nominal_efficiency": 0.185,
            "thermal_derating_coeff": 0.004,
            "tilt_degrees": 18.0,
            "azimuth_degrees": 180.0,
            "rated_peak_power_kw": 800.0,
        },
        {
            "id": "AST-PV-HYATT-01",
            "study_area_id": "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
            "facility_id": "urn:ngsi-ld:Building:PUNE:BLD-HYATT-01",
            "inverter_id": "INV-HYATT-ROOF-01",
            "collector_area_sqm": 2432.43,
            "nominal_efficiency": 0.185,
            "thermal_derating_coeff": 0.004,
            "tilt_degrees": 18.0,
            "azimuth_degrees": 180.0,
            "rated_peak_power_kw": 450.0,
        },
    ]

    count = 0
    for arr in arrays:
        if is_pg:
            stmt = text("""
                INSERT INTO solar_pv_arrays (
                    id, study_area_id, facility_id, inverter_id, collector_area_sqm,
                    nominal_efficiency, thermal_derating_coeff,
                    tilt_degrees, azimuth_degrees, rated_peak_power_kw
                ) VALUES (
                    :id, :study_area_id, :facility_id, :inverter_id, :collector_area_sqm,
                    :nominal_efficiency, :thermal_derating_coeff,
                    :tilt_degrees, :azimuth_degrees, :rated_peak_power_kw
                ) ON CONFLICT (id) DO NOTHING;
            """)
        else:
            stmt = text("""
                INSERT OR IGNORE INTO solar_pv_arrays (
                    id, study_area_id, facility_id, inverter_id, collector_area_sqm,
                    nominal_efficiency, thermal_derating_coeff,
                    tilt_degrees, azimuth_degrees, rated_peak_power_kw
                ) VALUES (
                    :id, :study_area_id, :facility_id, :inverter_id, :collector_area_sqm,
                    :nominal_efficiency, :thermal_derating_coeff,
                    :tilt_degrees, :azimuth_degrees, :rated_peak_power_kw
                );
            """)
        await session.execute(stmt, arr)
        count += 1
    return count


async def _seed_transit_stops(session: AsyncSession, is_pg: bool) -> int:
    """
    Idempotently seeds reference corridor transit stops and initial ToF optical
    crowd flow telemetry (REPLAY baseline, segregated from dwell forecasts).
    """
    study_area_id = "urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR"
    obs_time = datetime.now(timezone.utc).isoformat()
    stops: List[Dict[str, Any]] = [
        {
            "id": "STOP-VN-01",
            "study_area_id": study_area_id,
            "segment_id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01",
            "sumo_bus_stop_id": "bus_stop_vn_eb",
            "tsp_detector_id": "det_tsp_vn_eb",
            "junction_id": "VN-01",
            "stop_name": "Viman Nagar Chowk EB Bus Stop",
            "platform_area_m2": 45.0,
            "latitude": 18.56018,
            "longitude": 73.91626,
            "routes_json": json.dumps(["BUS-158", "BUS-165", "BUS-CORRIDOR-01"]),
            "waiting_passengers": 28,
            "alighting_estimate": 9,
            "surge_risk": "LOW",
        },
        {
            "id": "STOP-SN-01",
            "study_area_id": study_area_id,
            "segment_id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-02",
            "sumo_bus_stop_id": "bus_stop_sn_eb",
            "tsp_detector_id": "det_tsp_sn_eb",
            "junction_id": "SN-01",
            "stop_name": "Somnath Nagar Chowk EB Bus Stop",
            "platform_area_m2": 45.0,
            "latitude": 18.56267,
            "longitude": 73.92690,
            "routes_json": json.dumps(["BUS-158", "BUS-235", "BUS-CORRIDOR-01"]),
            "waiting_passengers": 34,
            "alighting_estimate": 11,
            "surge_risk": "LOW",
        },
        {
            "id": "STOP-PHX-02",
            "study_area_id": study_area_id,
            "segment_id": "urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-WB-02",
            "sumo_bus_stop_id": "bus_stop_phx_wb",
            "tsp_detector_id": "det_tsp_vn_wb",
            "junction_id": "VN-01",
            "stop_name": "Commercial Concourse WB Bus Stop",
            "platform_area_m2": 45.0,
            "latitude": 18.56133,
            "longitude": 73.91934,
            "routes_json": json.dumps(["BUS-158", "BUS-165", "BUS-235"]),
            "waiting_passengers": 52,
            "alighting_estimate": 18,
            "surge_risk": "MODERATE",
        },
    ]

    count = 0
    for stop in stops:
        if is_pg:
            stmt_stop = text("""
                INSERT INTO transit_stops (
                    id, study_area_id, segment_id, sumo_bus_stop_id,
                    tsp_detector_id, junction_id, stop_name, platform_area_m2,
                    latitude, longitude, routes_json
                ) VALUES (
                    :id, :study_area_id, :segment_id, :sumo_bus_stop_id,
                    :tsp_detector_id, :junction_id, :stop_name, :platform_area_m2,
                    :latitude, :longitude, :routes_json
                ) ON CONFLICT (id) DO NOTHING;
            """)
        else:
            stmt_stop = text("""
                INSERT OR IGNORE INTO transit_stops (
                    id, study_area_id, segment_id, sumo_bus_stop_id,
                    tsp_detector_id, junction_id, stop_name, platform_area_m2,
                    latitude, longitude, routes_json
                ) VALUES (
                    :id, :study_area_id, :segment_id, :sumo_bus_stop_id,
                    :tsp_detector_id, :junction_id, :stop_name, :platform_area_m2,
                    :latitude, :longitude, :routes_json
                );
            """)
        await session.execute(stmt_stop, {
            "id": stop["id"],
            "study_area_id": stop["study_area_id"],
            "segment_id": stop["segment_id"],
            "sumo_bus_stop_id": stop["sumo_bus_stop_id"],
            "tsp_detector_id": stop["tsp_detector_id"],
            "junction_id": stop["junction_id"],
            "stop_name": stop["stop_name"],
            "platform_area_m2": stop["platform_area_m2"],
            "latitude": stop["latitude"],
            "longitude": stop["longitude"],
            "routes_json": stop["routes_json"],
        })

        waiting = int(stop["waiting_passengers"])
        area = float(stop["platform_area_m2"])
        density = round(waiting / max(1.0, area), 4)
        stmt_obs = text("""
            INSERT INTO transit_stop_observations (
                stop_id, observed_at, waiting_passengers, alighting_estimate,
                platform_area_m2, crowd_density_pax_m2, surge_risk,
                surge_alert_triggered, source_mode, sensor_type, quality_score
            ) VALUES (
                :stop_id, :observed_at, :waiting_passengers, :alighting_estimate,
                :platform_area_m2, :crowd_density_pax_m2, :surge_risk,
                :surge_alert_triggered, 'REPLAY', 'TOF_OPTICAL_GRID', 0.99
            );
        """)
        await session.execute(stmt_obs, {
            "stop_id": stop["id"],
            "observed_at": obs_time,
            "waiting_passengers": waiting,
            "alighting_estimate": int(stop["alighting_estimate"]),
            "platform_area_m2": area,
            "crowd_density_pax_m2": density,
            "surge_risk": stop["surge_risk"],
            "surge_alert_triggered": (density > 2.5) if is_pg else (1 if density > 2.5 else 0),
        })
        count += 1
    return count


async def init_db_schema() -> Dict[str, Any]:
    """
    Primary entrypoint called on FastAPI startup lifespan.
    Initializes database tables and seeds authoritative corridor assets if missing.
    """
    backend = get_active_backend()
    is_pg = backend == "postgresql"

    async with persistence_manager.session_factory() as session:
        try:
            # 1. Run DDL migration
            if is_pg:
                tables_created = await _migrate_postgres(session)
            else:
                tables_created = await _migrate_sqlite(session)

            # 2. Check if assets need seeding
            check_res = await session.execute(text("SELECT COUNT(*) FROM study_areas"))
            study_count = check_res.scalar() or 0

            seeded_assets: Dict[str, Any] = {}
            if study_count == 0:
                logger.info("Database empty. Seeding authoritative corridor assets...")
                await _seed_study_area(session, is_pg)
                seeded_assets["corridor"] = await _seed_corridor_assets(session, is_pg)
                seeded_assets["sensors"] = await _seed_sensors(session, is_pg)
                seeded_assets["energy"] = await _seed_energy_assets(session, is_pg)
                seeded_assets["templates"] = await _seed_scenario_templates(session)
                seeded_assets["currentState"] = await _seed_initial_current_state(session)
                await session.commit()
                logger.info("Authoritative corridor spatial assets seeded successfully.")
            else:
                logger.info("Corridor assets already present (%s study areas found).", study_count)

            # Check if spatial registry needs seeding
            check_spatial = await session.execute(text("SELECT COUNT(*) FROM spatial_road_segment_map"))
            spatial_count = check_spatial.scalar() or 0
            if spatial_count == 0:
                logger.info("Seeding spatial registry mappings...")
                seeded_assets["spatial"] = await _seed_spatial_registry(session, is_pg)
                await session.commit()
                logger.info("Spatial registry seeded successfully: %s", seeded_assets.get("spatial"))

            # Check if canonical energy network topology needs seeding
            check_energy_nodes = await session.execute(text("SELECT COUNT(*) FROM energy_network_nodes"))
            energy_nodes_count = check_energy_nodes.scalar() or 0
            if energy_nodes_count == 0:
                logger.info("Seeding canonical electrical network topology nodes...")
                seeded_assets["energyNodes"] = await _seed_energy_network_nodes(session, is_pg)
                seeded_assets["energyTelemetry"] = await _seed_initial_energy_telemetry(session, is_pg)
                await session.commit()
                logger.info("Canonical energy network seeded (%s nodes).", seeded_assets.get("energyNodes"))

            # Check if building thermal zones need seeding (TASK-03 / ENERGY-03)
            check_thermal_zones = await session.execute(text("SELECT COUNT(*) FROM building_thermal_zones"))
            thermal_zones_count = check_thermal_zones.scalar() or 0
            if thermal_zones_count == 0:
                logger.info("Seeding building thermal zones and initial occupancy telemetry...")
                seeded_assets["thermalZones"] = await _seed_building_thermal_zones(session, is_pg)
                await session.commit()
                logger.info("Building thermal zones seeded (%s zones).", seeded_assets.get("thermalZones"))

            # Ensure continuous aggregates are seeded if empty
            try:
                from backend.services.continuous_aggregator import continuous_aggregator
                await continuous_aggregator.seed_synthetic_historical_rollups(session)
            except Exception as agg_err:
                logger.warning("Historical rollup seeding notice: %s", agg_err)

            # Ensure registered model_versions and solar PV arrays exist idempotently
            seeded_assets["modelVersions"] = await _seed_model_versions(session, is_pg)
            seeded_assets["solarArrays"] = await _seed_solar_pv_arrays(session, is_pg)

            # Check if transit stops need seeding or legacy coordinate healing (TASK-06 / TASK-09)
            check_transit_stops = await session.execute(text("SELECT COUNT(*) FROM transit_stops"))
            transit_stops_count = check_transit_stops.scalar() or 0
            if transit_stops_count == 0:
                logger.info("Seeding reference corridor transit stops and baseline crowd observations...")
                seeded_assets["transitStops"] = await _seed_transit_stops(session, is_pg)
                logger.info("Transit stops seeded (%s stops).", seeded_assets.get("transitStops"))
            else:
                legacy_curb_fixes = [
                    ("STOP-VN-01", 18.56018, 73.91626, 18.5668),
                    ("STOP-SN-01", 18.56267, 73.92690, 18.5612),
                    ("STOP-PHX-02", 18.56133, 73.91934, 18.5622),
                ]
                for stop_id, new_lat, new_lng, old_lat in legacy_curb_fixes:
                    await session.execute(
                        text(
                            "UPDATE transit_stops SET latitude = :lat, longitude = :lng "
                            "WHERE id = :id AND ABS(latitude - :old_lat) < 0.0005"
                        ),
                        {"id": stop_id, "lat": new_lat, "lng": new_lng, "old_lat": old_lat},
                    )

            await session.commit()

            # 3. Query total existing tables
            if is_pg:
                tbl_query = text("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public'")
            else:
                tbl_query = text("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
            
            res = await session.execute(tbl_query)
            total_tables = res.scalar() or 0

            return {
                "backend": backend,
                "isFallback": not is_pg,
                "tablesCount": total_tables,
                "studyAreasCount": max(study_count, 1),
                "status": "INITIALIZED"
            }
        except Exception as e:
            logger.error("Database schema initialization failed: %s", e, exc_info=True)
            await session.rollback()
            return {
                "backend": backend,
                "isFallback": not is_pg,
                "status": "ERROR",
                "error": str(e)
            }
