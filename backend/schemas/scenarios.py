"""
scenarios.py

Pydantic schemas for simulation scenarios, run requests, and KPI comparison.
"""

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field, model_validator


class ScenarioTemplateResponse(BaseModel):
    id: str
    name: str
    description: str
    category: str
    parametersSchema: Dict[str, Any]
    defaultParameters: Dict[str, Any]


class RunScenarioRequest(BaseModel):
    templateId: str = Field("SCEN-INT-01", description="Intervention template ID to test")
    scenarioTemplateId: Optional[str] = Field(None, description="Alias for templateId per canonical naming")
    studyAreaId: Optional[str] = Field(None, description="Optional study area scope identifier")
    greenExtensionSec: Optional[float] = Field(15.0, ge=5.0, le=25.0, description="Green time extension (seconds)")
    maxGreenExtensionSec: Optional[float] = Field(None, ge=5.0, le=15.0, description="Maximum TSP green extension cap (seconds)")
    coordinationOffsetSec: Optional[float] = Field(35.0, ge=10.0, le=60.0, description="Progression offset between corridor junctions (seconds)")
    demandMultiplier: float = Field(1.0, ge=0.5, le=2.0, description="Corridor traffic demand scaling factor")
    randomSeed: int = Field(42, description="Simulation random seed for reproducibility")

    @model_validator(mode="before")
    @classmethod
    def harmonize_template_id(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if "scenarioTemplateId" in data and data["scenarioTemplateId"]:
                data["templateId"] = data["scenarioTemplateId"]
            elif "templateId" in data and data["templateId"]:
                data["scenarioTemplateId"] = data["templateId"]
            else:
                data["templateId"] = "SCEN-INT-01"
                data["scenarioTemplateId"] = "SCEN-INT-01"
            if "study_area_id" in data and not data.get("studyAreaId"):
                data["studyAreaId"] = data["study_area_id"]
        return data


class ProposeAdvisoryRequest(BaseModel):
    reviewer: str = Field("Municipal Analyst", description="Name or role of reviewer proposing the intervention")
    notes: Optional[str] = Field("", description="Justification and context for the proposed advisory")


class ScenarioKPIs(BaseModel):
    average_travel_time_sec: float
    average_delay_sec: float
    p95_queue_length_meters: float
    throughput_veh_per_hour: float
    car_average_delay_sec: Optional[float] = None
    bus_average_delay_sec: Optional[float] = None
    total_person_delay_hours: Optional[float] = None
    transit_punctuality_score: Optional[float] = None


class ScenarioRunResponse(BaseModel):
    runId: str
    templateId: str
    scenarioTemplateId: Optional[str] = None
    studyAreaId: Optional[str] = None
    name: str
    status: str
    sourceMode: str = "SIMULATION"
    engineUsed: str = Field("CALIBRATED_KINEMATIC_FALLBACK", description="Backend solver engine: SUMO_TRACI or CALIBRATED_KINEMATIC_FALLBACK")
    governanceNotice: str
    randomSeed: int
    networkVersion: str
    demandVersion: str
    executedAt: str
    parameters: Dict[str, Any]
    baseline: Dict[str, Any]
    intervention: Dict[str, Any]
    deltas: Dict[str, Any]
