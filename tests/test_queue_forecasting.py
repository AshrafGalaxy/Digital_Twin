"""
test_queue_forecasting.py

Hermetic test suite for TASK-05 (Issue #9):
- Topological spatial lag pipeline, civil-time encoding, and causal 80/10/10 embargo splits
- Offline vs online feature extraction parity
- Holdout MAE reduction >= 25% vs persistence across [15, 30, 45, 60] minutes
- Strictly monotonic quantile ordering (q10 <= q50 <= q90) and non-negativity
- Top-5 TreeSHAP attribution generation and additive sum consistency
- FastAPI GET /api/v1/forecasts/queue/{segment_id} contract and state isolation
"""

import asyncio
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.core.config import settings
from backend.core.database import AsyncSessionLocal
from backend.main import app
from backend.schemas.forecasts import QueueForecastResponse
from ml.pipelines.queue_feature_pipeline import (
    QUEUE_FEATURE_COLUMNS,
    QUEUE_HORIZONS_MINUTES,
    build_queue_features,
    chronological_queue_split,
    extract_queue_features_row,
    generate_multi_link_queue_dataset,
    resolve_topology_neighbors,
)
from ml.services.queue_forecast_service import predict_queue, queue_forecast_service

ROOT_DIR = Path(__file__).resolve().parent.parent
client = TestClient(app)


def test_topology_resolution_and_chronological_embargo_split():
    """Verify neighbor lookup, causal features, and >=60m embargo gap across splits."""
    eb01 = resolve_topology_neighbors("urn:ngsi-ld:RoadSegment:PUNE:SEG-NR-EB-01")
    assert eb01["segment_key"] == "SEG-NR-EB-01"
    assert eb01["downstream_l1"] == "SEG-NR-EB-02"

    generic = resolve_topology_neighbors("SEG-CUSTOM-99")
    assert generic["storage_meters"] > 0

    raw_df = generate_multi_link_queue_dataset(days=7, seed=11)
    featured = build_queue_features(raw_df)
    assert not featured.empty
    assert all(col in featured.columns for col in QUEUE_FEATURE_COLUMNS)

    train_df, val_df, test_df = chronological_queue_split(
        featured, train_pct=0.80, val_pct=0.10, embargo_steps=12
    )
    assert len(train_df) > len(val_df) > 0 and len(test_df) > 0
    # Strict chronological ordering with >= 60-minute embargo gap between splits
    assert (val_df["timestamp"].min() - train_df["timestamp"].max()).total_seconds() >= 12 * 300
    assert (test_df["timestamp"].min() - val_df["timestamp"].max()).total_seconds() >= 12 * 300


def test_online_offline_queue_feature_parity():
    """Verify single-row online feature vector matches batch feature engineering on equal history."""
    raw_df = generate_multi_link_queue_dataset(days=4, seed=21)
    seg_raw = raw_df[raw_df["segment_id"] == "SEG-NR-EB-01"].sort_values("timestamp").reset_index(drop=True)
    featured = build_queue_features(seg_raw)

    target_idx = 30
    target_ts = featured["timestamp"].iloc[target_idx]
    batch_row = featured.iloc[target_idx]

    raw_pos = int(seg_raw.index[seg_raw["timestamp"] == target_ts][0])
    history_13 = seg_raw["queue_length_m"].iloc[raw_pos - 12 : raw_pos + 1].tolist()

    online_df = extract_queue_features_row(
        current_queue_m=float(seg_raw["queue_length_m"].iloc[raw_pos]),
        queue_history_m=history_13,
        volume_capacity_ratio=float(seg_raw["volume_capacity_ratio"].iloc[raw_pos]),
        upstream_speed_l1=float(seg_raw["upstream_speed_l1"].iloc[raw_pos]),
        upstream_density_l1=float(seg_raw["upstream_density_l1"].iloc[raw_pos]),
        upstream_queue_l1=float(seg_raw["upstream_queue_l1"].iloc[raw_pos]),
        upstream_speed_l2=float(seg_raw["upstream_speed_l2"].iloc[raw_pos]),
        upstream_density_l2=float(seg_raw["upstream_density_l2"].iloc[raw_pos]),
        downstream_speed_l1=float(seg_raw["downstream_speed_l1"].iloc[raw_pos]),
        downstream_queue_l1=float(seg_raw["downstream_queue_l1"].iloc[raw_pos]),
        rainfall_intensity_mmh=float(seg_raw["rainfall_intensity_mmh"].iloc[raw_pos]),
        visibility_km=float(seg_raw["visibility_km"].iloc[raw_pos]),
        road_wetness_flag=int(seg_raw["road_wetness_flag"].iloc[raw_pos]),
        now_utc=target_ts.to_pydatetime(),
    )

    for col in QUEUE_FEATURE_COLUMNS:
        assert float(online_df[col].iloc[0]) == pytest.approx(float(batch_row[col]), rel=1e-4, abs=1e-4)


def test_saved_artifact_beats_persistence_by_at_least_25_percent():
    """Verify holdout metrics satisfy >=25% MAE reduction vs persistence across all 4 horizons."""
    json_path = ROOT_DIR / "ml" / "models" / "xgb_queue_quantile.json"
    assert json_path.exists()
    summary = json.loads(json_path.read_text(encoding="utf-8"))

    metrics_map = summary["metricsByHorizon"]
    for h in QUEUE_HORIZONS_MINUTES:
        m = metrics_map[str(h)]
        assert m["testMAE"] < m["baselineMAE"]
        assert m["improvementVsPersistencePct"] >= 25.0
        assert summary["conformalCalibrations"][str(h)]["available"] is True


def test_monotonic_quantiles_spillback_and_treeshap_sum():
    """Verify q10 <= q50 <= q90, spillback scaling, and additive TreeSHAP consistency."""
    fixed_now = datetime(2026, 9, 25, 13, 0, tzinfo=timezone.utc)
    for h in QUEUE_HORIZONS_MINUTES:
        res_light = predict_queue(
            segment_id="SEG-NR-EB-01",
            horizon_minutes=h,
            current_queue_meters=18.0,
            volume_capacity_ratio=0.30,
            rainfall_intensity_mmh=0.0,
            now_utc=fixed_now,
        )
        res_heavy = predict_queue(
            segment_id="SEG-NR-EB-01",
            horizon_minutes=h,
            current_queue_meters=210.0,
            volume_capacity_ratio=1.15,
            rainfall_intensity_mmh=18.0,
            now_utc=fixed_now,
        )
        for payload in (res_light, res_heavy):
            q = payload["queueForecastMeters"]
            assert 0.0 <= q["q10"] <= q["q50"] <= q["q90"]
            assert len(payload["shapAttributions"]) == 5
            expl = payload["explanation"]
            assert expl["available"] is True
            all_sum = expl["baseValue"] + sum(a["contribution"] for a in expl["allAttributions"])
            assert abs(all_sum - expl["rawPredictedValue"]) <= 0.25

        assert res_heavy["spillbackProbability"] > res_light["spillbackProbability"]


def test_api_queue_forecast_endpoint_and_state_isolation():
    """Verify GET /api/v1/forecasts/queue/{segment_id} contract, 422 guard, and state isolation."""
    bad_resp = client.get("/api/v1/forecasts/queue/SEG-NR-EB-01?horizon_minutes=20")
    assert bad_resp.status_code == 422

    async def _count_state_rows() -> int:
        async with AsyncSessionLocal() as session:
            res = await session.execute(text("SELECT COUNT(*) FROM entity_current_state"))
            return int(res.scalar() or 0)

    before_count = asyncio.run(_count_state_rows())

    resp = client.get(
        "/api/v1/forecasts/queue/SEG-NR-EB-01"
        "?horizon_minutes=30&current_queue_meters=72.0&volume_capacity_ratio=0.78&rainfall_intensity_mmh=6.5"
    )
    assert resp.status_code == 200
    body = resp.json()
    validated = QueueForecastResponse(**body)
    assert validated.segmentId == "SEG-NR-EB-01"
    assert validated.forecastHorizonMinutes == 30
    assert validated.provenance.sourceMode == "PREDICTED"
    assert validated.queueForecastMeters.q10 <= validated.queueForecastMeters.q50 <= validated.queueForecastMeters.q90
    assert len(validated.shapAttributions) == 5
    assert [h.horizonMinutes for h in validated.horizons] == [15, 30, 45, 60]
    assert validated.conformalIntervals and validated.conformalIntervals["available"] is True

    after_count = asyncio.run(_count_state_rows())
    assert after_count == before_count
