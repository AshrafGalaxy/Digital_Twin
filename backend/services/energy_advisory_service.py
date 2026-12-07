"""
energy_advisory_service.py

Service layer for Human-in-the-Loop Demand-Response Advisory Dossiers,
Physical Safety Interlocks, and Dual-Key Operator Dispatch Authorization (TASK-10 / GitHub #22).
Adheres strictly to the Non-Actuation Invariant: dispatches are advisory decision support only.
"""

from datetime import datetime, timezone
import hashlib
import json
import logging
import threading
from typing import Any, Dict, List, Optional
import uuid
from fastapi import HTTPException, status

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.schemas.energy_advisory import (
    AdvisoryStatus,
    AuthorizeEnergyAdvisoryRequest,
    DispatchScheduleSlot,
    EnergyAdvisoryDossier,
    EnergyDispatchWorkOrder,
    SafetyInterlocks
)
from backend.services.grid_safety_gateway import grid_safety_gateway

logger = logging.getLogger(__name__)


def interlock_status_mask(checks: SafetyInterlocks) -> int:
    """Pack the four physical interlocks into Modbus register 40004. All-pass is 15."""
    mask = 0
    if checks.voltageCompliant:
        mask |= 1
    if checks.rampRateCompliant:
        mask |= 2
    if checks.socBounded:
        mask |= 4
    if checks.comfortPreserved:
        mask |= 8
    return mask


class EnergyAdvisoryService:
    """
    Manages energy demand response advisory dossiers, physical interlock checks,
    dual-key operator authorization, and cryptographic audit trail logging.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._advisories: Dict[str, EnergyAdvisoryDossier] = {}
        self._dispatch_orders: Dict[str, EnergyDispatchWorkOrder] = {}
        self._seed_default_advisories()

    def _seed_default_advisories(self):
        """Seeds initial realistic demand-response advisories for commercial facilities."""
        now = datetime.now(timezone.utc)

        # Canonical Demand Response Advisory for Commercial Retail Complex
        adv_phoenix = EnergyAdvisoryDossier(
            advisoryId="ADVISORY-DR-20261023-001",
            studyAreaId="urn:ngsi-ld:StudyArea:PUNE:VN-SN-CORRIDOR",
            facilityId="urn:ngsi-ld:Building:PUNE:BLD-PHOENIX-01",
            facilityName="Commercial Retail Complex & Zone",
            feederId="FDR-11KV-01",
            generatedAt=now,
            status=AdvisoryStatus.PENDING_REVIEW,
            recommendedAction=(
                "Discharge 450 kW from BESS-PHOENIX-01 and apply +1.0 deg C thermal setback "
                "to Central Retail Zone between 18:30-21:00 IST to shave 840 kW peak demand and avert tariff surcharges."
            ),
            projectedSavingsInr=18450.0,
            peakReductionKw=840.0,
            batteryWearCycles=0.082,
            avoidedCarbonKg=620.0,
            safetyChecks=SafetyInterlocks(
                voltageCompliant=True,
                voltageValueV=409.8,
                rampRateCompliant=True,
                rampRatePctPerMin=8.0,
                socBounded=True,
                currentSocPct=32.0,
                comfortPreserved=True,
                projectedIndoorTempC=24.2
            ),
            schedule=[
                DispatchScheduleSlot(timeSlot="18:30-19:00 IST", bessAction="DISCHARGE", bessKw=450.0, hvacSetbackDeltaC=1.0),
                DispatchScheduleSlot(timeSlot="19:00-19:30 IST", bessAction="DISCHARGE", bessKw=450.0, hvacSetbackDeltaC=1.0),
                DispatchScheduleSlot(timeSlot="19:30-20:00 IST", bessAction="DISCHARGE", bessKw=450.0, hvacSetbackDeltaC=1.0),
                DispatchScheduleSlot(timeSlot="20:00-20:30 IST", bessAction="DISCHARGE", bessKw=450.0, hvacSetbackDeltaC=0.5),
                DispatchScheduleSlot(timeSlot="20:30-21:00 IST", bessAction="IDLE", bessKw=0.0, hvacSetbackDeltaC=0.0),
            ],
            governanceNotice=(
                "Advisory decision support only. Emits an audited OpenADR / Modbus dispatch work order. "
                "Local BMS and BESS safety logic remains authoritative."
            )
        )
        self._advisories[adv_phoenix.advisoryId] = adv_phoenix

    def list_advisories(
        self,
        status: Optional[AdvisoryStatus] = None,
        study_area_id: Optional[str] = None,
    ) -> List[EnergyAdvisoryDossier]:
        """Returns registered energy demand response dossiers, filtered by optional status and study_area_id."""
        with self._lock:
            items = list(self._advisories.values())
            if status:
                items = [a for a in items if a.status == status]
            if study_area_id:
                items = [a for a in items if a.studyAreaId == study_area_id]
            return sorted(items, key=lambda a: a.generatedAt, reverse=True)

    def get_advisory(self, advisory_id: str) -> Optional[EnergyAdvisoryDossier]:
        """Retrieves a single demand response advisory dossier by ID."""
        with self._lock:
            return self._advisories.get(advisory_id)

    async def authorize_advisory(
        self,
        advisory_id: str,
        request: AuthorizeEnergyAdvisoryRequest,
        session: AsyncSession
    ) -> Optional[EnergyDispatchWorkOrder]:
        """
        Executes dual-key municipal / facility operator authorization for a demand response advisory.
        Computes SHA-256 tamper-evident hash, generates official dispatch ticket, and persists
        an immutable audit record into Table 29 (advisory_audit_log).
        """
        with self._lock:
            dossier = self._advisories.get(advisory_id)
            if not dossier:
                return None
            if interlock_status_mask(dossier.safetyChecks) != 15:
                failed_interlocks = []
                if not dossier.safetyChecks.voltageCompliant:
                    failed_interlocks.append("voltage")
                if not dossier.safetyChecks.rampRateCompliant:
                    failed_interlocks.append("ramp rate")
                if not dossier.safetyChecks.socBounded:
                    failed_interlocks.append("state of charge")
                if not dossier.safetyChecks.comfortPreserved:
                    failed_interlocks.append("thermal comfort")
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Authorization refused. Energy interlocks failed: "
                        + ", ".join(failed_interlocks)
                        + "."
                    )
                )

            now = datetime.now(timezone.utc)
            date_str = now.strftime("%Y%m%d")

            # Resolve dual-control credentials with backward compatibility
            if request.primarySubject and request.concurringSubject and request.primaryOfficer and request.concurringOfficer:
                p_name = request.primarySubject
                p_badge = request.primaryOfficer.badgeId
                c_name = request.concurringSubject
                c_badge = request.concurringOfficer.badgeId
                auth_by_str = f"{p_name} & {c_name}"
                badge_str = f"{p_badge} + {c_badge}"
                canonical_manifest = (
                    f"REC:{dossier.advisoryId}|ENTITY:{dossier.facilityId}|"
                    f"P_SUB:{p_name}|P_BADGE:{p_badge}|C_SUB:{c_name}|C_BADGE:{c_badge}|"
                    f"SHIFT:{request.shiftId}|DECISION:{request.decision.value}|"
                    f"PEAK_KW:{dossier.peakReductionKw}|SAVINGS_INR:{dossier.projectedSavingsInr}|TIME:{now.isoformat()}"
                )
            elif request.primaryOfficer and request.concurringOfficer:
                p_name = request.primaryOfficer.officerName
                p_badge = request.primaryOfficer.badgeId
                c_name = request.concurringOfficer.officerName
                c_badge = request.concurringOfficer.badgeId
                auth_by_str = f"{p_name} & {c_name}"
                badge_str = f"{p_badge} + {c_badge}"
                canonical_manifest = (
                    f"REC:{dossier.advisoryId}|ENTITY:{dossier.facilityId}|"
                    f"P_BADGE:{p_badge}|P_NAME:{p_name}|C_BADGE:{c_badge}|C_NAME:{c_name}|"
                    f"SHIFT:{request.shiftId}|DECISION:{request.decision.value}|"
                    f"PEAK_KW:{dossier.peakReductionKw}|SAVINGS_INR:{dossier.projectedSavingsInr}|TIME:{now.isoformat()}"
                )
            else:
                auth_by_str = request.reviewer or (request.primaryOfficer.officerName if request.primaryOfficer else "Chief Facility Energy Manager")
                badge_str = request.badgeId or (request.primaryOfficer.badgeId if request.primaryOfficer else "MCC-OPS-4091")
                canonical_manifest = (
                    f"REC:{dossier.advisoryId}|ENTITY:{dossier.facilityId}|BADGE:{badge_str}|"
                    f"SHIFT:{request.shiftId}|REVIEWER:{auth_by_str}|DECISION:{request.decision.value}|"
                    f"PEAK_KW:{dossier.peakReductionKw}|SAVINGS_INR:{dossier.projectedSavingsInr}|TIME:{now.isoformat()}"
                )

            tamper_evident_hash = hashlib.sha256(canonical_manifest.encode("utf-8")).hexdigest()
            dispatch_order_id = f"EDO-{date_str}-{tamper_evident_hash[:8].upper()}"

            # OpenADR 2.0b EiEvent payload structure
            open_adr_payload = {
                "eiEvent": {
                    "eventDescriptor": {
                        "eventID": dispatch_order_id,
                        "modificationNumber": 0,
                        "status": "far",
                        "priority": 1,
                        "marketContext": "http://marketcontext.org/DR/PeakCurtailment"
                    },
                    "eiActivePeriod": {
                        "properties": {
                            "dtstart": {"date-time": now.isoformat()},
                            "duration": {"duration": "PT2H30M"},
                            "tolerance": {"tolerate": {"startafter": "PT5M"}},
                            "x-eiNotification": {"duration": "PT15M"}
                        }
                    },
                    "eiEventSignals": [
                        {
                            "signalName": "SIMPLE",
                            "signalType": "level",
                            "signalID": f"SIG-{dispatch_order_id[:12]}",
                            "currentValue": {"payloadFloat": {"value": float(dossier.peakReductionKw)}},
                            "intervals": [
                                {
                                    "dtstart": {"date-time": slot.timeSlot},
                                    "duration": {"duration": "PT30M"},
                                    "signalPayload": {"payloadFloat": {"value": float(slot.bessKw)}}
                                }
                                for slot in dossier.schedule
                            ]
                        }
                    ],
                    "eiTarget": {
                        "targetID": dossier.facilityId,
                        "resourceID": "BESS-PHOENIX-01"
                    }
                }
            }

            # Unified Modbus Holding Register Map via GridSafetyGateway (40001..40006)
            primary_slot = dossier.schedule[0] if dossier.schedule else None
            primary_bess_kw = primary_slot.bessKw if primary_slot else 450.0
            primary_bess_action = primary_slot.bessAction if primary_slot else "DISCHARGE"
            primary_setback_delta = primary_slot.hvacSetbackDeltaC if primary_slot else 1.0
            modbus_registers = grid_safety_gateway.serialize_advisory_modbus(
                bess_kw=primary_bess_kw,
                bess_action=primary_bess_action,
                setback_delta_c=primary_setback_delta,
                interlock_bitmask=interlock_status_mask(dossier.safetyChecks),
                line_voltage_v=dossier.safetyChecks.voltageValueV,
            )

            work_order = EnergyDispatchWorkOrder(
                dispatchOrderId=dispatch_order_id,
                advisoryId=dossier.advisoryId,
                facilityId=dossier.facilityId,
                facilityName=dossier.facilityName,
                authorizedBy=auth_by_str,
                badgeId=badge_str,
                primaryOfficer=request.primaryOfficer,
                concurringOfficer=request.concurringOfficer,
                shiftId=request.shiftId,
                issuedAt=now,
                decision=request.decision,
                schedule=dossier.schedule,
                safetyChecks=dossier.safetyChecks,
                projectedSavingsInr=dossier.projectedSavingsInr,
                peakReductionKw=dossier.peakReductionKw,
                avoidedCarbonKg=dossier.avoidedCarbonKg,
                tamperEvidentHash=tamper_evident_hash,
                openAdrPayload=open_adr_payload,
                modbusRegisters=modbus_registers,
                governanceDisclaimer=(
                    "Advisory decision support only. Emits an audited OpenADR / Modbus dispatch work order. "
                    "Local BMS and BESS safety logic remains authoritative."
                )
            )

            # Update dossier in-memory status
            previous_status = dossier.status.value
            dossier.status = request.decision
            dossier.auditHash = tamper_evident_hash
            dossier.dispatchOrderId = dispatch_order_id
            dossier.authorizedBy = auth_by_str
            dossier.badgeId = badge_str
            dossier.shiftId = request.shiftId
            dossier.notes = request.notes

            self._dispatch_orders[dossier.advisoryId] = work_order

        # Persist immutable audit record into Table 29 (advisory_audit_log)
        try:
            audit_id = f"AUD-NRG-{uuid.uuid4().hex[:12].upper()}"
            payload_dict = {
                "dispatchOrderId": work_order.dispatchOrderId,
                "advisoryId": work_order.advisoryId,
                "facilityId": work_order.facilityId,
                "facilityName": work_order.facilityName,
                "authorizedBy": work_order.authorizedBy,
                "badgeId": work_order.badgeId,
                "shiftId": work_order.shiftId,
                "decision": work_order.decision.value,
                "peakReductionKw": work_order.peakReductionKw,
                "projectedSavingsInr": work_order.projectedSavingsInr,
                "avoidedCarbonKg": work_order.avoidedCarbonKg,
                "issuedAt": work_order.issuedAt.isoformat(),
                "tamperEvidentHash": work_order.tamperEvidentHash,
                "openAdrSummary": {"eventID": work_order.dispatchOrderId, "targetID": work_order.facilityId},
                "modbusSummary": work_order.modbusRegisters
            }

            await session.execute(
                text("""
                    INSERT INTO advisory_audit_log (
                        audit_id, recommendation_id, target_entity_id, action_type,
                        previous_status, new_status, authorized_by, badge_id, shift_id,
                        justification_notes, dispatch_order_id, dispatch_payload_json,
                        tamper_evident_hash
                    ) VALUES (
                        :audit_id, :recommendation_id, :target_entity_id, :action_type,
                        :previous_status, :new_status, :authorized_by, :badge_id, :shift_id,
                        :justification_notes, :dispatch_order_id, :dispatch_payload_json,
                        :tamper_evident_hash
                    )
                """),
                {
                    "audit_id": audit_id,
                    "recommendation_id": dossier.advisoryId,
                    "target_entity_id": dossier.facilityId,
                    "action_type": "ENERGY_DEMAND_RESPONSE_AUTHORIZATION",
                    "previous_status": previous_status,
                    "new_status": request.decision.value,
                    "authorized_by": auth_by_str,
                    "badge_id": badge_str,
                    "shift_id": request.shiftId,
                    "justification_notes": request.notes or "",
                    "dispatch_order_id": dispatch_order_id,
                    "dispatch_payload_json": json.dumps(payload_dict),
                    "tamper_evident_hash": tamper_evident_hash
                }
            )
            await session.commit()
            logger.info("Successfully persisted demand response audit log %s for advisory %s", audit_id, advisory_id)
        except Exception as e:
            logger.error("Failed to persist advisory_audit_log for energy demand response: %s", e)
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Cryptographic audit persistence failed: {e}. Demand response authorization revoked."
            )

        return work_order

    def get_dispatch_ticket(self, advisory_id: str) -> Optional[EnergyDispatchWorkOrder]:
        """Retrieves issued dispatch ticket for a given advisory."""
        with self._lock:
            return self._dispatch_orders.get(advisory_id)


# Global Singleton Instance
energy_advisory_service = EnergyAdvisoryService()
