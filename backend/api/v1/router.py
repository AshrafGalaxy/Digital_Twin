"""
router.py

Aggregates all API v1 routers into a single root router.
"""

from fastapi import APIRouter
from .endpoints import (
    analytics,
    assets,
    auth,
    canonical_resources,
    datasets,
    energy,
    evaluation,
    forecasts,
    health,
    inquiries,
    interop,
    recommendations,
    scenarios,
    shm,
    spatial,
    state,
    stream,
    study_area,
    study_areas,
    traffic,
    transit,
)

api_v1_router = APIRouter(prefix="/api/v1")

api_v1_router.include_router(auth.router, prefix="/auth", tags=["Authentication"])
api_v1_router.include_router(inquiries.router, prefix="/inquiries", tags=["Inquiries"])

api_v1_router.include_router(health.router)
api_v1_router.include_router(canonical_resources.router)
api_v1_router.include_router(study_area.router)
api_v1_router.include_router(study_areas.router)
api_v1_router.include_router(assets.router)
api_v1_router.include_router(spatial.router)
api_v1_router.include_router(state.router)
api_v1_router.include_router(stream.router)
api_v1_router.include_router(analytics.router)
api_v1_router.include_router(traffic.router)
api_v1_router.include_router(transit.router)
api_v1_router.include_router(shm.router)
api_v1_router.include_router(energy.router)
api_v1_router.include_router(scenarios.router)
api_v1_router.include_router(forecasts.router)
api_v1_router.include_router(recommendations.router)
api_v1_router.include_router(interop.router)
api_v1_router.include_router(datasets.router)
api_v1_router.include_router(evaluation.router)


