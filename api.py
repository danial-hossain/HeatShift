"""FastAPI service for live heat, planning, supervisor decisions, and history."""
from __future__ import annotations

import csv
import io
import json
import math
import secrets
import time as clock
from contextlib import asynccontextmanager
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, text
from sqlalchemy.orm import Session

import database
import config
import heat_model
import optimizer
import settings


DATA_DIR = Path(__file__).resolve().parent / "data"


@asynccontextmanager
async def lifespan(app: FastAPI):
    database.init_db()
    if settings.ENABLE_MQTT:
        import mqtt_listener
        mqtt_listener.start_listener()
    try:
        yield
    finally:
        if settings.ENABLE_MQTT:
            import mqtt_listener
            mqtt_listener.stop_listener()


app = FastAPI(title="HeatShift API", version="1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Admin-Key"],
)


class PlanAction(BaseModel):
    plan_id: int


class OverrideRequest(BaseModel):
    plan_id: int
    reason: str = Field(min_length=3, max_length=500)
    assignments: dict[str, str | None]

    @field_validator("reason")
    @classmethod
    def nonblank_reason(cls, value: str) -> str:
        normalized = value.strip()
        if len(normalized) < 3:
            raise ValueError("Reason must contain at least three non-space characters.")
        return normalized


class SimulateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    zone: Literal["sewing", "ironing", "finishing"]
    temp_c: float = Field(alias="temp", ge=-20, le=50)
    humidity_percent: float = Field(alias="hum", ge=5, le=99)


def get_db() -> Session:
    yield from database.get_session()


def require_admin(x_admin_key: str | None = Header(default=None)) -> None:
    configured = settings.ADMIN_KEY
    if not configured:
        raise HTTPException(status_code=503, detail="ADMIN_KEY is not configured.")
    if x_admin_key is None or not secrets.compare_digest(configured, x_admin_key):
        raise HTTPException(status_code=401, detail="Invalid or missing admin key.")


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def _stations_workers() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    stations, workers = optimizer.load_inputs()
    return stations, workers


def _latest_reading(session: Session, zone: str) -> database.SensorReading | None:
    return session.scalar(
        select(database.SensorReading)
        .where(database.SensorReading.zone == zone)
        .order_by(database.SensorReading.recorded_at.desc())
        .limit(1)
    )


def _zone_payloads(session: Session) -> list[dict[str, Any]]:
    stations, _ = _stations_workers()
    zones = ("sewing", "ironing", "finishing")
    now = database.utc_now()
    result = []
    for zone in zones:
        if zone == "ironing":
            reading = _latest_reading(session, zone)
            if reading is None:
                temp = humidity = None
                wbgt = settings.UNKNOWN_ZONE_WBGT_C
                source = "unavailable"
                last_seen = None
                online = False
                stale = True
            else:
                reading_time = _aware(reading.recorded_at)
                stale = (now - reading_time).total_seconds() > settings.SENSOR_STALE_SECONDS
                temp = reading.temp_c
                humidity = reading.humidity_percent
                wbgt = reading.wbgt_c if not stale else settings.UNKNOWN_ZONE_WBGT_C
                source = reading.source
                last_seen = reading_time.isoformat()
                online = not stale
        else:
            temp = settings.SIMULATED_ZONE_TEMPERATURES_C[zone]
            humidity = settings.SIMULATED_RELATIVE_HUMIDITY_PERCENT
            wbgt = heat_model.approx_wbgt(temp, humidity)
            source = "simulated"
            last_seen = None
            online = None
            stale = False
        zone_stations = [station for station in stations if station["zone"] == zone]
        statuses = [
            heat_model.zone_status(wbgt, station["intensity"])
            for station in zone_stations
        ]
        status = "red" if "red" in statuses else "yellow" if "yellow" in statuses else "green"
        result.append({
            "zone": zone,
            "temp_c": temp,
            "humidity_percent": humidity,
            "wbgt_c": round(wbgt, 2),
            "status": status,
            "source": source,
            "simulated": source == "simulated",
            "online": online,
            "stale": stale,
            "last_seen": last_seen,
        })
    return result


def _environment(session: Session) -> tuple[dict[str, float], list[dict[str, Any]]]:
    zones = _zone_payloads(session)
    return {entry["zone"]: entry["wbgt_c"] for entry in zones}, zones


def _load_history(session: Session, workers: list[dict[str, Any]]) -> dict[str, list[float]]:
    result: dict[str, list[float]] = {}
    for worker in workers:
        entries = session.scalars(
            select(database.WorkerExposure)
            .where(database.WorkerExposure.worker_id == worker["id"])
            .order_by(database.WorkerExposure.slot_at.desc())
            .limit(3)
        ).all()
        result[worker["id"]] = [entry.load for entry in reversed(entries)]
    return result


def _empty_history(session: Session, stations: list[dict[str, Any]]) -> dict[str, list[bool]]:
    result = {}
    for station in stations:
        entries = session.scalars(
            select(database.StationSlotHistory)
            .where(database.StationSlotHistory.station_id == station["id"])
            .order_by(database.StationSlotHistory.slot_at.desc())
            .limit(settings.HORIZON_SLOTS - 1)
        ).all()
        result[station["id"]] = [entry.was_empty for entry in reversed(entries)]
    return result


def _previous_assignments(session: Session) -> dict[str, str] | None:
    record = session.scalar(
        select(database.Decision)
        .where(database.Decision.status.in_(("approved", "overridden")))
        .order_by(database.Decision.created_at.desc())
        .limit(1)
    )
    if record is None:
        return None
    plan = json.loads(record.plan_json)
    return {
        item["worker_id"]: item["station_id"]
        for item in plan["slots"][0]["assignments"]
    }


def _sync_first_slot_rationales(
    plan: dict[str, Any],
    workers: list[dict[str, Any]],
    stations: list[dict[str, Any]],
    previous_assignments: dict[str, str] | None,
) -> None:
    shown_assignments = {
        item["worker_id"]: item["station_id"]
        for item in plan["slots"][0]["assignments"]
    }
    previous = previous_assignments or optimizer.fixed_best_assignments(workers, stations)
    changes = []
    for worker in workers:
        worker_id = worker["id"]
        old_station = previous.get(worker_id)
        new_station = shown_assignments.get(worker_id)
        if old_station == new_station:
            continue
        assignment_text = f"assigned to {new_station}" if new_station else "resting"
        changes.append({
            "worker_id": worker_id,
            "from_station": old_station,
            "to_station": new_station,
            "why": (
                f"{worker_id}: {assignment_text}; changed from "
                f"{old_station or 'rest'}."
            ),
        })
    worker_prefixes = tuple(f"{worker['id']}:" for worker in workers)
    other_reasons = [
        reason for reason in plan.get("why", [])
        if not reason.startswith(worker_prefixes)
    ]
    plan["changes"] = changes
    plan["why"] = [change["why"] for change in changes] + other_reasons


def _save_decision(session: Session, plan: dict[str, Any], status: str = "proposed",
                   reason: str | None = None) -> database.Decision:
    record = database.Decision(
        created_at=database.utc_now(),
        status=status,
        plan_json=json.dumps(plan),
        reason=reason,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    plan["plan_id"] = record.id
    record.plan_json = json.dumps(plan)
    session.commit()
    return record


def _record_executed_slot(session: Session, decision: database.Decision,
                          plan: dict[str, Any]) -> None:
    stations, workers = _stations_workers()
    first_slot = plan["slots"][0]
    assigned = {item["worker_id"]: item for item in first_slot["assignments"]}
    slot_time = database.utc_now()
    for worker in workers:
        assignment = assigned.get(worker["id"])
        session.add(database.WorkerExposure(
            worker_id=worker["id"],
            slot_at=slot_time,
            station_id=assignment["station_id"] if assignment else None,
            load=float(assignment["load"]) if assignment else 0.0,
            wbgt_c=float(assignment["wbgt_c"]) if assignment else None,
            decision_id=decision.id,
        ))
    station_assignments = {item["station_id"] for item in first_slot["assignments"]}
    for station in stations:
        session.add(database.StationSlotHistory(
            station_id=station["id"],
            slot_at=slot_time,
            was_empty=station["id"] not in station_assignments,
            decision_id=decision.id,
        ))


def _serialize_decision(record: database.Decision) -> dict[str, Any]:
    return {
        "id": record.id,
        "created_at": _aware(record.created_at).isoformat(),
        "status": record.status,
        "reason": record.reason,
        "plan": json.loads(record.plan_json),
    }


@app.get("/health")
def health(session: Session = Depends(get_db)) -> dict[str, Any]:
    session.execute(text("SELECT 1"))
    reading = _latest_reading(session, "ironing")
    last_seen = _aware(reading.recorded_at).isoformat() if reading else None
    return {
        "status": "ok",
        "database": database.engine.dialect.name,
        "mqtt_connected": _mqtt_connected(),
        "last_reading_time": last_seen,
    }


@app.get("/zones")
def zones(session: Session = Depends(get_db)) -> list[dict[str, Any]]:
    return _zone_payloads(session)


def _rolling_heat_load(
    entries: list[database.WorkerExposure],
    station_by_id: dict[str, dict[str, Any]],
) -> float:
    """Accumulate heat-load points only in CAUTION+ zones and recover on cool rest slots."""
    load = 0.0
    for entry in reversed(entries[:settings.HEAT_WINDOW_SLOTS]):
        if entry.station_id is None:
            load = max(0.0, load - 1.0)
            continue
        station = station_by_id.get(entry.station_id)
        if station is not None and entry.wbgt_c is not None:
            fraction = heat_model.work_fraction(entry.wbgt_c, station["intensity"])
        else:
            fraction = 1.0 if entry.load <= 1.0 + 1e-6 else (1.0 / entry.load)
        if fraction >= 1.0:
            continue
        load += float(entry.load)
    return round(load, 3)


@app.get("/workers")
def workers(session: Session = Depends(get_db)) -> dict[str, Any]:
    station_rows, worker_rows = _stations_workers()
    station_by_id = {station["id"]: station for station in station_rows}
    latest = session.scalar(
        select(database.Decision)
        .order_by(database.Decision.created_at.desc())
        .limit(1)
    )
    latest_slot = (
        json.loads(latest.plan_json).get("slots", [{}])[0]
        if latest is not None
        else {}
    )
    assignments = {
        item["worker_id"]: item["station_id"]
        for item in latest_slot.get("assignments", [])
    }
    resting = set(latest_slot.get("rest", []))
    today = database.utc_now().date()
    output = []
    for index, worker in enumerate(worker_rows, start=1):
        entries = session.scalars(
            select(database.WorkerExposure)
            .where(database.WorkerExposure.worker_id == worker["id"])
            .order_by(database.WorkerExposure.slot_at.desc())
        ).all()
        today_entries = [entry for entry in entries if _aware(entry.slot_at).date() == today]
        current_load = _rolling_heat_load(entries, station_by_id)
        restricted_minutes = sum(
            settings.SLOT_MINUTES
            for entry in today_entries
            if entry.station_id in station_by_id
            and entry.wbgt_c is not None
            and heat_model.work_fraction(
                entry.wbgt_c,
                station_by_id[entry.station_id]["intensity"],
            ) < 1.0
        )
        suffix = worker["id"].rsplit("_", 1)[-1]
        display_number = suffix if suffix.isdigit() else f"{index:02d}"
        current_station = assignments.get(worker["id"])
        output.append({
            **worker,
            "display_name": worker.get("display_name") or f"Sample worker {display_number}",
            "current_station": current_station,
            "current_status": (
                "working" if current_station
                else "resting" if worker["id"] in resting
                else "unknown"
            ),
            "current_heat_load": round(current_load, 3),
            "heat_limit_load": settings.HEAT_LIMIT_LOAD,
            "today_restricted_minutes": restricted_minutes,
            "today_exposure_load": round(sum(entry.load for entry in today_entries), 3),
            "today_rest_minutes": sum(
                settings.SLOT_MINUTES for entry in today_entries if entry.station_id is None
            ),
            "today_work_slots": sum(entry.station_id is not None for entry in today_entries),
            "sample_data": True,
        })
    return {
        "workers": output,
        "source": "sample skills; exposure from approved decisions",
        "display_name_label": "Sample workers",
    }


@app.get("/stations")
def stations() -> dict[str, Any]:
    station_rows, _ = _stations_workers()
    return {"stations": station_rows, "sample_data": True, "rate_unit": "pieces_per_hour"}


@app.get("/method")
def method() -> dict[str, Any]:
    example_temperature = 39.0
    example_humidity = 40.0
    return {
        "wbgt": {
            "formula": "WBGT = 0.7 × Stull wet-bulb estimate + 0.3 × air temperature",
            "wet_bulb_method": "Stull (2011) approximation",
            "weights": {"wet_bulb": config.W_NWB, "air_temperature": config.W_AIR},
            "radiant_or_steam_adjustment": False,
            "explanation": (
                "The estimate uses temperature and relative humidity only. It does not "
                "add a globe-temperature, radiant-heat, or steam adjustment. A WBGT value "
                "of 40°C with no live ironing reading is the configured fail-safe unknown "
                "reading, not a model result for 39°C air and 40% relative humidity."
            ),
            "missing_sensor_wbgt_c": settings.UNKNOWN_ZONE_WBGT_C,
            "example_39c_air_40_percent_rh": {
                "air_temperature_c": example_temperature,
                "relative_humidity_percent": example_humidity,
                "wet_bulb_c": round(
                    heat_model.stull_wet_bulb(example_temperature, example_humidity),
                    2,
                ),
                "wbgt_c": round(
                    heat_model.approx_wbgt(example_temperature, example_humidity),
                    2,
                ),
            },
        },
        "work_rest_table": config.WORK_REST_TABLE,
        "default_relative_humidity_percent": settings.SIMULATED_RELATIVE_HUMIDITY_PERCENT,
        "work_rest_limits_are_placeholders": True,
        "heat_limit_load": settings.HEAT_LIMIT_LOAD,
        "heat_window_slots": settings.HEAT_WINDOW_SLOTS,
        "slot_minutes": settings.SLOT_MINUTES,
    }


@app.get("/readings")
def readings(
    zone: str = Query(default="ironing", pattern="^(sewing|ironing|finishing)$"),
    minutes: int = Query(default=60, ge=1, le=1440),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    start = database.utc_now() - timedelta(minutes=minutes)
    entries = session.scalars(
        select(database.SensorReading)
        .where(
            database.SensorReading.zone == zone,
            database.SensorReading.recorded_at >= start,
        )
        .order_by(database.SensorReading.recorded_at.asc())
    ).all()
    return {
        "zone": zone,
        "minutes": minutes,
        "readings": [
            {
                "temp_c": entry.temp_c,
                "humidity_percent": entry.humidity_percent,
                "wbgt_c": entry.wbgt_c,
                "source": entry.source,
                "recorded_at": _aware(entry.recorded_at).isoformat(),
            }
            for entry in entries
        ],
    }


@app.get("/status")
def status(session: Session = Depends(get_db)) -> dict[str, Any]:
    zones_payload = _zone_payloads(session)
    sensor = next(zone for zone in zones_payload if zone["zone"] == "ironing")
    return {
        "sensor": {
            "zone": "ironing",
            "online": sensor["online"],
            "mqtt_connected": _mqtt_connected(),
            "stale": sensor["stale"],
            "last_seen": sensor["last_seen"],
            "topic": settings.MQTT_TOPIC,
        },
        "zones": zones_payload,
        "database": database.engine.dialect.name,
    }


@app.get("/demo/ironing")
def demo_ironing() -> dict[str, Any]:
    temperature = (
        settings.FAKE_SENSOR_BASE_TEMPERATURE_C
        + settings.FAKE_SENSOR_TEMPERATURE_AMPLITUDE_C
        * math.sin(database.utc_now().timestamp() / settings.FAKE_SENSOR_PERIOD_SECONDS)
    )
    humidity = settings.SIMULATED_RELATIVE_HUMIDITY_PERCENT
    wbgt = heat_model.approx_wbgt(temperature, humidity)
    station_rows, _ = _stations_workers()
    station_statuses = [
        heat_model.zone_status(wbgt, station["intensity"])
        for station in station_rows
        if station["zone"] == "ironing"
    ]
    return {
        "zone": "ironing",
        "temp_c": round(temperature, 2),
        "humidity_percent": humidity,
        "wbgt_c": round(wbgt, 2),
        "status": "red" if "red" in station_statuses else "yellow" if "yellow" in station_statuses else "green",
        "source": "SIMULATED demo",
        "simulated": True,
    }


def _mqtt_connected() -> bool:
    if not settings.ENABLE_MQTT:
        return False
    import mqtt_listener
    return mqtt_listener.is_connected()


@app.post("/plan", dependencies=[Depends(require_admin)])
def create_plan(session: Session = Depends(get_db)) -> dict[str, Any]:
    stations_list, workers_list = _stations_workers()
    zone_wbgt, zone_data = _environment(session)
    previous_assignments = _previous_assignments(session)
    started = clock.perf_counter()
    plan = optimizer.optimize_plan(
        zone_wbgt,
        previous_loads=_load_history(session, workers_list),
        previous_empty_slots=_empty_history(session, stations_list),
        previous_assignments=previous_assignments,
    )
    plan["solver_time_seconds"] = round(clock.perf_counter() - started, 3)
    plan["zone_data"] = zone_data
    _sync_first_slot_rationales(
        plan,
        workers_list,
        stations_list,
        previous_assignments,
    )
    record = _save_decision(session, plan)
    return {"plan_id": record.id, **plan}


@app.post("/approve", dependencies=[Depends(require_admin)])
def approve(body: PlanAction, session: Session = Depends(get_db)) -> dict[str, Any]:
    record = session.get(database.Decision, body.plan_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Plan not found.")
    if record.status != "proposed":
        raise HTTPException(status_code=409, detail=f"Plan is already {record.status}.")
    plan = json.loads(record.plan_json)
    record.status = "approved"
    record.reason = "Supervisor approved the proposed plan."
    _record_executed_slot(session, record, plan)
    session.commit()
    return {"plan_id": record.id, "status": record.status, "reason": record.reason}


@app.post("/override", dependencies=[Depends(require_admin)])
def override(body: OverrideRequest, session: Session = Depends(get_db)) -> dict[str, Any]:
    record = session.get(database.Decision, body.plan_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Plan not found.")
    if record.status != "proposed":
        raise HTTPException(status_code=409, detail=f"Plan is already {record.status}.")

    plan = json.loads(record.plan_json)
    station_rows, worker_rows = _stations_workers()
    station_by_id = {station["id"]: station for station in station_rows}
    worker_by_id = {worker["id"]: worker for worker in worker_rows}
    zone_wbgt = {item["zone"]: float(item["wbgt_c"]) for item in plan["zone_data"]}
    history = _load_history(session, worker_rows)
    current = {
        item["station_id"]: item
        for item in plan["slots"][0]["assignments"]
    }
    for station_id, worker_id in body.assignments.items():
        if station_id not in station_by_id:
            raise HTTPException(status_code=422, detail=f"Unknown station: {station_id}.")
        current.pop(station_id, None)
        if worker_id is None:
            continue
        if worker_id not in worker_by_id:
            raise HTTPException(status_code=422, detail=f"Unknown worker: {worker_id}.")
        station = station_by_id[station_id]
        worker = worker_by_id[worker_id]
        skill = float(worker["skills"].get(station_id, 0))
        if skill <= 0:
            raise HTTPException(status_code=422, detail=f"{worker_id} has no skill at {station_id}.")
        fraction = heat_model.work_fraction(zone_wbgt[station["zone"]], station["intensity"])
        if fraction <= 0:
            raise HTTPException(status_code=422, detail=f"{station_id} is stopped at this WBGT.")
        if sum(history[worker_id][-3:]) + 1 / fraction > settings.HEAT_LIMIT_LOAD + 1e-9:
            raise HTTPException(status_code=422, detail=f"{worker_id} would exceed the heat limit.")
        current[station_id] = {
            "worker_id": worker_id,
            "station_id": station_id,
            "skill": skill,
            "wbgt_c": zone_wbgt[station["zone"]],
            "work_fraction": fraction,
            "load": 1 / fraction,
            "output_pieces": float(station["rate"]) * skill * settings.SLOT_MINUTES / 60,
        }

    assigned_workers = [item["worker_id"] for item in current.values()]
    if len(assigned_workers) != len(set(assigned_workers)):
        raise HTTPException(status_code=422, detail="A worker cannot cover multiple stations.")
    for item in current.values():
        worker_id = item["worker_id"]
        if sum(history[worker_id][-3:]) + item["load"] > settings.HEAT_LIMIT_LOAD + 1e-9:
            raise HTTPException(status_code=422, detail=f"{worker_id} would exceed the heat limit.")

    old_by_worker = {
        item["worker_id"]: item["station_id"]
        for item in plan["slots"][0]["assignments"]
    }
    previous_empty = _empty_history(session, station_rows)
    plan["slots"][0]["assignments"] = list(current.values())
    plan["slots"][0]["rest"] = [
        worker["id"] for worker in worker_rows if worker["id"] not in set(assigned_workers)
    ]
    plan["rest"] = [
        {"worker_id": worker_id, "slot": slot_index}
        for slot_index, slot in enumerate(plan["slots"])
        for worker_id in slot["rest"]
    ]
    changes = []
    new_by_worker = {item["worker_id"]: item["station_id"] for item in current.values()}
    for worker in worker_rows:
        worker_id = worker["id"]
        old, new = old_by_worker.get(worker_id), new_by_worker.get(worker_id)
        if old != new:
            if new is not None:
                assignment = current[new]
                why = (
                    f"{worker_id}: supervisor override {old or 'rest'} → {new}; "
                    f"skill {assignment['skill']:.2f}, WBGT {assignment['wbgt_c']:.1f}°C, "
                    f"work fraction {assignment['work_fraction']:.2f}, "
                    f"load {assignment['load']:.2f}; {body.reason}"
                )
            else:
                why = f"{worker_id}: supervisor override {old or 'rest'} → rest; {body.reason}"
            changes.append({
                "worker_id": worker_id,
                "from_station": old,
                "to_station": new,
                "why": why,
            })
    plan["changes"] = changes
    plan["why"] = [change["why"] for change in changes]
    plan["station_output"] = {
        station_id: round(sum(
            float(item["output_pieces"])
            for slot in plan["slots"]
            for item in slot["assignments"]
            if item["station_id"] == station_id
        ), 3)
        for station_id in plan["station_output"]
    }
    plan["min_station_output_pieces"] = min(plan["station_output"].values(), default=0.0)
    plan["excess_exposure"] = optimizer.exposure_summary(
        [worker["id"] for worker in worker_rows],
        plan["slots"],
        history,
    )
    plan["buffer_excess"] = {
        station["id"]: max(
            0,
            sum(previous_empty[station["id"]])
            + len(plan["slots"])
            - sum(
                station["id"] in {
                    item["station_id"] for item in slot["assignments"]
                }
                for slot in plan["slots"]
            )
            - settings.WIP_EMPTY_ALLOWANCE,
        )
        for station in station_rows
    }
    plan["solver_status"] = "supervisor_override"
    plan["objective"] = None
    record.status = "overridden"
    record.reason = body.reason
    record.plan_json = json.dumps(plan)
    _record_executed_slot(session, record, plan)
    session.commit()
    return {"plan_id": record.id, "status": record.status, "reason": record.reason, "changes": changes}


@app.post("/simulate")
def simulate(body: SimulateRequest, session: Session = Depends(get_db)) -> dict[str, Any]:
    station_rows, worker_rows = _stations_workers()
    zone_wbgt, zone_data = _environment(session)
    simulated_wbgt = heat_model.approx_wbgt(body.temp_c, body.humidity_percent)
    zone_wbgt[body.zone] = simulated_wbgt
    previous_assignments = _previous_assignments(session)
    for zone in zone_data:
        if zone["zone"] == body.zone:
            zone.update({
                "temp_c": body.temp_c,
                "humidity_percent": body.humidity_percent,
                "wbgt_c": round(simulated_wbgt, 2),
                "source": "what-if input",
                "simulated": True,
                "online": None,
                "stale": False,
            })
    started = clock.perf_counter()
    plan = optimizer.optimize_plan(
        zone_wbgt,
        previous_loads=_load_history(session, worker_rows),
        previous_empty_slots=_empty_history(session, station_rows),
        previous_assignments=previous_assignments,
    )
    plan["solver_time_seconds"] = round(clock.perf_counter() - started, 3)
    plan["zone_data"] = zone_data
    plan["simulation_only"] = True
    _sync_first_slot_rationales(
        plan,
        worker_rows,
        station_rows,
        previous_assignments,
    )
    return plan


@app.get("/log")
def log(
    start: datetime | None = Query(default=None),
    end: datetime | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    session: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    query = select(database.Decision).order_by(database.Decision.created_at.desc())
    if start:
        query = query.where(database.Decision.created_at >= start)
    if end:
        query = query.where(database.Decision.created_at <= end)
    if status_filter:
        query = query.where(database.Decision.status == status_filter)
    return [_serialize_decision(record) for record in session.scalars(query.limit(500)).all()]


@app.get("/metrics")
def metrics() -> dict[str, Any]:
    path = Path(__file__).resolve().parent / "results" / "results.csv"
    tradeoff_path = Path(__file__).resolve().parent / "results" / "tradeoff.csv"
    sensitivity_path = Path(__file__).resolve().parent / "results" / "sensitivity.csv"
    if not path.exists():
        results = []
    else:
        with path.open(newline="", encoding="utf-8") as file:
            results = list(csv.DictReader(file))
    if not tradeoff_path.exists():
        tradeoff = []
    else:
        with tradeoff_path.open(newline="", encoding="utf-8") as file:
            tradeoff = list(csv.DictReader(file))
    if not sensitivity_path.exists():
        sensitivity = []
    else:
        with sensitivity_path.open(newline="", encoding="utf-8") as file:
            sensitivity = list(csv.DictReader(file))
    return {
        "available": bool(results),
        "simulated": True,
        "label": "Simulated from sample inputs; work/rest limits are placeholders",
        "results": results,
        "tradeoff": tradeoff,
        "sensitivity": sensitivity,
    }
