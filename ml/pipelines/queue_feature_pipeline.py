"""
queue_feature_pipeline.py

Multi-horizon quantile queue length & spillback feature engineering pipeline
across horizons (15, 30, 45, 60 minutes) at 5-minute base intervals.

Incorporates topological upstream/downstream spatial lags, strictly causal
autoregressive queue lags and 60-minute rolling statistics, local civil-time
cyclical encodings, and environmental precipitation/visibility indicators.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ml.features.civil_time import series_to_civil_time, to_civil_datetime

QUEUE_INTERVAL_MINUTES: int = 5
QUEUE_HORIZONS_MINUTES: List[int] = [15, 30, 45, 60]
QUEUE_QUANTILE_ALPHAS: List[float] = [0.10, 0.50, 0.90]

QUEUE_HORIZON_STEPS: Dict[int, int] = {
    15: 3,
    30: 6,
    45: 9,
    60: 12,
}

QUEUE_TARGET_COLUMNS: Dict[int, str] = {
    h: f"target_queue_m_{h}m" for h in QUEUE_HORIZONS_MINUTES
}

QUEUE_FEATURE_COLUMNS: List[str] = [
    "queue_current_m",
    "volume_capacity_ratio",
    "upstream_speed_l1",
    "upstream_density_l1",
    "upstream_queue_l1",
    "upstream_speed_l2",
    "upstream_density_l2",
    "downstream_speed_l1",
    "downstream_queue_l1",
    "queue_lag_5m",
    "queue_lag_10m",
    "queue_lag_15m",
    "queue_lag_30m",
    "queue_lag_60m",
    "queue_roll_mean_60m",
    "queue_roll_std_60m",
    "sin_time",
    "cos_time",
    "day_of_week",
    "rainfall_intensity_mmh",
    "visibility_km",
    "road_wetness_flag",
]

# Corridor directed topological neighbor graph and storage bounds
CORRIDOR_TOPOLOGY_LINKS: Dict[str, Dict[str, Any]] = {
    "SEG-NR-EB-01": {
        "upstream_l1": "SEG-NR-EB-IN",
        "upstream_l2": "SEG-NR-EB-EXT",
        "downstream_l1": "SEG-NR-EB-02",
        "capacity_vph": 3600.0,
        "storage_meters": 240.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-NR-EB-02": {
        "upstream_l1": "SEG-NR-EB-01",
        "upstream_l2": "SEG-VN-NB-01",
        "downstream_l1": "SEG-NR-EB-03",
        "capacity_vph": 3600.0,
        "storage_meters": 280.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-NR-EB-03": {
        "upstream_l1": "SEG-NR-EB-02",
        "upstream_l2": "SEG-NR-EB-01",
        "downstream_l1": "SEG-NR-EB-OUT",
        "capacity_vph": 3600.0,
        "storage_meters": 220.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-NR-WB-01": {
        "upstream_l1": "SEG-NR-WB-IN",
        "upstream_l2": "SEG-NR-WB-EXT",
        "downstream_l1": "SEG-NR-WB-02",
        "capacity_vph": 3600.0,
        "storage_meters": 220.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-NR-WB-02": {
        "upstream_l1": "SEG-NR-WB-01",
        "upstream_l2": "SEG-SN-NB-01",
        "downstream_l1": "SEG-NR-WB-03",
        "capacity_vph": 3600.0,
        "storage_meters": 280.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-NR-WB-03": {
        "upstream_l1": "SEG-NR-WB-02",
        "upstream_l2": "SEG-NR-WB-01",
        "downstream_l1": "SEG-NR-WB-OUT",
        "capacity_vph": 3600.0,
        "storage_meters": 240.0,
        "free_flow_kmh": 50.0,
    },
    "SEG-VN-NB-01": {
        "upstream_l1": "SEG-VN-NB-IN",
        "upstream_l2": "SEG-VN-NB-EXT",
        "downstream_l1": "SEG-NR-EB-02",
        "capacity_vph": 2200.0,
        "storage_meters": 160.0,
        "free_flow_kmh": 40.0,
    },
    "SEG-SN-NB-01": {
        "upstream_l1": "SEG-SN-NB-IN",
        "upstream_l2": "SEG-SN-NB-EXT",
        "downstream_l1": "SEG-NR-EB-03",
        "capacity_vph": 2000.0,
        "storage_meters": 150.0,
        "free_flow_kmh": 35.0,
    },
}


def normalize_segment_key(segment_id: str) -> str:
    """Extracts canonical short edge identifier from NGSI-LD URN or raw segment ID."""
    raw = str(segment_id or "").strip()
    if ":" in raw:
        return raw.split(":")[-1]
    return raw


def resolve_topology_neighbors(segment_id: str) -> Dict[str, Any]:
    """
    Resolves upstream (L-1, L-2) and downstream (L+1) topological neighbors plus
    capacity and storage envelope for a segment, falling back safely for custom links.
    """
    key = normalize_segment_key(segment_id)
    meta = CORRIDOR_TOPOLOGY_LINKS.get(key)
    if meta is not None:
        return {"segment_key": key, **meta}
    return {
        "segment_key": key or "SEG-GENERIC-01",
        "upstream_l1": None,
        "upstream_l2": None,
        "downstream_l1": None,
        "capacity_vph": 3000.0,
        "storage_meters": 200.0,
        "free_flow_kmh": 45.0,
    }


def _diurnal_demand_factor(hour_float: float, is_weekend: bool) -> float:
    """Smooth realistic arterial demand curve in local civil time."""
    morning = math.exp(-0.5 * ((hour_float - 9.25) / 1.6) ** 2)
    evening = 1.15 * math.exp(-0.5 * ((hour_float - 18.5) / 2.0) ** 2)
    midday = 0.45 * math.exp(-0.5 * ((hour_float - 13.5) / 3.0) ** 2)
    weekend_scale = 0.78 if is_weekend else 1.0
    return (0.20 + 0.78 * (morning + evening + midday)) * weekend_scale


def generate_multi_link_queue_dataset(
    days: int = 28,
    interval_minutes: int = QUEUE_INTERVAL_MINUTES,
    seed: int = 42,
    utc_offset_minutes: Optional[int] = None,
) -> pd.DataFrame:
    """
    Synthesizes multi-segment 5-minute interval corridor queue, flow, speed, spatial neighbor,
    and weather telemetry over aligned UTC timestamps with physical shockwave propagation.
    """
    rng = np.random.default_rng(seed)
    steps_per_day = int((24 * 60) // interval_minutes)
    total_steps = int(days * steps_per_day)
    start_utc = datetime(2026, 9, 1, 0, 0, tzinfo=timezone.utc)
    timestamps = [start_utc + timedelta(minutes=i * interval_minutes) for i in range(total_steps)]

    link_ids = ["SEG-NR-EB-01", "SEG-NR-EB-02", "SEG-NR-WB-01", "SEG-NR-WB-02"]
    n_links = len(link_ids)

    # Pre-generate corridor-wide weather series (rain events & visibility drops)
    rainfall = np.zeros(total_steps, dtype=float)
    t = 0
    while t < total_steps:
        if rng.random() < 0.014:
            duration = int(rng.integers(6, 28))
            peak_mmh = float(rng.uniform(4.0, 26.0))
            for k in range(duration):
                if t + k < total_steps:
                    envelope = math.sin(math.pi * (k + 0.5) / duration)
                    rainfall[t + k] = max(0.0, peak_mmh * envelope + rng.normal(0.0, 0.5))
            t += duration + int(rng.integers(12, 36))
        else:
            t += 1

    wetness = np.zeros(total_steps, dtype=float)
    for idx in range(total_steps):
        prev_w = wetness[idx - 1] if idx > 0 else 0.0
        if rainfall[idx] > 0.4:
            wetness[idx] = 1.0
        else:
            wetness[idx] = max(0.0, prev_w - 0.12)
    wet_flag = (wetness >= 0.35).astype(int)
    visibility = np.clip(10.0 - 0.24 * rainfall + rng.normal(0.0, 0.25, size=total_steps), 1.2, 10.0)

    # Generate underlying upstream/downstream waves and segment states
    records: List[Dict[str, Any]] = []
    # Maintain queues for each segment over time to preserve shockwave causality
    seg_queues = np.zeros((n_links, total_steps), dtype=float)
    seg_speeds = np.full((n_links, total_steps), 45.0, dtype=float)
    seg_densities = np.full((n_links, total_steps), 18.0, dtype=float)
    seg_vc = np.full((n_links, total_steps), 0.35, dtype=float)

    # Exogenous upstream feeder waves (t-1..t steps)
    up_waves = np.zeros((n_links, total_steps), dtype=float)
    dn_waves = np.zeros((n_links, total_steps), dtype=float)

    for step_idx, ts in enumerate(timestamps):
        civil_dt = to_civil_datetime(ts, utc_offset_minutes)
        hour_float = float(civil_dt.hour) + float(civil_dt.minute) / 60.0
        is_weekend = civil_dt.weekday() >= 5
        demand_base = _diurnal_demand_factor(hour_float, is_weekend)
        rain_val = float(rainfall[step_idx])
        wet_val = int(wet_flag[step_idx])
        vis_val = float(visibility[step_idx])

        for l_idx, seg_id in enumerate(link_ids):
            meta = CORRIDOR_TOPOLOGY_LINKS[seg_id]
            cap = float(meta["capacity_vph"])
            ff_speed = float(meta["free_flow_kmh"])

            # Smooth upstream surge wave & downstream bottleneck wave
            prev_up = up_waves[l_idx, step_idx - 1] if step_idx > 0 else demand_base * 0.4
            prev_dn = dn_waves[l_idx, step_idx - 1] if step_idx > 0 else demand_base * 0.25
            up_surge = max(0.05, min(1.35, 0.72 * prev_up + 0.28 * (demand_base * (0.9 + 0.18 * rng.normal()))))
            dn_back = max(0.05, min(1.25, 0.70 * prev_dn + 0.30 * (demand_base * (0.65 + 0.20 * rng.normal()))))
            up_waves[l_idx, step_idx] = up_surge
            dn_waves[l_idx, step_idx] = dn_back

            # Volume-to-capacity fluctuates cleanly around diurnal demand + rain penalty
            vc_raw = demand_base * (0.58 + 0.32 * (up_surge / max(demand_base, 0.2))) + 0.008 * rain_val + rng.normal(0.0, 0.025)
            vc = float(np.clip(vc_raw, 0.08, 1.28))
            seg_vc[l_idx, step_idx] = vc

            # Physical speed drops with V/C ratio and wetness
            speed = ff_speed * max(0.22, 1.0 - 0.56 * min(1.15, vc) - 0.012 * rain_val - 0.06 * wet_val)
            speed = float(np.clip(speed + rng.normal(0.0, 1.1), 8.0, ff_speed))
            seg_speeds[l_idx, step_idx] = speed

            flow = vc * cap
            density = flow / max(speed * 3.0, 10.0)
            seg_densities[l_idx, step_idx] = float(np.clip(density, 2.0, 140.0))

            # Queue evolution driven by previous state, upstream arrival pressure, downstream backpressure, and rain
            prev_q = seg_queues[l_idx, step_idx - 1] if step_idx > 0 else 18.0
            up_q_l1 = seg_queues[max(0, l_idx - 1), step_idx - 1] if step_idx > 0 else 16.0
            dn_q_l1 = seg_queues[min(n_links - 1, l_idx + 1), step_idx - 1] if step_idx > 0 else 15.0

            equilibrium_q = (
                12.0
                + 95.0 * max(0.0, vc - 0.32) ** 1.35
                + 0.28 * up_q_l1
                + 0.24 * dn_q_l1
                + 1.35 * rain_val
                + 8.0 * wet_val
            )
            q_val = 0.58 * prev_q + 0.42 * equilibrium_q + rng.normal(0.0, 2.2)
            seg_queues[l_idx, step_idx] = float(np.clip(q_val, 0.0, 320.0))

    # Second pass: assemble aligned tabular dataset with explicit upstream/downstream columns
    for step_idx, ts in enumerate(timestamps):
        rain_val = round(float(rainfall[step_idx]), 2)
        wet_val = int(wet_flag[step_idx])
        vis_val = round(float(visibility[step_idx]), 2)

        for l_idx, seg_id in enumerate(link_ids):
            meta = CORRIDOR_TOPOLOGY_LINKS[seg_id]
            cap = float(meta["capacity_vph"])
            up1_idx = (l_idx - 1) if l_idx in (1, 3) else l_idx
            up2_idx = 0 if l_idx in (0, 1) else 2
            dn1_idx = (l_idx + 1) if l_idx in (0, 2) else l_idx

            up_spd_1 = float(seg_speeds[up1_idx, step_idx]) * (1.0 if up1_idx != l_idx else 1.04)
            up_den_1 = float(seg_densities[up1_idx, step_idx]) * (1.0 if up1_idx != l_idx else 0.94)
            up_q_1 = float(seg_queues[up1_idx, step_idx]) * (1.0 if up1_idx != l_idx else 0.90)

            up_spd_2 = float(seg_speeds[up2_idx, step_idx]) * 1.06
            up_den_2 = float(seg_densities[up2_idx, step_idx]) * 0.90

            dn_spd_1 = float(seg_speeds[dn1_idx, step_idx]) * (1.0 if dn1_idx != l_idx else 0.96)
            dn_q_1 = float(seg_queues[dn1_idx, step_idx]) * (1.0 if dn1_idx != l_idx else 1.05)

            records.append(
                {
                    "timestamp": ts,
                    "segment_id": seg_id,
                    "capacity_vph": cap,
                    "storage_meters": float(meta["storage_meters"]),
                    "queue_length_m": round(float(seg_queues[l_idx, step_idx]), 2),
                    "speed_kmh": round(float(seg_speeds[l_idx, step_idx]), 2),
                    "volume_capacity_ratio": round(float(seg_vc[l_idx, step_idx]), 4),
                    "upstream_speed_l1": round(up_spd_1, 2),
                    "upstream_density_l1": round(up_den_1, 2),
                    "upstream_queue_l1": round(up_q_1, 2),
                    "upstream_speed_l2": round(up_spd_2, 2),
                    "upstream_density_l2": round(up_den_2, 2),
                    "downstream_speed_l1": round(dn_spd_1, 2),
                    "downstream_queue_l1": round(dn_q_1, 2),
                    "rainfall_intensity_mmh": rain_val,
                    "visibility_km": vis_val,
                    "road_wetness_flag": wet_val,
                }
            )

    return pd.DataFrame(records)


def build_queue_features(
    raw_df: pd.DataFrame,
    utc_offset_minutes: Optional[int] = None,
) -> pd.DataFrame:
    """
    Constructs strictly causal lag, rolling window, spatial, civil-time cyclical,
    and horizon target columns grouped per segment_id.
    """
    if raw_df.empty:
        return raw_df.copy()

    df = raw_df.copy()
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    expected_delta = pd.Timedelta(minutes=QUEUE_INTERVAL_MINUTES)

    frames: List[pd.DataFrame] = []
    for _seg_id, grp in df.groupby("segment_id", sort=False):
        g = grp.sort_values("timestamp").copy()
        ts_series = g["timestamp"]

        g["queue_current_m"] = g["queue_length_m"].astype(float)
        g["queue_lag_5m"] = g["queue_current_m"].shift(1)
        g["queue_lag_10m"] = g["queue_current_m"].shift(2)
        g["queue_lag_15m"] = g["queue_current_m"].shift(3)
        g["queue_lag_30m"] = g["queue_current_m"].shift(6)
        g["queue_lag_60m"] = g["queue_current_m"].shift(12)

        # Strictly exclude current sample (shift(1)) across 60m (12 steps) with N-1 std (ddof=1)
        prior_series = g["queue_current_m"].shift(1)
        g["queue_roll_mean_60m"] = prior_series.rolling(window=12, min_periods=12).mean()
        g["queue_roll_std_60m"] = prior_series.rolling(window=12, min_periods=12).std(ddof=1).fillna(0.0)

        # Verify contiguous 5-min step deltas so gaps never misalign lags or horizons
        step_1_ok = (ts_series - ts_series.shift(1)) == expected_delta
        step_12_ok = (ts_series - ts_series.shift(12)) == (expected_delta * 12)

        # Local civil-time diurnal & day-of-week features
        civil_dt = series_to_civil_time(ts_series, utc_offset_minutes)
        minutes_of_day = (civil_dt.dt.hour * 60 + civil_dt.dt.minute).astype(float)
        g["sin_time"] = np.sin(2.0 * math.pi * minutes_of_day / 1440.0)
        g["cos_time"] = np.cos(2.0 * math.pi * minutes_of_day / 1440.0)
        g["day_of_week"] = civil_dt.dt.dayofweek.astype(int)

        # Future targets across [15, 30, 45, 60] minutes
        target_valid = pd.Series(True, index=g.index)
        for horizon_min in QUEUE_HORIZONS_MINUTES:
            steps = QUEUE_HORIZON_STEPS[horizon_min]
            t_col = QUEUE_TARGET_COLUMNS[horizon_min]
            g[t_col] = g["queue_current_m"].shift(-steps)
            step_ok = (ts_series.shift(-steps) - ts_series) == (expected_delta * steps)
            target_valid = target_valid & step_ok & g[t_col].notna()

        valid_mask = step_1_ok & step_12_ok & target_valid & g[QUEUE_FEATURE_COLUMNS].notna().all(axis=1)
        frames.append(g.loc[valid_mask])

    if not frames:
        return pd.DataFrame()
    return pd.concat(frames, ignore_index=True).sort_values(["timestamp", "segment_id"]).reset_index(drop=True)


def chronological_queue_split(
    featured_df: pd.DataFrame,
    train_pct: float = 0.80,
    val_pct: float = 0.10,
    embargo_steps: int = 12,
) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    Strictly chronological 80/10/10 timestamp split with >= max horizon embargo gap
    so training labels never overlap validation features or validation labels overlap test features.
    """
    unique_ts = sorted(pd.to_datetime(featured_df["timestamp"], utc=True).unique())
    n_ts = len(unique_ts)
    if n_ts < (embargo_steps * 3 + 30):
        raise ValueError(f"Insufficient distinct timestamps ({n_ts}) for embargo={embargo_steps}.")

    train_end_idx = int(n_ts * train_pct)
    val_start_idx = train_end_idx + embargo_steps
    val_size = max(10, int(n_ts * val_pct))
    val_end_idx = val_start_idx + val_size
    test_start_idx = val_end_idx + embargo_steps

    if test_start_idx >= n_ts:
        raise ValueError("Embargo gaps exhaust test split timestamps.")

    train_cutoff = unique_ts[train_end_idx - 1]
    val_start_ts = unique_ts[val_start_idx]
    val_end_ts = unique_ts[val_end_idx - 1]
    test_start_ts = unique_ts[test_start_idx]

    ts_col = pd.to_datetime(featured_df["timestamp"], utc=True)
    train_df = featured_df[ts_col <= train_cutoff].copy()
    val_df = featured_df[(ts_col >= val_start_ts) & (ts_col <= val_end_ts)].copy()
    test_df = featured_df[ts_col >= test_start_ts].copy()
    return train_df, val_df, test_df


def extract_queue_features_row(
    current_queue_m: float,
    queue_history_m: Optional[List[float]] = None,
    volume_capacity_ratio: float = 0.55,
    upstream_speed_l1: float = 34.0,
    upstream_density_l1: float = 28.0,
    upstream_queue_l1: Optional[float] = None,
    upstream_speed_l2: float = 38.0,
    upstream_density_l2: float = 24.0,
    downstream_speed_l1: float = 35.0,
    downstream_queue_l1: Optional[float] = None,
    rainfall_intensity_mmh: float = 0.0,
    visibility_km: float = 10.0,
    road_wetness_flag: Optional[int] = None,
    now_utc: Optional[datetime] = None,
    utc_offset_minutes: Optional[int] = None,
) -> pd.DataFrame:
    """Builds a single-row feature DataFrame aligned identically to QUEUE_FEATURE_COLUMNS."""
    q_cur = max(0.0, float(current_queue_m))
    if queue_history_m and len(queue_history_m) >= 13:
        hist = [max(0.0, float(v)) for v in queue_history_m]
    elif queue_history_m and len(queue_history_m) > 0:
        padded = [max(0.0, float(queue_history_m[0]))] * (13 - len(queue_history_m)) + [
            max(0.0, float(v)) for v in queue_history_m
        ]
        hist = padded
    else:
        hist = [q_cur] * 13

    # Prior samples exclude hist[-1] (current observation at time t)
    prior_window = hist[-13:-1]
    lag_5m = float(hist[-2])
    lag_10m = float(hist[-3])
    lag_15m = float(hist[-4])
    lag_30m = float(hist[-7])
    lag_60m = float(hist[-13])
    roll_mean_60m = float(np.mean(prior_window))
    roll_std_60m = float(np.std(prior_window, ddof=1)) if len(prior_window) > 1 else 0.0

    civil_dt = to_civil_datetime(now_utc, utc_offset_minutes)
    minutes_of_day = float(civil_dt.hour * 60 + civil_dt.minute)
    sin_time = math.sin(2.0 * math.pi * minutes_of_day / 1440.0)
    cos_time = math.cos(2.0 * math.pi * minutes_of_day / 1440.0)
    day_of_week = int(civil_dt.weekday())

    rain = max(0.0, float(rainfall_intensity_mmh))
    wet = int(road_wetness_flag) if road_wetness_flag is not None else (1 if rain >= 0.5 else 0)
    up_q = float(upstream_queue_l1) if upstream_queue_l1 is not None else max(0.0, q_cur * 0.92)
    dn_q = float(downstream_queue_l1) if downstream_queue_l1 is not None else max(0.0, q_cur * 0.85)

    row = {
        "queue_current_m": q_cur,
        "volume_capacity_ratio": float(np.clip(volume_capacity_ratio, 0.05, 1.5)),
        "upstream_speed_l1": max(2.0, float(upstream_speed_l1)),
        "upstream_density_l1": max(0.0, float(upstream_density_l1)),
        "upstream_queue_l1": up_q,
        "upstream_speed_l2": max(2.0, float(upstream_speed_l2)),
        "upstream_density_l2": max(0.0, float(upstream_density_l2)),
        "downstream_speed_l1": max(2.0, float(downstream_speed_l1)),
        "downstream_queue_l1": dn_q,
        "queue_lag_5m": lag_5m,
        "queue_lag_10m": lag_10m,
        "queue_lag_15m": lag_15m,
        "queue_lag_30m": lag_30m,
        "queue_lag_60m": lag_60m,
        "queue_roll_mean_60m": roll_mean_60m,
        "queue_roll_std_60m": roll_std_60m,
        "sin_time": sin_time,
        "cos_time": cos_time,
        "day_of_week": day_of_week,
        "rainfall_intensity_mmh": rain,
        "visibility_km": max(0.5, float(visibility_km)),
        "road_wetness_flag": wet,
    }
    return pd.DataFrame([row], columns=QUEUE_FEATURE_COLUMNS)
