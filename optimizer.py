"""Heat-aware 8-slot line optimizer using OR-Tools CP-SAT."""
from __future__ import annotations

import json
import math
from decimal import Decimal
from pathlib import Path
from typing import Any

from ortools.sat.python import cp_model

import config
import heat_model
import settings

DATA_DIR = Path(__file__).resolve().parent / "data"


def load_inputs(
    workers_path: str | Path | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    stations_data = json.loads((DATA_DIR / "stations.json").read_text(encoding="utf-8"))
    worker_file = Path(workers_path) if workers_path else DATA_DIR / "workers.json"
    workers_data = json.loads(worker_file.read_text(encoding="utf-8"))
    return stations_data["stations"], workers_data["workers"]


def max_possible_output_pieces(stations: list[dict[str, Any]] | None = None) -> float:
    stations = stations or load_inputs()[0]
    return sum(float(station["rate"]) * settings.SLOT_MINUTES / 60 * settings.HORIZON_SLOTS
               for station in stations)


def heat_penalty_dominates_output(stations: list[dict[str, Any]] | None = None) -> bool:
    return settings.HEAT_PENALTY_PER_UNIT > max_possible_output_pieces(stations)


def _output_units(rate: float, skill: float) -> int:
    return int(Decimal(str(rate * skill * settings.SLOT_MINUTES / 60 * settings.OUTPUT_SCALE))
               .to_integral_value())


def _load_units(fraction: float) -> int:
    return math.ceil(settings.HEAT_LOAD_SCALE / fraction - 1e-10)


def _history_units(value: float) -> int:
    return math.ceil(float(value) * settings.HEAT_LOAD_SCALE - 1e-10)


def fixed_best_assignments(
    workers: list[dict[str, Any]] | None = None,
    stations: list[dict[str, Any]] | None = None,
) -> dict[str, str]:
    """Return one unique best-skill worker per station, as a worker-to-station map."""
    if workers is None or stations is None:
        loaded_stations, loaded_workers = load_inputs()
        stations = stations or loaded_stations
        workers = workers or loaded_workers
    order = sorted(
        stations,
        key=lambda st: max((w["skills"].get(st["id"], 0) for w in workers), default=0),
        reverse=True,
    )
    remaining = set(w["id"] for w in workers)
    assignment: dict[str, str] = {}
    for station in order:
        candidates = [
            worker for worker in workers
            if worker["id"] in remaining and worker["skills"].get(station["id"], 0) > 0
        ]
        if candidates:
            worker = max(candidates, key=lambda w: w["skills"][station["id"]])
            assignment[worker["id"]] = station["id"]
            remaining.remove(worker["id"])
    return assignment


def _add_stability_constraints(
    model: cp_model.CpModel,
    x: dict[tuple[str, str, int], cp_model.IntVar],
    workers: list[dict[str, Any]],
    stations: list[dict[str, Any]],
    slot_count: int,
    previous_assignments: dict[str, str] | None,
) -> list[cp_model.IntVar]:
    """Hint the baseline schedule and count assignment changes, including rest."""
    initial_assignments = (
        previous_assignments
        if previous_assignments is not None
        else fixed_best_assignments(workers, stations)
    )
    rests: dict[tuple[str, int], cp_model.IntVar] = {}
    changes = []

    for worker in workers:
        worker_id = worker["id"]
        expected_station = initial_assignments.get(worker_id)
        for slot in range(slot_count):
            assigned = [
                x[(worker_id, station["id"], slot)]
                for station in stations
                if (worker_id, station["id"], slot) in x
            ]
            rest = model.NewBoolVar(f"rest_{worker_id}_{slot}")
            rests[(worker_id, slot)] = rest
            model.Add(sum(assigned) + rest == 1)

            expected_is_available = (
                expected_station is not None
                and (worker_id, expected_station, slot) in x
            )
            model.AddHint(rest, int(not expected_is_available))
            for station in stations:
                variable = x.get((worker_id, station["id"], slot))
                if variable is not None:
                    model.AddHint(
                        variable, int(station["id"] == expected_station)
                    )

        first_change = model.NewBoolVar(f"change_{worker_id}_initial")
        previous_variable = (
            x.get((worker_id, expected_station, 0))
            if expected_station is not None
            else None
        )
        if expected_station is None:
            model.Add(first_change >= 1 - rests[(worker_id, 0)])
        elif previous_variable is None:
            model.Add(first_change == 1)
        else:
            model.Add(first_change >= 1 - previous_variable)
        changes.append(first_change)

        for slot in range(1, slot_count):
            change = model.NewBoolVar(f"change_{worker_id}_{slot}")
            for station in stations:
                station_id = station["id"]
                previous = x.get((worker_id, station_id, slot - 1), 0)
                current = x.get((worker_id, station_id, slot), 0)
                model.Add(change >= previous - current)
                model.Add(change >= current - previous)
            previous_rest = rests[(worker_id, slot - 1)]
            current_rest = rests[(worker_id, slot)]
            model.Add(change >= previous_rest - current_rest)
            model.Add(change >= current_rest - previous_rest)
            changes.append(change)

    return changes


def _normalize_empty_history(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, (list, tuple)):
        return sum(bool(item) for item in value)
    return max(0, int(value))


def _rolling_exposure(
    worker_id: str,
    slot_loads: list[float],
    previous_loads: dict[str, list[float]],
) -> dict[str, Any]:
    history = [float(x) for x in previous_loads.get(worker_id, [])][-3:]
    windows = []
    for slot in range(len(slot_loads)):
        needed_history = max(0, settings.HEAT_WINDOW_SLOTS - 1 - slot)
        prefix = history[-needed_history:] if needed_history else []
        start = max(0, slot - settings.HEAT_WINDOW_SLOTS + 1)
        window_load = sum(prefix) + sum(slot_loads[start:slot + 1])
        windows.append(window_load)
    return {
        "max_window_load": max(windows, default=sum(history)),
        "excess_load": sum(max(0.0, value - settings.HEAT_LIMIT_LOAD) for value in windows),
        "excess_windows": sum(value > settings.HEAT_LIMIT_LOAD + 1e-9 for value in windows),
    }


def exposure_summary(
    worker_ids: list[str],
    slots: list[dict[str, Any]],
    previous_loads: dict[str, list[float]] | None = None,
) -> dict[str, dict[str, Any]]:
    previous_loads = previous_loads or {}
    loads = {worker_id: [0.0] * len(slots) for worker_id in worker_ids}
    for slot_index, slot in enumerate(slots):
        for assignment in slot["assignments"]:
            loads[assignment["worker_id"]][slot_index] = float(assignment["load"])
    return {
        worker_id: _rolling_exposure(worker_id, worker_loads, previous_loads)
        for worker_id, worker_loads in loads.items()
    }


def _fallback_plan(
    stations: list[dict[str, Any]],
    workers: list[dict[str, Any]],
    zone_wbgt: dict[str, float],
    fractions: dict[str, float],
    previous_loads: dict[str, list[float]],
    previous_empty_slots: dict[str, Any],
    current_plan: dict[str, str] | None,
    reason: str,
) -> dict[str, Any]:
    slot_loads = {worker["id"]: [0.0] * settings.HORIZON_SLOTS for worker in workers}
    slots = []
    rest = []
    for slot in range(settings.HORIZON_SLOTS):
        resting = []
        for worker in workers:
            resting.append(worker["id"])
            rest.append({
                "worker_id": worker["id"],
                "slot": slot,
                "reason": "Safe fallback: no work is assigned.",
            })
        slots.append({"slot": slot, "assignments": [], "rest": resting})
    station_output = {station["id"]: 0.0 for station in stations if fractions[station["id"]] > 0}
    exposure = exposure_summary(
        [worker["id"] for worker in workers], slots, previous_loads
    )
    buffer_excess = {
        station["id"]: max(
            0,
            _normalize_empty_history(previous_empty_slots.get(station["id"]))
            + settings.HORIZON_SLOTS - settings.WIP_EMPTY_ALLOWANCE,
        )
        for station in stations
    }
    baseline = current_plan if current_plan is not None else fixed_best_assignments(workers, stations)
    changes = []
    for worker in workers:
        old_station = baseline.get(worker["id"])
        if old_station:
            changes.append({
                "worker_id": worker["id"],
                "from_station": old_station,
                "to_station": None,
                "why": f"{worker['id']} rests in the safe fallback after {reason}.",
            })
    return {
        "solver_status": "fallback",
        "slots": slots,
        "rest": rest,
        "station_output": station_output,
        "min_station_output_pieces": 0.0,
        "excess_exposure": exposure,
        "buffer_excess": buffer_excess,
        "stopped_stations": [
            {"station_id": station["id"], "zone": station["zone"], "wbgt_c": zone_wbgt[station["zone"]]}
            for station in stations if fractions[station["id"]] == 0
        ],
        "changes": changes,
        "why": [item["why"] for item in changes],
        "objective": None,
    }


def optimize_plan(
    zone_wbgt: dict[str, float],
    previous_loads: dict[str, list[float]] | None = None,
    previous_empty_slots: dict[str, Any] | None = None,
    previous_assignments: dict[str, str] | None = None,
    time_limit_seconds: float | None = None,
    min_throughput_ratio: float | None = None,
    stations: list[dict[str, Any]] | None = None,
    workers: list[dict[str, Any]] | None = None,
    max_restricted_heat_worker_minutes: int | None = None,
) -> dict[str, Any]:
    """Optimize a two-hour plan; `previous_loads` is chronological and up to three slots per worker."""
    if stations is None or workers is None:
        loaded_stations, loaded_workers = load_inputs()
        stations = stations or loaded_stations
        workers = workers or loaded_workers
    previous_loads = previous_loads or {}
    previous_empty_slots = previous_empty_slots or {}
    throughput_ratio = (
        settings.MIN_THROUGHPUT_RATIO
        if min_throughput_ratio is None
        else float(min_throughput_ratio)
    )
    if not 0 <= throughput_ratio <= 1:
        raise ValueError("min_throughput_ratio must be between 0 and 1.")
    if (
        max_restricted_heat_worker_minutes is not None
        and max_restricted_heat_worker_minutes < 0
    ):
        raise ValueError("max_restricted_heat_worker_minutes must be nonnegative.")
    wbgt_values = {str(zone): float(value) for zone, value in zone_wbgt.items()}
    for station in stations:
        if station["zone"] not in wbgt_values:
            raise ValueError(f"Missing WBGT for zone {station['zone']!r}")

    fractions = {
        station["id"]: heat_model.work_fraction(
            wbgt_values[station["zone"]], station["intensity"]
        )
        for station in stations
    }
    active_stations = [station for station in stations if fractions[station["id"]] > 0]
    baseline_assignment = fixed_best_assignments(workers, stations)
    workers_by_id = {worker["id"]: worker for worker in workers}
    baseline_worker_by_station = {
        station_id: worker_id for worker_id, station_id in baseline_assignment.items()
    }
    baseline_rate_by_station = {
        station["id"]: (
            float(station["rate"])
            * float(workers_by_id[baseline_worker_by_station[station["id"]]]["skills"].get(station["id"], 0))
            if station["id"] in baseline_worker_by_station
            else 0.0
        )
        for station in stations
    }
    baseline_stations = [
        station for station in stations
        if baseline_rate_by_station[station["id"]] > 0
    ]
    baseline_bottleneck_station = min(
        baseline_stations,
        key=lambda station: baseline_rate_by_station[station["id"]],
        default=None,
    )
    baseline_bottleneck_rate = (
        baseline_rate_by_station[baseline_bottleneck_station["id"]]
        if baseline_bottleneck_station is not None
        else 0.0
    )
    required_bottleneck_rate = baseline_bottleneck_rate * throughput_ratio
    required_bottleneck_output = (
        required_bottleneck_rate
        * settings.SLOT_HOURS
        * settings.HORIZON_SLOTS
    )
    required_output_units = math.ceil(
        required_bottleneck_output * settings.OUTPUT_SCALE - 1e-9
    )
    if not heat_penalty_dominates_output(stations):
        raise ValueError(
            "The heat penalty must exceed maximum possible horizon output "
            f"({max_possible_output_pieces(stations):.3f} pieces)."
        )

    model = cp_model.CpModel()
    x: dict[tuple[str, str, int], cp_model.IntVar] = {}
    skill = {}
    output_coeff = {}
    load_coeff = {}
    for worker in workers:
        for station in stations:
            worker_id, station_id = worker["id"], station["id"]
            skill_value = float(worker["skills"].get(station_id, 0))
            skill[(worker_id, station_id)] = skill_value
            if skill_value <= 0 or fractions[station_id] <= 0:
                continue
            output_coeff[(worker_id, station_id)] = _output_units(
                float(station["rate"]), skill_value
            )
            load_coeff[(worker_id, station_id)] = _load_units(fractions[station_id])
            for slot in range(settings.HORIZON_SLOTS):
                x[(worker_id, station_id, slot)] = model.NewBoolVar(
                    f"x_{worker_id}_{station_id}_{slot}"
                )

    for station in stations:
        station_id = station["id"]
        for slot in range(settings.HORIZON_SLOTS):
            vars_for_station = [
                x[(worker["id"], station_id, slot)]
                for worker in workers
                if (worker["id"], station_id, slot) in x
            ]
            if vars_for_station:
                model.Add(sum(vars_for_station) <= 1)
    for worker in workers:
        worker_id = worker["id"]
        for slot in range(settings.HORIZON_SLOTS):
            vars_for_worker = [
                x[(worker_id, station["id"], slot)]
                for station in stations
                if (worker_id, station["id"], slot) in x
            ]
            if vars_for_worker:
                model.Add(sum(vars_for_worker) <= 1)

    stability_changes = _add_stability_constraints(
        model,
        x,
        workers,
        stations,
        settings.HORIZON_SLOTS,
        previous_assignments
        if previous_assignments is not None
        else baseline_assignment,
    )

    if max_restricted_heat_worker_minutes is not None:
        restricted_assignments = [
                variable
                for (worker_id, station_id, slot), variable in x.items()
                if fractions[station_id] < settings.UNSAFE_WORK_FRACTION_THRESHOLD
        ]
        model.Add(
                sum(restricted_assignments)
                <= max_restricted_heat_worker_minutes // settings.SLOT_MINUTES
        )

    station_outputs = {}
    maximum_line_output = min(
        (
            max(
                (
                    output_coeff.get((worker["id"], station["id"]), 0)
                    for worker in workers
                ),
                default=0,
            ) * settings.HORIZON_SLOTS
            for station in stations
        ),
        default=0,
    )
    line_output = model.NewIntVar(0, maximum_line_output, "line_output")
    bottleneck_slot_unstaffed = []
    max_station_output = sum(
        max((output_coeff.get((worker["id"], station["id"]), 0) for worker in workers), default=0)
        * settings.HORIZON_SLOTS
        for station in stations
    )
    min_output = model.NewIntVar(0, max(0, max_station_output), "minimum_station_output")
    for station in active_stations:
        station_id = station["id"]
        terms = [
            output_coeff[(worker["id"], station_id)] * x[(worker["id"], station_id, slot)]
            for worker in workers
            for slot in range(settings.HORIZON_SLOTS)
            if (worker["id"], station_id, slot) in x
        ]
        output = sum(terms) if terms else 0
        station_outputs[station_id] = output
        model.Add(min_output <= output)

    for station in stations:
        model.Add(line_output <= station_outputs.get(station["id"], 0))

    if baseline_bottleneck_station is not None:
        bottleneck_id = baseline_bottleneck_station["id"]
        for slot in range(settings.HORIZON_SLOTS):
            assigned = [
                x[(worker["id"], bottleneck_id, slot)]
                for worker in workers
                if (worker["id"], bottleneck_id, slot) in x
            ]
            unstaffed = model.NewBoolVar(f"bottleneck_unstaffed_{slot}")
            model.Add(sum(assigned) + unstaffed >= 1)
            bottleneck_slot_unstaffed.append(unstaffed)

    floor_shortfall = model.NewIntVar(
        0, required_output_units, "throughput_floor_shortfall"
    )
    model.Add(line_output + floor_shortfall >= required_output_units)

    total_output_terms = [
        output_coeff[(worker["id"], station["id"])] * x[(worker["id"], station["id"], slot)]
        for worker in workers
        for station in stations
        for slot in range(settings.HORIZON_SLOTS)
        if (worker["id"], station["id"], slot) in x
    ]
    total_output = sum(total_output_terms) if total_output_terms else 0
    maximum_total_output = sum(
        max((output_coeff.get((worker["id"], station["id"]), 0) for worker in workers), default=0)
        * settings.HORIZON_SLOTS
        for station in stations
    )

    heat_excess_vars = []
    heat_limit_units = int(settings.HEAT_LIMIT_LOAD * settings.HEAT_LOAD_SCALE)
    for worker in workers:
        worker_id = worker["id"]
        history = [_history_units(value) for value in previous_loads.get(worker_id, [])[-3:]]
        for slot in range(settings.HORIZON_SLOTS):
            start = max(0, slot - settings.HEAT_WINDOW_SLOTS + 1)
            vars_in_window = []
            max_current_units = 0
            for station in stations:
                key = (worker_id, station["id"])
                if key not in load_coeff:
                    continue
                for current_slot in range(start, slot + 1):
                    if (worker_id, station["id"], current_slot) in x:
                        variable = x[(worker_id, station["id"], current_slot)]
                        vars_in_window.append(load_coeff[key] * variable)
                        max_current_units += load_coeff[key]
            history_needed = max(0, settings.HEAT_WINDOW_SLOTS - 1 - slot)
            history_units = sum(history[-history_needed:]) if history_needed else 0
            excess_upper = max(0, max_current_units + history_units - heat_limit_units)
            excess = model.NewIntVar(
                0, excess_upper, f"heat_excess_{worker_id}_{slot}"
            )
            historic_excess = max(0, history_units - heat_limit_units)
            model.Add(sum(vars_in_window) + history_units <= max(heat_limit_units, history_units))
            model.Add(excess == historic_excess)
            heat_excess_vars.append(excess)

    buffer_excess_vars = []
    for station in stations:
        station_id = station["id"]
        work_vars = [
            x[(worker["id"], station_id, slot)]
            for worker in workers
            for slot in range(settings.HORIZON_SLOTS)
            if (worker["id"], station_id, slot) in x
        ]
        previous_empty = _normalize_empty_history(previous_empty_slots.get(station_id))
        slack = model.NewIntVar(0, previous_empty + settings.HORIZON_SLOTS, f"buffer_excess_{station_id}")
        model.Add(
            settings.HORIZON_SLOTS - sum(work_vars) + previous_empty
            <= settings.WIP_EMPTY_ALLOWANCE + slack
        )
        buffer_excess_vars.append(slack)

    output_scale = settings.OUTPUT_SCALE
    total_scale = settings.HEAT_LOAD_SCALE
    maximum_stability_changes = len(workers) * settings.HORIZON_SLOTS
    stability_weight = int(0.8 * output_scale)

    # Mild fairness term: discourage long unnecessary idle stretches and
    # large work-minute gaps among workers skilled on active stations.
    skilled_worker_ids = [
        worker["id"]
        for worker in workers
        if any((worker["id"], station["id"], 0) in x for station in active_stations)
    ]
    excess_consec_rest_vars = []
    work_spread = model.NewIntVar(0, settings.HORIZON_SLOTS, "fairness_work_spread")
    if len(skilled_worker_ids) >= 2:
        worked_slot_vars = []
        for worker_id in skilled_worker_ids:
            history = [
                _history_units(value)
                for value in (previous_loads or {}).get(worker_id, [])
            ]
            resting_vars = []
            for slot in range(settings.HORIZON_SLOTS):
                assigned_here = [
                    x[(worker_id, station["id"], slot)]
                    for station in active_stations
                    if (worker_id, station["id"], slot) in x
                ]
                is_resting = model.NewBoolVar(f"fair_rest_{worker_id}_{slot}")
                if assigned_here:
                    model.Add(sum(assigned_here) + is_resting == 1)
                else:
                    model.Add(is_resting == 1)
                resting_vars.append(is_resting)

                if slot >= 1:
                    # Check whether rolling heat load before this slot requires rest
                    # (i.e. cannot legally add a normal 1.0-load cool slot).
                    prev_start = max(0, slot - (settings.HEAT_WINDOW_SLOTS - 1))
                    prev_load_terms = []
                    for station in active_stations:
                        key = (worker_id, station["id"])
                        for prev_slot in range(prev_start, slot):
                            if (worker_id, station["id"], prev_slot) in x:
                                prev_load_terms.append(
                                    load_coeff[key] * x[(worker_id, station["id"], prev_slot)]
                                )
                    prev_history_needed = max(0, settings.HEAT_WINDOW_SLOTS - 1 - slot)
                    prev_history_units = (
                        sum(history[-prev_history_needed:]) if prev_history_needed else 0
                    )
                    heat_req_rest = model.NewBoolVar(f"fair_heat_req_{worker_id}_{slot}")
                    cool_headroom_limit = heat_limit_units - settings.HEAT_LOAD_SCALE
                    model.Add(
                        sum(prev_load_terms) + prev_history_units <= cool_headroom_limit
                    ).OnlyEnforceIf(heat_req_rest.Not())
                    model.Add(
                        sum(prev_load_terms) + prev_history_units >= cool_headroom_limit + 1
                    ).OnlyEnforceIf(heat_req_rest)

                    consec_idle = model.NewBoolVar(f"fair_consec_rest_{worker_id}_{slot}")
                    model.Add(
                        consec_idle >= resting_vars[slot - 1] + is_resting - 1 - heat_req_rest
                    )
                    excess_consec_rest_vars.append(consec_idle)

            worked_total = model.NewIntVar(0, settings.HORIZON_SLOTS, f"fair_worked_{worker_id}")
            model.Add(worked_total == settings.HORIZON_SLOTS - sum(resting_vars))
            worked_slot_vars.append(worked_total)

        max_worked = model.NewIntVar(0, settings.HORIZON_SLOTS, "fair_max_worked")
        min_worked = model.NewIntVar(0, settings.HORIZON_SLOTS, "fair_min_worked")
        model.AddMaxEquality(max_worked, worked_slot_vars)
        model.AddMinEquality(min_worked, worked_slot_vars)
        model.Add(work_spread == max_worked - min_worked)
    else:
        model.Add(work_spread == 0)

    consec_rest_weight = int(0.5 * output_scale)
    spread_weight = int(2.2 * output_scale)
    fairness_penalty = (
        consec_rest_weight * sum(excess_consec_rest_vars)
        + spread_weight * work_spread
    )
    maximum_fairness_penalty = (
        consec_rest_weight * len(excess_consec_rest_vars)
        + spread_weight * settings.HORIZON_SLOTS
    )

    tie_break_multiplier = (
        maximum_total_output
        + stability_weight * maximum_stability_changes
        + maximum_fairness_penalty
        + 1
    )
    heat_penalty_scaled = (
        settings.HEAT_PENALTY_PER_UNIT * output_scale // total_scale
    )
    buffer_penalty_scaled = settings.WIP_EXTRA_EMPTY_PENALTY * output_scale
    bottleneck_coverage_penalty_scaled = int(
        math.ceil((max_possible_output_pieces(stations) + 1) * output_scale)
    )
    maximum_buffer_slack = sum(
        _normalize_empty_history(previous_empty_slots.get(station["id"]))
        + settings.HORIZON_SLOTS
        for station in stations
    )
    maximum_other_penalty = (
        maximum_total_output
        + buffer_penalty_scaled * maximum_buffer_slack
        + bottleneck_coverage_penalty_scaled * settings.HORIZON_SLOTS
        + stability_weight * maximum_stability_changes
        + maximum_fairness_penalty
    )
    floor_shortfall_penalty_scaled = maximum_other_penalty // output_scale + 1
    objective = (
        min_output * tie_break_multiplier
        + total_output
        - heat_penalty_scaled * sum(heat_excess_vars) * tie_break_multiplier
        - buffer_penalty_scaled * sum(buffer_excess_vars) * tie_break_multiplier
        - bottleneck_coverage_penalty_scaled
        * sum(bottleneck_slot_unstaffed)
        * tie_break_multiplier
        - floor_shortfall_penalty_scaled
        * floor_shortfall
        * tie_break_multiplier
        - stability_weight * sum(stability_changes)
        - fairness_penalty
    )
    model.Maximize(objective)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = (
        time_limit_seconds or settings.SOLVER_TIME_LIMIT_SECONDS
    )
    solver.parameters.num_search_workers = settings.CP_NUM_SEARCH_WORKERS
    solver.parameters.random_seed = settings.CP_RANDOM_SEED
    solver.parameters.max_deterministic_time = settings.CP_DETERMINISTIC_TIME_LIMIT
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        plan = _fallback_plan(
            stations, workers, wbgt_values, fractions, previous_loads,
            previous_empty_slots, previous_assignments,
            f"CP-SAT returned {solver.StatusName(status)}",
        )
        plan["throughput_floor"] = {
            "ratio": throughput_ratio,
            "baseline_bottleneck_station": (
                baseline_bottleneck_station["id"] if baseline_bottleneck_station else None
            ),
            "baseline_bottleneck_rate_pieces_per_hour": baseline_bottleneck_rate,
            "required_rate_pieces_per_hour": required_bottleneck_rate,
            "actual_rate_pieces_per_hour": 0.0,
            "met": required_bottleneck_rate == 0,
            "limiting_station": (
                baseline_bottleneck_station["id"] if baseline_bottleneck_station else None
            ),
            "binding_constraint": "solver fallback",
            "reason": f"CP-SAT returned {solver.StatusName(status)}.",
        }
        plan["station_skill_counts"] = {
            station["id"]: sum(
                float(worker["skills"].get(station["id"], 0)) > 0
                for worker in workers
            )
            for station in stations
        }
        plan["bottleneck_unstaffed_slots"] = (
            list(range(settings.HORIZON_SLOTS))
            if baseline_bottleneck_station is not None
            else []
        )
        plan["unsafe_worker_minutes"] = 0
        plan["restricted_heat_worker_minutes_budget"] = (
            max_restricted_heat_worker_minutes
        )
        plan["unsafe_work_reason"] = (
            "No new work was assigned in the all-rest fallback; the fallback adds no exposure."
        )
        plan["why"].append(
            f"All-rest safety fallback because CP-SAT returned {solver.StatusName(status)}; "
            f"the required bottleneck rate was {required_bottleneck_rate:.2f} pcs/hour."
        )
        return plan

    slots = []
    rests = []
    schedule_loads = {worker["id"]: [0.0] * settings.HORIZON_SLOTS for worker in workers}
    station_output_values = {s["id"]: 0.0 for s in active_stations}
    slot_assignments: list[dict[str, str]] = []
    for slot in range(settings.HORIZON_SLOTS):
        assignments = []
        assigned_workers = set()
        by_station = {}
        for station in stations:
            station_id = station["id"]
            for worker in workers:
                key = (worker["id"], station_id, slot)
                if key not in x or not solver.Value(x[key]):
                    continue
                fraction = fractions[station_id]
                load = 1 / fraction
                pieces = float(station["rate"]) * skill[(worker["id"], station_id)] * settings.SLOT_HOURS
                schedule_loads[worker["id"]][slot] = load
                station_output_values[station_id] += pieces
                assigned_workers.add(worker["id"])
                by_station[station_id] = worker["id"]
                assignments.append({
                    "worker_id": worker["id"],
                    "station_id": station_id,
                    "skill": skill[(worker["id"], station_id)],
                    "wbgt_c": wbgt_values[station["zone"]],
                    "work_fraction": fraction,
                    "load": load,
                    "output_pieces": pieces,
                })
        slot_assignments.append(by_station)
        resting = [w["id"] for w in workers if w["id"] not in assigned_workers]
        for worker_id in resting:
            rests.append({
                "worker_id": worker_id,
                "slot": slot,
                "reason": "Unassigned this slot; no station is allocated.",
            })
        slots.append({"slot": slot, "assignments": assignments, "rest": resting})

    excess_exposure = exposure_summary(
        [worker["id"] for worker in workers], slots, previous_loads
    )
    buffer_excess = {}
    for station in stations:
        active_assignments = sum(
            station["id"] in assignment for assignment in slot_assignments
        )
        buffer_excess[station["id"]] = max(
            0,
            _normalize_empty_history(previous_empty_slots.get(station["id"]))
            + settings.HORIZON_SLOTS - active_assignments - settings.WIP_EMPTY_ALLOWANCE,
        )

    previous = (
        previous_assignments
        if previous_assignments is not None
        else fixed_best_assignments(workers, stations)
    )
    next_assignment = slot_assignments[0]
    changes = []
    for worker in workers:
        worker_id = worker["id"]
        old_station = previous.get(worker_id)
        new_station = next_assignment.get(worker_id)
        if old_station == new_station:
            continue
        if new_station is None:
            if old_station:
                old_meta = next(s for s in stations if s["id"] == old_station)
                wbgt = wbgt_values[old_meta["zone"]]
                fraction = fractions[old_station]
                why = (
                    f"{worker_id}: rest instead of {old_station}; "
                    f"{old_meta['zone']} WBGT is {wbgt:.1f}°C "
                    f"(work fraction {fraction:.2f})."
                )
            else:
                why = f"{worker_id}: remains at rest; no better feasible assignment was selected."
        else:
            station = next(s for s in stations if s["id"] == new_station)
            fraction = fractions[new_station]
            score = skill[(worker_id, new_station)]
            why = (
                f"{worker_id}: {old_station or 'rest'} → {new_station}; "
                f"skill {score:.2f}, {station['zone']} WBGT "
                f"{wbgt_values[station['zone']]:.1f}°C, work fraction {fraction:.2f}, "
                f"load {1 / fraction:.2f}."
            )
        changes.append({
            "worker_id": worker_id,
            "from_station": old_station,
            "to_station": new_station,
            "why": why,
        })

    output_pieces = {
        key: round(value, 6) for key, value in station_output_values.items()
    }
    min_output_pieces = (
        min(output_pieces.values(), default=0.0)
    )
    all_station_output_values = {
        station["id"]: output_pieces.get(station["id"], 0.0)
        for station in stations
    }
    actual_line_output_pieces = min(
        all_station_output_values.values(),
        default=0.0,
    )
    actual_bottleneck_rate = actual_line_output_pieces / (
        settings.SLOT_HOURS * settings.HORIZON_SLOTS
    )
    floor_met = actual_bottleneck_rate + 1e-9 >= required_bottleneck_rate
    bottleneck_station_id = (
        min(all_station_output_values, key=all_station_output_values.get)
        if all_station_output_values
        else None
    )
    unstaffed_slots = [
        slot_index
        for slot_index, assignment in enumerate(slot_assignments)
        if baseline_bottleneck_station
        and baseline_bottleneck_station["id"] not in assignment
    ]
    unsafe_work_minutes = sum(
        settings.SLOT_MINUTES
        for slot in slots
        for assignment in slot["assignments"]
        if assignment["work_fraction"] < settings.UNSAFE_WORK_FRACTION_THRESHOLD
    )
    why = [item["why"] for item in changes]
    floor_binding_constraint = None
    floor_binding_reason = None
    if not floor_met:
        bottleneck_station = next(
            (station for station in stations if station["id"] == bottleneck_station_id),
            baseline_bottleneck_station,
        )
        skilled_workers = [
            worker for worker in workers
            if bottleneck_station
            and float(worker["skills"].get(bottleneck_station["id"], 0)) > 0
        ]
        if fractions.get(bottleneck_station_id, 0) <= 0:
            floor_binding_constraint = "station stopped (zero work fraction)"
            limiting_reason = (
                f"{bottleneck_station_id} is stopped because its work fraction is 0; "
                "the serial line cannot meet its finished-garment floor while that "
                "station is closed."
            )
        elif not skilled_workers:
            floor_binding_constraint = "no skilled workers"
            limiting_reason = f"No workers have nonzero skill at {bottleneck_station_id}."
        else:
            floor_binding_constraint = "rolling heat-safe staffing capacity"
            zone = bottleneck_station["zone"]
            fraction = fractions[bottleneck_station["id"]]
            limiting_reason = (
                f"{len(skilled_workers)} workers have nonzero skill at {bottleneck_station_id}; "
                f"WBGT is {wbgt_values[zone]:.1f}°C and work fraction is {fraction:.2f}, "
                "so the rolling heat limit bounds safe staffing."
            )
        floor_binding_reason = limiting_reason
        why.append(
            f"Throughput floor binding at {bottleneck_station_id}: required "
            f"{required_bottleneck_rate:.2f} pcs/hour ({throughput_ratio:.0%} of the "
            f"{baseline_bottleneck_rate:.2f} pcs/hour fixed baseline), achieved "
            f"{actual_bottleneck_rate:.2f} pcs/hour. {limiting_reason}"
        )
    elif unstaffed_slots:
        why.append(
            f"Bottleneck {baseline_bottleneck_station['id']} was left unstaffed in "
            f"{len(unstaffed_slots)} slot(s) despite the WIP/coverage penalty; "
            "qualified workers were not safely available in those slots."
        )
    restricted_reason = (
        f"{unsafe_work_minutes:.0f} worker-minutes remain at stations whose work fraction "
        "is below 1.0. These are restricted-heat work minutes; the rolling exposure cap "
        "was enforced, so this metric does not mean the cap was exceeded."
        if unsafe_work_minutes
        else "No work was assigned at a station with a restricted work fraction."
    )
    why.append(restricted_reason)
    return {
        "solver_status": solver.StatusName(status).lower(),
        "slots": slots,
        "rest": rests,
        "station_output": output_pieces,
        "min_station_output_pieces": min_output_pieces,
        "throughput_floor": {
            "ratio": throughput_ratio,
            "baseline_bottleneck_station": (
                baseline_bottleneck_station["id"] if baseline_bottleneck_station else None
            ),
            "baseline_bottleneck_rate_pieces_per_hour": baseline_bottleneck_rate,
            "required_rate_pieces_per_hour": required_bottleneck_rate,
            "actual_rate_pieces_per_hour": actual_bottleneck_rate,
            "met": floor_met,
            "limiting_station": bottleneck_station_id,
            "binding_constraint": floor_binding_constraint,
            "reason": floor_binding_reason,
        },
        "station_skill_counts": {
            station["id"]: sum(
                float(worker["skills"].get(station["id"], 0)) > 0
                for worker in workers
            )
            for station in stations
        },
        "bottleneck_unstaffed_slots": unstaffed_slots,
        "unsafe_worker_minutes": unsafe_work_minutes,
        "restricted_heat_worker_minutes_budget": (
            max_restricted_heat_worker_minutes
        ),
        "unsafe_work_reason": restricted_reason,
        "excess_exposure": excess_exposure,
        "buffer_excess": buffer_excess,
        "stopped_stations": [
            {
                "station_id": station["id"],
                "zone": station["zone"],
                "wbgt_c": wbgt_values[station["zone"]],
                "why": "work_fraction is 0; station stopped and excluded from minimum output.",
            }
            for station in stations if fractions[station["id"]] == 0
        ],
        "changes": changes,
        "why": why,
        "objective": solver.ObjectiveValue(),
    }


def optimize_shift(
    zone_wbgt_profile: list[dict[str, float]],
    workers: list[dict[str, Any]],
    stations: list[dict[str, Any]],
    restricted_heat_worker_minutes: int,
    time_limit_seconds: float | None = None,
    previous_assignments: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Optimize a full seeded shift under an explicit restricted-heat minute budget."""
    if restricted_heat_worker_minutes < 0:
        raise ValueError("restricted_heat_worker_minutes must be nonnegative.")
    slot_count = len(zone_wbgt_profile)
    if slot_count == 0:
        raise ValueError("zone_wbgt_profile must contain at least one slot.")

    fractions = {
        (slot, station["id"]): heat_model.work_fraction(
            float(zone_wbgt_profile[slot][station["zone"]]), station["intensity"]
        )
        for slot in range(slot_count)
        for station in stations
    }
    x: dict[tuple[str, str, int], cp_model.IntVar] = {}
    output_coeff: dict[tuple[str, str], int] = {}
    load_coeff: dict[tuple[str, str, int], int] = {}
    skill: dict[tuple[str, str], float] = {}
    model = cp_model.CpModel()
    for worker in workers:
        for station in stations:
            worker_id, station_id = worker["id"], station["id"]
            skill_value = float(worker["skills"].get(station_id, 0))
            skill[(worker_id, station_id)] = skill_value
            if skill_value <= 0:
                continue
            output_coeff[(worker_id, station_id)] = _output_units(
                float(station["rate"]), skill_value
            )
            for slot in range(slot_count):
                fraction = fractions[(slot, station_id)]
                if fraction <= 0:
                    continue
                variable = model.NewBoolVar(f"x_{worker_id}_{station_id}_{slot}")
                x[(worker_id, station_id, slot)] = variable
                load_coeff[(worker_id, station_id, slot)] = _load_units(fraction)

    for station in stations:
        station_id = station["id"]
        for slot in range(slot_count):
            assigned = [
                x[(worker["id"], station_id, slot)]
                for worker in workers
                if (worker["id"], station_id, slot) in x
            ]
            if assigned:
                model.Add(sum(assigned) <= 1)
    for worker in workers:
        worker_id = worker["id"]
        for slot in range(slot_count):
            assigned = [
                x[(worker_id, station["id"], slot)]
                for station in stations
                if (worker_id, station["id"], slot) in x
            ]
            if assigned:
                model.Add(sum(assigned) <= 1)

    stability_changes = _add_stability_constraints(
        model,
        x,
        workers,
        stations,
        slot_count,
        previous_assignments,
    )

    heat_limit_units = int(settings.HEAT_LIMIT_LOAD * settings.HEAT_LOAD_SCALE)
    for worker in workers:
        worker_id = worker["id"]
        for end_slot in range(slot_count):
            start_slot = max(0, end_slot - settings.HEAT_WINDOW_SLOTS + 1)
            load_terms = [
                load_coeff[(worker_id, station["id"], slot)]
                * x[(worker_id, station["id"], slot)]
                for station in stations
                for slot in range(start_slot, end_slot + 1)
                if (worker_id, station["id"], slot) in x
            ]
            if load_terms:
                model.Add(sum(load_terms) <= heat_limit_units)

    restricted_terms = [
        variable
        for (worker_id, station_id, slot), variable in x.items()
        if fractions[(slot, station_id)]
        < settings.UNSAFE_WORK_FRACTION_THRESHOLD
    ]
    restricted_slot_budget = restricted_heat_worker_minutes // settings.SLOT_MINUTES
    if restricted_terms:
        model.Add(sum(restricted_terms) <= restricted_slot_budget)

    station_outputs = {}
    maximum_station_outputs = {}
    for station in stations:
        station_id = station["id"]
        terms = [
            output_coeff[(worker["id"], station_id)] * x[(worker["id"], station_id, slot)]
            for worker in workers
            for slot in range(slot_count)
            if (worker["id"], station_id, slot) in x
        ]
        station_outputs[station_id] = sum(terms) if terms else 0
        maximum_station_outputs[station_id] = max(
            (output_coeff.get((worker["id"], station_id), 0) for worker in workers),
            default=0,
        ) * slot_count

    max_line_output = min(maximum_station_outputs.values(), default=0)
    line_output = model.NewIntVar(0, max_line_output, "line_output")
    for output in station_outputs.values():
        model.Add(line_output <= output)
    total_output = sum(station_outputs.values())
    max_total_output = sum(maximum_station_outputs.values())

    wip_slacks = []
    for station in stations:
        station_id = station["id"]
        for block_start in range(0, slot_count, settings.HORIZON_SLOTS):
            block_end = min(block_start + settings.HORIZON_SLOTS, slot_count)
            block_length = block_end - block_start
            staffed = sum(
                x[(worker["id"], station_id, slot)]
                for worker in workers
                for slot in range(block_start, block_end)
                if (worker["id"], station_id, slot) in x
            )
            slack = model.NewIntVar(
                0, block_length, f"wip_slack_{station_id}_{block_start}"
            )
            model.Add(
                block_length - staffed <= settings.WIP_EMPTY_ALLOWANCE + slack
            )
            wip_slacks.append(slack)

    max_wip_slack = len(wip_slacks) * slot_count
    maximum_stability_changes = len(workers) * slot_count
    tie_break_multiplier = (
        max_total_output + max_wip_slack + maximum_stability_changes + 1
    )
    model.Maximize(
        line_output * tie_break_multiplier
        + total_output
        - sum(wip_slacks)
        - sum(stability_changes)
    )
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = (
        time_limit_seconds or settings.SOLVER_TIME_LIMIT_SECONDS
    )
    solver.parameters.num_search_workers = settings.CP_NUM_SEARCH_WORKERS
    solver.parameters.random_seed = settings.CP_RANDOM_SEED
    solver.parameters.max_deterministic_time = settings.CP_DETERMINISTIC_TIME_LIMIT
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {
            "solver_status": "fallback",
            "slots": [{"assignments": [], "rest": [worker["id"] for worker in workers]}
                      for _ in range(slot_count)],
            "station_output": {station["id"]: 0.0 for station in stations},
            "line_output_pieces": 0.0,
            "bottleneck_pieces_per_hour": 0.0,
            "restricted_heat_worker_minutes": 0,
            "restricted_heat_worker_minutes_budget": restricted_heat_worker_minutes,
            "reason": f"CP-SAT returned {solver.StatusName(status)}; all workers rested.",
        }

    slots = []
    station_output_values = {station["id"]: 0.0 for station in stations}
    restricted_minutes = 0
    for slot in range(slot_count):
        assignments = []
        assigned_workers = set()
        for station in stations:
            station_id = station["id"]
            fraction = fractions[(slot, station_id)]
            for worker in workers:
                key = (worker["id"], station_id, slot)
                if key not in x or not solver.Value(x[key]):
                    continue
                worker_id = worker["id"]
                assigned_workers.add(worker_id)
                pieces = (
                    float(station["rate"])
                    * skill[(worker_id, station_id)]
                    * settings.SLOT_HOURS
                )
                station_output_values[station_id] += pieces
                if fraction < settings.UNSAFE_WORK_FRACTION_THRESHOLD:
                    restricted_minutes += settings.SLOT_MINUTES
                assignments.append({
                    "worker_id": worker_id,
                    "station_id": station_id,
                    "skill": skill[(worker_id, station_id)],
                    "wbgt_c": float(zone_wbgt_profile[slot][station["zone"]]),
                    "work_fraction": fraction,
                    "load": 1 / fraction,
                    "output_pieces": pieces,
                })
        slots.append({
            "slot": slot,
            "assignments": assignments,
            "rest": [worker["id"] for worker in workers if worker["id"] not in assigned_workers],
        })

    line_output_pieces = min(station_output_values.values(), default=0.0)
    shift_hours = slot_count * settings.SLOT_HOURS
    return {
        "solver_status": solver.StatusName(status).lower(),
        "slots": slots,
        "station_output": {
            station_id: round(value, 6)
            for station_id, value in station_output_values.items()
        },
        "line_output_pieces": round(line_output_pieces, 6),
        "bottleneck_pieces_per_hour": round(
            line_output_pieces / shift_hours if shift_hours else 0.0, 6
        ),
        "restricted_heat_worker_minutes": restricted_minutes,
        "restricted_heat_worker_minutes_budget": restricted_heat_worker_minutes,
        "reason": (
            "Maximized bottleneck line output under the table-rest baseline's "
            "restricted-heat worker-minute budget and the rolling heat-load cap."
        ),
    }


if __name__ == "__main__":
    example = {"sewing": 25.0, "ironing": 30.0, "finishing": 27.0}
    print(json.dumps(optimize_plan(example), indent=2))
