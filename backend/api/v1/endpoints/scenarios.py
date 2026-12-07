"""
scenarios.py

API router endpoints for scenario templates, execution, and comparative KPI analysis.
All endpoints strictly tag outputs with SIMULATION provenance and never mutate authoritative current state.
"""

import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

from backend.core.database import get_db_session
from backend.services.scenario_service import scenario_service
from backend.schemas.scenarios import (
    ScenarioTemplateResponse,
    RunScenarioRequest,
    ScenarioRunResponse,
    ProposeAdvisoryRequest,
)

router = APIRouter(prefix="/scenarios", tags=["Scenarios & Simulation"])
service = scenario_service


@router.get("/templates", response_model=List[ScenarioTemplateResponse])
def get_scenario_templates(
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
):
    """Returns approved simulation scenario templates."""
    return service.list_templates(study_area_id=study_area_id)


@router.post("/run", response_model=ScenarioRunResponse)
async def run_scenario(
    request: RunScenarioRequest,
    session: AsyncSession = Depends(get_db_session),
):
    """
    Executes a controlled comparative simulation run (baseline vs. intervention)
    under an identical random seed.
    Outputs are labeled SIMULATION and persisted separately from observed twin state.
    """
    try:
        effective_green_ext = request.greenExtensionSec if request.greenExtensionSec is not None else 0.0
        if request.templateId == "SCEN-TSP-01" and request.maxGreenExtensionSec is not None:
            effective_green_ext = request.maxGreenExtensionSec
        run_record = await service.execute_comparative_run_async(
            intervention_template_id=request.templateId,
            green_extension_sec=effective_green_ext,
            coordination_offset_sec=request.coordinationOffsetSec if request.coordinationOffsetSec is not None else 35.0,
            demand_multiplier=request.demandMultiplier,
            random_seed=request.randomSeed,
            study_area_id=request.studyAreaId,
            max_green_extension_sec=request.maxGreenExtensionSec,
            session=session,
        )
        return run_record
    except Exception as e:
        logger.error("Simulation execution failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="Simulation execution failed.")


@router.get("/runs", response_model=List[ScenarioRunResponse])
async def list_runs(
    limit: int = Query(10, ge=1, le=50),
    study_area_id: Optional[str] = Query(None, description="Optional study area scope filter"),
    session: AsyncSession = Depends(get_db_session),
):
    """Lists recent scenario simulation runs."""
    return await service.list_recent_runs_async(limit=limit, study_area_id=study_area_id, session=session)


@router.get("/runs/{run_id}", response_model=ScenarioRunResponse)
async def get_run_details(
    run_id: str,
    session: AsyncSession = Depends(get_db_session),
):
    """Retrieves metadata and KPIs for a specific scenario run."""
    record = await service.get_run_async(run_id, session=session)
    if not record:
        raise HTTPException(status_code=404, detail=f"Scenario run '{run_id}' not found")
    return record


@router.get("/runs/{run_id}/compare")
async def compare_run_kpis(
    run_id: str,
    session: AsyncSession = Depends(get_db_session),
):
    """Returns side-by-side KPI comparison with delta metrics for a run."""
    record = await service.get_run_async(run_id, session=session)
    if not record:
        raise HTTPException(status_code=404, detail=f"Scenario run '{run_id}' not found")
    return {
        "runId": record["runId"],
        "sourceMode": record["sourceMode"],
        "engineUsed": record.get("engineUsed", "CALIBRATED_KINEMATIC_FALLBACK"),
        "governanceNotice": record["governanceNotice"],
        "baseline": record["baseline"],
        "intervention": record["intervention"],
        "deltas": record["deltas"]
    }


@router.post("/runs/{run_id}/propose-advisory")
async def propose_advisory(
    run_id: str,
    request: ProposeAdvisoryRequest = ProposeAdvisoryRequest(),
    session: AsyncSession = Depends(get_db_session),
):
    """
    Transforms a positive intervention simulation run into a formal AdvisoryRecommendation.
    Advisory requires human authorization outside the platform and produces audit logs.
    """
    try:
        advisory = await service.propose_advisory_from_run_async(
            run_id=run_id,
            reviewer=request.reviewer,
            notes=request.notes or "",
            session=session,
        )
        return advisory
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Scenario run '{run_id}' not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("Failed to propose advisory for run %s: %s", run_id, e, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to propose advisory.")
