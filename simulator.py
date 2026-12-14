"""Seeded 8-hour comparison of fixed staffing, table rest, and HeatShift."""
from __future__ import annotations

import csv
import math
import random
from pathlib import Path
from typing import Any

import heat_model
import optimizer
import settings


def _temperature(zone: str, hour: float, noise: float) -> float:
    minimum, maximum = settings.SIMULATION_ZONE_TEMPERATURE_RANGES_C[zone]
    profile = max(
        0.0,
        1.0 - abs(hour - settings.SIMULATION_PEAK_HOUR)
        / settings.SIMULATION_PROFILE_HALF_WIDTH_HOURS,
    )
    return round(minimum + (maximum - minimum) * profile + noise, 2)


def _make_profile() -> list[dict[str, Any]]:
    rng = random.Random(settings.SIMULATION_SEED)
    profile = []
    slot_count = settings.SIMULATION_HOURS * 60 // settings.SLOT_MINUTES
    for slot in range(slot_count):
        hour = settings.SIMULATION_SHIFT_START_HOUR + slot * settings.SLOT_MINUTES / 60
        temperatures = {
            zone: _temperature(
                zone,
                hour,
                rng.uniform(
                    -settings.SIMULATION_TEMPERATURE_NOISE_C,
                    settings.SIMULATION_TEMPERATURE_NOISE_C,
                ),
            )
            for zone in ("ironing", "finishing", "sewing")
        }
        profile.append({
            "temperatures_c": temperatures,
            "wbgt": {
                zone: heat_model.approx_wbgt(
                    temp, settings.SIMULATED_RELATIVE_HUMIDITY_PERCENT
                )
                for zone, temp in temperatures.items()
            },
        })
    return profile


def _slot_assignment(
    worker: dict[str, Any],
    station: dict[str, Any],
    wbgt: float,
) -> dict[str, Any]:
    fraction = heat_model.work_fraction(wbgt, station["intensity"])
    return {
        "worker_id": worker["id"],
        "station_id": station["id"],
        "skill": float(worker["skills"][station["id"]]),
        "work_fraction": fraction,
        "output_pieces": (
            float(station["rate"])
            * float(worker["skills"][station["id"]])
            * settings.SLOT_HOURS
        ),
    }


def _fixed_schedule(
    profile: list[dict[str, Any]],
    stations: list[dict[str, Any]],
    workers: list[dict[str, Any]],
    roster: dict[str, str],
    with_table_rest: bool,
) -> list[list[dict[str, Any]]]:
    workers_by_id = {worker["id"]: worker for worker in workers}
    stations_by_id = {station["id"]: station for station in stations}
    worker_order = {worker["id"]: index for index, worker in enumerate(workers)}
    station_order = {station["id"]: index for index, station in enumerate(stations)}
    schedule = []
    for slot, conditions in enumerate(profile):
        assignments = []
        block_start = slot // settings.HEAT_WINDOW_SLOTS * settings.HEAT_WINDOW_SLOTS
        block_end = min(
            block_start + settings.HEAT_WINDOW_SLOTS,
            len(profile),
        )
        for worker_id, station_id in roster.items():
            station = stations_by_id[station_id]
            fraction = heat_model.work_fraction(
                conditions["wbgt"][station["zone"]], station["intensity"]
            )
            should_work = True
            if with_table_rest:
                block_fractions = [
                    heat_model.work_fraction(
                        profile[block_slot]["wbgt"][station["zone"]],
                        station["intensity"],
                    )
                    for block_slot in range(block_start, block_end)
                ]
                block_length = len(block_fractions)
                allowed_slots = math.floor(
                    block_length * min(block_fractions, default=0.0) + 1e-9
                )
                phase = (
                    worker_order[worker_id] + station_order[station_id]
                ) % block_length
                position = (slot - block_start + phase) % block_length
                should_work = position < allowed_slots
            if should_work:
                assignments.append(
                    _slot_assignment(
                        workers_by_id[worker_id],
                        station,
                        conditions["wbgt"][station["zone"]],
                    )
                )
        schedule.append(assignments)
    return schedule


def _run_heatshift(
    profile: list[dict[str, Any]],
    stations: list[dict[str, Any]],
    workers: list[dict[str, Any]],
    ratio: float,
) -> tuple[list[list[dict[str, Any]]], dict[str, int], list[str]]:
    worker_history = {worker["id"]: [] for worker in workers}
    empty_history = {station["id"]: [] for station in stations}
    previous_assignments: dict[str, str] = {}
    schedule = []
    status_counts: dict[str, int] = {}
    binding_reasons = []
    for slot, conditions in enumerate(profile):
        plan = optimizer.optimize_plan(
            conditions["wbgt"],
            previous_loads={
                worker_id: loads[-3:]
                for worker_id, loads in worker_history.items()
            },
            previous_empty_slots=empty_history,
            previous_assignments=previous_assignments,
            min_throughput_ratio=ratio,
        )
        status = plan["solver_status"]
        status_counts[status] = status_counts.get(status, 0) + 1
        if not plan["throughput_floor"]["met"]:
            binding_reasons.extend(
                item for item in plan["why"]
                if item.startswith("Throughput floor binding")
            )

        assignments = plan["slots"][0]["assignments"]
        schedule.append(assignments)
        assigned_by_worker = {
            item["worker_id"]: item for item in assignments
        }
        previous_assignments = {
            worker_id: item["station_id"]
            for worker_id, item in assigned_by_worker.items()
        }
        worked_by_station = {item["station_id"] for item in assignments}
        for worker in workers:
            worker_history[worker["id"]].append(
                float(assigned_by_worker[worker["id"]]["load"])
                if worker["id"] in assigned_by_worker
                else 0.0
            )
        for station in stations:
            empty_history[station["id"]].append(
                station["id"] not in worked_by_station
            )
            empty_history[station["id"]] = empty_history[station["id"]][-(
                settings.HORIZON_SLOTS - 1
            ):]
    return schedule, status_counts, binding_reasons


def _metrics(
    strategy: str,
    schedule: list[list[dict[str, Any]]],
    stations: list[dict[str, Any]],
    profile: list[dict[str, Any]],
    status_counts: dict[str, int] | None = None,
    floor_ratio: float | None = None,
    binding_reasons: list[str] | None = None,
) -> dict[str, Any]:
    station_output = {station["id"]: 0.0 for station in stations}
    unsafe_minutes = 0
    for slot in schedule:
        for assignment in slot:
            station_output[assignment["station_id"]] += assignment["output_pieces"]
            if assignment["work_fraction"] < settings.UNSAFE_WORK_FRACTION_THRESHOLD:
                unsafe_minutes += settings.SLOT_MINUTES
    bottleneck = min(station_output.values(), default=0.0)
    exposure_reason = (
        f"{unsafe_minutes} minutes were worked at stations whose heat-table work fraction "
        "is below 1.0. This is restricted-heat exposure time, not proof that the rolling "
        "exposure cap was exceeded."
        if unsafe_minutes
        else "No work occurred at stations with a restricted heat-table work fraction."
    )
    if strategy == "fixed_no_rest":
        exposure_reason += " The fixed roster schedules no rest."
    elif strategy == "fixed_table_rest":
        exposure_reason += " Table-based rest slots are staggered among fixed-roster workers."
    elif strategy == "heatshift":
        reasons = list(dict.fromkeys(binding_reasons or []))
        if reasons:
            exposure_reason += " " + " ".join(reasons)
        else:
            exposure_reason += (
                " HeatShift rotated workers and kept the rolling heat-load limit; "
                "remaining minutes are planned work within restricted zones."
            )
    return {
        "strategy": strategy,
        "unsafe_worker_minutes": unsafe_minutes,
        "unsafe_minutes_reason": exposure_reason,
        "bottleneck_pieces_per_hour": round(
            bottleneck / settings.SIMULATION_HOURS, 2
        ),
        "total_pieces": round(sum(station_output.values()), 2),
        "shift_hours": settings.SIMULATION_HOURS,
        "simulated": True,
        "iron_temperature_min_c": min(
            item["temperatures_c"]["ironing"] for item in profile
        ),
        "iron_temperature_max_c": max(
            item["temperatures_c"]["ironing"] for item in profile
        ),
        "minimum_throughput_ratio": floor_ratio,
        "optimizer_optimal_plans": (status_counts or {}).get("optimal", 0),
        "optimizer_feasible_plans": (status_counts or {}).get("feasible", 0),
        "optimizer_fallback_plans": (status_counts or {}).get("fallback", 0),
    }


def _write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def run_simulation(
    output_path: str | Path | None = None,
    tradeoff_path: str | Path | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    stations, workers = optimizer.load_inputs()
    profile = _make_profile()
    roster = optimizer.fixed_best_assignments(workers, stations)
    fixed_rows = _fixed_schedule(profile, stations, workers, roster, False)
    rest_rows = _fixed_schedule(profile, stations, workers, roster, True)
    floor_rows = []
    default_heatshift = None
    for ratio in settings.SIMULATION_THROUGHPUT_RATIOS:
        schedule, statuses, reasons = _run_heatshift(
            profile, stations, workers, ratio
        )
        row = _metrics(
            "heatshift",
            schedule,
            stations,
            profile,
            statuses,
            ratio,
            reasons,
        )
        floor_rows.append(row.copy())
        if math.isclose(ratio, settings.MIN_THROUGHPUT_RATIO):
            default_heatshift = row

    if default_heatshift is None:
        raise ValueError(
            "SIMULATION_THROUGHPUT_RATIOS must include MIN_THROUGHPUT_RATIO."
        )
    results = [
        _metrics("fixed_no_rest", fixed_rows, stations, profile),
        _metrics("fixed_table_rest", rest_rows, stations, profile),
        default_heatshift,
    ]
    base = Path(__file__).resolve().parent
    result_destination = (
        Path(output_path) if output_path else base / "results" / "results.csv"
    )
    tradeoff_destination = (
        Path(tradeoff_path)
        if tradeoff_path
        else base / "results" / "tradeoff.csv"
    )
    _write_csv(result_destination, results)
    _write_csv(tradeoff_destination, floor_rows)
    return results, floor_rows


def _print_table(title: str, rows: list[dict[str, Any]]) -> None:
    print(title)
    print(
        f"{'Strategy / floor':<25} {'Restricted-heat min':>20} "
        f"{'Bottleneck pcs/h':>18} {'Total pieces':>14}"
    )
    for row in rows:
        label = row["strategy"]
        if row.get("minimum_throughput_ratio") is not None:
            label += f" ({row['minimum_throughput_ratio']:.0%})"
        print(
            f"{label:<25} {row['unsafe_worker_minutes']:>20.2f} "
            f"{row['bottleneck_pieces_per_hour']:>18.2f} "
            f"{row['total_pieces']:>14.2f}"
        )


if __name__ == "__main__":
    comparison, tradeoff = run_simulation()
    _print_table("Strategy comparison — simulated from sample inputs", comparison)
    _print_table("HeatShift throughput-floor trade-off — simulated from sample inputs", tradeoff)
