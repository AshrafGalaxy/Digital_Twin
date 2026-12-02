"""
transit_dwell_pipeline.py

Feature engineering and physical-residual dataset pipeline for multimodal
transit stop crowd flow and dynamic dwell time forecasting (TASK-06).

Physical formulation:
  t_dwell = t_door + beta * N_boarding + gamma * N_alighting + epsilon
where:
  t_door = 3.5 s (mechanical door opening and clearance time)
  beta = 1.8 s/pax (marginal boarding headway for stepped transit buses)
  gamma = 1.2 s/pax (marginal alighting headway)
  epsilon = stochastic ticketing/baggage/crowding disturbance modeled by XGBoost
"""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

T_DOOR_SEC: float = 3.5
BETA_BOARDING_SEC_PER_PAX: float = 1.8
GAMMA_ALIGHTING_SEC_PER_PAX: float = 1.2
DEFAULT_PLATFORM_AREA_M2: float = 45.0
SURGE_DENSITY_THRESHOLD_PAX_M2: float = 2.5
TSP_HOLD_LEAD_SEC: float = 8.0

TRANSIT_DWELL_FEATURE_COLUMNS: List[str] = [
    "current_crowd",
    "n_boarding",
    "n_alighting",
    "crowd_density_pax_m2",
    "platform_area_m2",
    "route_headway_min",
    "is_express_route",
    "hour_sin",
    "hour_cos",
    "is_peak_hour",
    "is_weekend",
]

DEFAULT_STOP_PROFILES: Dict[str, Dict[str, float]] = {
    "STOP-VN-01": {
        "platform_area_m2": 45.0,
        "base_demand": 22.0,
        "boarding_fraction": 0.65,
        "alighting_base": 8.0,
    },
    "STOP-SN-01": {
        "platform_area_m2": 45.0,
        "base_demand": 26.0,
        "boarding_fraction": 0.65,
        "alighting_base": 10.0,
    },
    "STOP-PHX-02": {
        "platform_area_m2": 45.0,
        "base_demand": 38.0,
        "boarding_fraction": 0.65,
        "alighting_base": 14.0,
    },
}


def compute_crowd_density(waiting_passengers: float, platform_area_m2: float = DEFAULT_PLATFORM_AREA_M2) -> float:
    """Computes platform crowd density D_stop = N_waiting / A_platform (pax/m^2)."""
    safe_area = max(1.0, float(platform_area_m2))
    return max(0.0, float(waiting_passengers)) / safe_area


def estimate_boarding_alighting(
    current_crowd: int,
    route_id: str,
    hour: int,
    alighting_override: Optional[int] = None,
    boarding_fraction: Optional[float] = None,
) -> Tuple[float, float]:
    """
    Estimates N_boarding and N_alighting consistently from observed platform crowd,
    route pattern, and time of day. Scaling remains linear in current_crowd so
    higher waiting queues increase forecasted boarding load monotonically.
    """
    crowd = max(0, int(current_crowd))
    route_upper = str(route_id or "").upper()
    is_express = ("EXP" in route_upper) or ("RAPID" in route_upper) or ("BRT" in route_upper)
    if boarding_fraction is not None:
        eff_fraction = max(0.25, min(0.95, float(boarding_fraction)))
    else:
        eff_fraction = 0.72 if is_express else 0.65

    n_boarding = round(float(crowd) * eff_fraction, 3)

    if alighting_override is not None:
        n_alighting = max(0.0, float(alighting_override))
    else:
        peak = (8 <= int(hour) <= 10) or (17 <= int(hour) <= 20)
        base_alight = 9.0 if peak else 5.0
        n_alighting = round(base_alight + 0.12 * float(crowd), 3)

    return n_boarding, n_alighting


def compute_physical_base_dwell(
    n_boarding: float,
    n_alighting: float,
    t_door: float = T_DOOR_SEC,
    beta: float = BETA_BOARDING_SEC_PER_PAX,
    gamma: float = GAMMA_ALIGHTING_SEC_PER_PAX,
) -> float:
    """Computes deterministic physical dwell baseline without disturbance epsilon."""
    return (
        float(t_door)
        + float(beta) * max(0.0, float(n_boarding))
        + float(gamma) * max(0.0, float(n_alighting))
    )


def extract_dwell_feature_row(
    current_crowd: int,
    route_id: str,
    hour: int,
    day_of_week: int = 2,
    platform_area_m2: float = DEFAULT_PLATFORM_AREA_M2,
    alighting_override: Optional[int] = None,
    route_headway_min: float = 10.0,
) -> Dict[str, float]:
    """Builds a single-row feature dictionary aligned with TRANSIT_DWELL_FEATURE_COLUMNS."""
    h = int(hour) % 24
    dow = int(day_of_week) % 7
    area = max(1.0, float(platform_area_m2))
    crowd = max(0, int(current_crowd))
    n_boarding, n_alighting = estimate_boarding_alighting(
        current_crowd=crowd,
        route_id=route_id,
        hour=h,
        alighting_override=alighting_override,
    )
    density = compute_crowd_density(crowd, area)
    angle = 2.0 * math.pi * (float(h) / 24.0)
    route_upper = str(route_id or "").upper()
    is_express = 1.0 if (("EXP" in route_upper) or ("RAPID" in route_upper) or ("BRT" in route_upper)) else 0.0
    is_peak = 1.0 if ((8 <= h <= 10) or (17 <= h <= 20)) else 0.0
    is_weekend = 1.0 if dow >= 5 else 0.0

    return {
        "current_crowd": float(crowd),
        "n_boarding": float(n_boarding),
        "n_alighting": float(n_alighting),
        "crowd_density_pax_m2": round(float(density), 4),
        "platform_area_m2": float(area),
        "route_headway_min": float(max(2.0, route_headway_min)),
        "is_express_route": is_express,
        "hour_sin": round(math.sin(angle), 6),
        "hour_cos": round(math.cos(angle), 6),
        "is_peak_hour": is_peak,
        "is_weekend": is_weekend,
    }


def generate_transit_dwell_dataset(days: int = 35, seed: int = 42) -> pd.DataFrame:
    """
    Generates a calibrated chronological multi-stop transit dwell time dataset at
    15-minute intervals covering diurnal demand waves, weekend profiles, express
    vs local routes, and platform crowding friction disturbances.
    """
    rng = np.random.default_rng(seed)
    timestamps = pd.date_range(
        start="2026-08-01T00:00:00Z",
        periods=int(days) * 24 * 4,
        freq="15min",
    )

    records: List[Dict[str, float | str | int | pd.Timestamp]] = []
    stop_ids = list(DEFAULT_STOP_PROFILES.keys())

    for step_idx, ts in enumerate(timestamps):
        hour = int(ts.hour)
        dow = int(ts.dayofweek)
        is_weekend = 1 if dow >= 5 else 0
        is_peak = 1 if ((8 <= hour <= 10) or (17 <= hour <= 20)) else 0
        morning_wave = math.exp(-((hour - 9.2) ** 2) / 3.8)
        evening_wave = math.exp(-((hour - 18.5) ** 2) / 4.2)
        diurnal_mult = 0.35 + (0.75 if is_weekend else 1.25) * max(morning_wave, evening_wave)

        for stop_idx, stop_id in enumerate(stop_ids):
            prof = DEFAULT_STOP_PROFILES[stop_id]
            area = float(prof["platform_area_m2"])
            route_headway = float(rng.choice([8.0, 10.0, 12.0, 15.0]))
            is_express = 1 if ((step_idx + stop_idx) % 4 == 0) else 0
            route_id = "BUS-EXP-01" if is_express else "BUS-158"

            # Occasional event surge above 2.5 pax/m2 (around 115-130 passengers)
            surge_spike = 58.0 if (is_peak == 1 and (step_idx % 29 == stop_idx)) else 0.0
            crowd_mean = float(prof["base_demand"]) * diurnal_mult * (route_headway / 10.0) + surge_spike
            crowd = int(max(2, round(crowd_mean + float(rng.normal(0.0, 4.0)))))

            feat = extract_dwell_feature_row(
                current_crowd=crowd,
                route_id=route_id,
                hour=hour,
                day_of_week=dow,
                platform_area_m2=area,
                route_headway_min=route_headway,
            )

            density = float(feat["crowd_density_pax_m2"])
            n_boarding = float(feat["n_boarding"])
            n_alighting = float(feat["n_alighting"])
            physics_base = compute_physical_base_dwell(n_boarding, n_alighting)

            # Structured disturbance epsilon capturing platform aisle interference,
            # ticketing friction during peak waves, and headway bunching variance
            structural_epsilon = (
                1.4
                + 2.6 * max(0.0, density - 0.6) ** 1.25
                + 1.5 * float(feat["is_peak_hour"])
                + 0.14 * float(feat["route_headway_min"])
                - 0.9 * float(feat["is_express_route"])
            )
            noise_epsilon = float(rng.normal(0.0, 1.35))
            epsilon_actual = max(0.2, structural_epsilon + noise_epsilon)
            actual_dwell = physics_base + epsilon_actual

            row: Dict[str, float | str | int | pd.Timestamp] = {
                "timestamp": ts,
                "stop_id": stop_id,
                "route_id": route_id,
                "physics_base_dwell_sec": round(physics_base, 3),
                "epsilon_residual_sec": round(epsilon_actual, 3),
                "target_dwell_sec": round(actual_dwell, 3),
            }
            for col in TRANSIT_DWELL_FEATURE_COLUMNS:
                row[col] = float(feat[col])
            records.append(row)

    df = pd.DataFrame(records).sort_values(["timestamp", "stop_id"]).reset_index(drop=True)
    # Causal lagged persistence baseline per stop (prior observed dwell time at same stop)
    df["persistence_dwell_sec"] = (
        df.groupby("stop_id")["target_dwell_sec"].shift(1).fillna(df["physics_base_dwell_sec"])
    )
    return df


def chronological_transit_split(
    df: pd.DataFrame,
    train_pct: float = 0.80,
    val_pct: float = 0.10,
    embargo_steps: int = 4,
) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    Performs strict chronological 80/10/10 splitting over unique timestamps with
    embargo purge boundaries between train, validation, and holdout test sets.
    """
    ordered = df.sort_values("timestamp").reset_index(drop=True)
    unique_ts = np.sort(ordered["timestamp"].unique())
    n_ts = len(unique_ts)
    train_end = int(n_ts * train_pct)
    val_start = min(n_ts - 2, train_end + embargo_steps)
    val_end = min(n_ts - 1, val_start + int(n_ts * val_pct))
    test_start = min(n_ts - 1, val_end + embargo_steps)

    train_ts = set(unique_ts[:train_end])
    val_ts = set(unique_ts[val_start:val_end])
    test_ts = set(unique_ts[test_start:])

    train_df = ordered[ordered["timestamp"].isin(train_ts)].copy().reset_index(drop=True)
    val_df = ordered[ordered["timestamp"].isin(val_ts)].copy().reset_index(drop=True)
    test_df = ordered[ordered["timestamp"].isin(test_ts)].copy().reset_index(drop=True)
    return train_df, val_df, test_df
