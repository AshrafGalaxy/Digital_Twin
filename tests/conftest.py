import os
import sys
from pathlib import Path

# Add project root to sys.path so tests can import backend and simulation modules
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

# Isolate hermetic test DB from developer local data/digital_twin.db
TEST_DB_PATH = ROOT_DIR / ".pytest_cache" / "hermetic_test.db"
TEST_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
for stale_suffix in ("", "-shm", "-wal"):
    stale_file = Path(f"{TEST_DB_PATH}{stale_suffix}")
    if stale_file.exists():
        stale_file.unlink()

# Enforce hermetic SQLite database backend for all automated test runs (Invariant #6)
os.environ["DATABASE_BACKEND"] = "sqlite"
os.environ["SQLITE_DB_PATH"] = str(TEST_DB_PATH)
os.environ["MUNICIPAL_JWT_SECRET"] = "hermetic-secure-municipal-jwt-token-secret-2026-key-64bytes"

import asyncio
import pytest
from backend.core.edge_controls import rate_limiter
from backend.core.schema_migrator import init_db_schema


@pytest.fixture(scope="session", autouse=True)
def initialize_test_database():
    """
    Hermetic test database initializer.
    Guarantees all 19 relational and time-series tables plus authoritative
    corridor entities are seeded before any test suite executes, preventing
    alphabetical execution order bugs and clean CI checkout failures.
    """
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    if loop and loop.is_running():
        loop.run_until_complete(init_db_schema())
    else:
        asyncio.run(init_db_schema())


@pytest.fixture(scope="module", autouse=True)
def reset_edge_rate_limiter_per_module():
    """
    Isolates per-IP sliding-window rate-limit buckets across unrelated test modules
    sharing the single in-process TestClient IP while keeping intra-module limits active.
    """
    rate_limiter.reset()
    yield
    rate_limiter.reset()
