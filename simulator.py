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
    table_rest_strictness: float = 1.0,
) -> list[list[dict[str, Any]]]:
    if table_rest_strictness < 0:
        raise ValueError("table_rest_strictness must be nonnegative.")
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
                base_work_fraction = min(block_fractions, default=0.0)
                base_allowed_slots = math.floor(
                    block_length * base_work_fraction + 1e-9
                )
                base_rest_slots = block_length - base_allowed_slots
                if base_work_fraction == 0:
                    allowed_slots = 0
                elif table_rest_strictness < 1:
                    rest_slots = math.floor(
                        base_rest_slots * table_rest_strictness + 1e-9
                    )
                    allowed_slots = block_length - rest_slots
                else:
                    rest_slots = math.ceil(
                        base_rest_slots * table_rest_strictness - 1e-9
                    )
                    allowed_slots = max(0, block_length - rest_slots)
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
    print_diagnostics: bool = False,
    restricted_heat_worker_minutes_budget: int | None = None,
) -> tuple[list[list[dict[str, Any]]], dict[str, int], list[str], int]:
    worker_history = {worker["id"]: [] for worker in workers}
    empty_history = {station["id"]: [] for station in stations}
    previous_assignments: dict[str, str] = {}
    schedule = []
    status_counts: dict[str, int] = {}
    floor_failures = []
    floor_failure_bindings: dict[str, int] = {}
    floor_met_count = 0
    restricted_minutes_used = 0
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
            stations=stations,
            workers=workers,
            max_restricted_heat_worker_minutes=(
                None
                if restricted_heat_worker_minutes_budget is None
                else max(
                    0,
                    restricted_heat_worker_minutes_budget - restricted_minutes_used,
                )
            ),
        )
        status = plan["solver_status"]
        status_counts[status] = status_counts.get(status, 0) + 1
        floor = plan["throughput_floor"]
        if print_diagnostics:
            hot_stations = [
                station for station in stations
                if station["zone"] == "ironing"
            ]
            for station in hot_stations:
                fraction = heat_model.work_fraction(
                    conditions["wbgt"][station["zone"]], station["intensity"]
                )
                skilled = [
                    worker for worker in workers
                    if float(worker["skills"].get(station["id"], 0)) > 0
                ]
                skill_sum = sum(
                    float(worker["skills"][station["id"]])
                    for worker in skilled
                )
                heat_eligible = sum(
                    sum(worker_history[worker["id"]][-3:])
                    + (1 / fraction if fraction > 0 else float("inf"))
                    <= settings.HEAT_LIMIT_LOAD + 1e-9
                    for worker in skilled
                )
                binding = floor["binding_constraint"] or "none"
                reason = floor.get("reason") or "No binding constraint; floor met."
                print(
                    f"  Replan {slot + 1:02d}/{len(profile)}: "
                    f"{station['id']} WBGT={conditions['wbgt'][station['zone']]:.2f}°C "
                    f"work_fraction={fraction:.2f}; skilled={len(skilled)} "
                    f"(skill_sum={skill_sum:.2f}), "
                    f"heat-eligible-from-history={heat_eligible}; "
                    f"line_floor_bottleneck={floor['limiting_station']}; "
                    f"floor={'met' if floor['met'] else 'missed'} "
                    f"({floor['actual_rate_pieces_per_hour']:.2f}/"
                    f"{floor['required_rate_pieces_per_hour']:.2f} pcs/h); "
                    f"floor_binding={binding}; {reason}"
                )
        if floor["met"]:
            floor_met_count += 1
        else:
            binding = floor["binding_constraint"] or "unspecified"
            floor_failure_bindings[binding] = (
                floor_failure_bindings.get(binding, 0) + 1
            )
            floor_failures.append({
                "station": floor["limiting_station"],
                "required": floor["required_rate_pieces_per_hour"],
                "actual": floor["actual_rate_pieces_per_hour"],
                "reason": floor.get("reason") or "",
            })

        assignments = plan["slots"][0]["assignments"]
        schedule.append(assignments)
        restricted_minutes_used += sum(
            settings.SLOT_MINUTES
            for assignment in assignments
            if assignment["work_fraction"] < settings.UNSAFE_WORK_FRACTION_THRESHOLD
        )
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
    binding_reasons = []
    if floor_failures:
        counts = {}
        for failure in floor_failures:
            counts[failure["station"]] = counts.get(failure["station"], 0) + 1
        limiting_station = max(counts, key=counts.get)
        representative = next(
            item for item in floor_failures
            if item["station"] == limiting_station
        )
        binding_reasons.append(
            f"The {ratio:.0%} floor was infeasible in {len(floor_failures)}/{len(profile)} "
            f"re-plans; heat-safe staffing at {limiting_station} delivered "
            f"{representative['actual']:.2f} pcs/hour against "
            f"{representative['required']:.2f} required. "
            f"{representative['reason']}"
        )
    if print_diagnostics:
        binding_summary = ", ".join(
            f"{binding}: {count}"
            for binding, count in sorted(floor_failure_bindings.items())
        ) or "none"
        print(
            f"  Floor summary: met {floor_met_count}/{len(profile)} replans; "
            f"missed {len(floor_failures)}/{len(profile)}; "
            f"miss binding counts: {binding_summary}."
        )
    return schedule, status_counts, binding_reasons, floor_met_count


def _metrics(
    strategy: str,
    schedule: list[list[dict[str, Any]]],
    stations: list[dict[str, Any]],
    profile: list[dict[str, Any]],
    status_counts: dict[str, int] | None = None,
    floor_ratio: float | None = None,
    binding_reasons: list[str] | None = None,
    floor_met_replans: int | None = None,
    dataset: str = "Original sample",
) -> dict[str, Any]:
    station_output = {station["id"]: 0.0 for station in stations}
    unsafe_minutes = 0
    for slot in schedule:
        for assignment in slot:
            station_output[assignment["station_id"]] += assignment["output_pieces"]
            if assignment["work_fraction"] < settings.UNSAFE_WORK_FRACTION_THRESHOLD:
                unsafe_minutes += settings.SLOT_MINUTES
    line_output = min(station_output.values(), default=0.0)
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
    elif strategy in {
        "heatshift_floor",
        "heatshift_safety_matched",
        "heatshift_safety_matched_rolling",
    }:
        reasons = list(dict.fromkeys(binding_reasons or []))
        if reasons:
            exposure_reason += " " + " ".join(reasons)
        else:
            exposure_reason += (
                " HeatShift rotated workers and kept the rolling heat-load limit; "
                "remaining minutes are planned work within restricted zones."
            )
        if strategy == "heatshift_floor":
            exposure_reason += (
                " Changing the throughput floor changes the line-output target, "
                "not the restricted-minute budget; restricted minutes are not a "
                "constraint or objective in this floor-only mode."
            )
    shift_hours = len(profile) * settings.SLOT_HOURS
    return {
        "dataset": dataset,
        "strategy": strategy,
        "unsafe_worker_minutes": unsafe_minutes,
        "unsafe_minutes_reason": exposure_reason,
        "bottleneck_pieces_per_hour": round(
            line_output / shift_hours, 2
        ),
        "line_output_pieces": round(line_output, 2),
        "line_output_method": (
            "Finished garments are bounded by the minimum cumulative station "
            "output over the shift (one piece processed at every serial station); "
            "opening WIP is zero and the optimizer's WIP constraints only govern "
            "station coverage, not additional finished pieces."
        ),
        "restricted_heat_metric_definition": (
            "15 worker-minutes per assigned worker-slot at a station whose "
            "heat-table work fraction is below 1.0; this is separate from the "
            "rolling heat-load cap."
        ),
        "planning_mode": (
            "Offline full-shift optimizer with the seeded heat profile known"
            if strategy == "heatshift_safety_matched"
            else (
                "15-minute rolling replan using observed temperatures only; "
                "current WBGT held constant across each two-hour planning horizon"
            )
            if strategy == "heatshift_safety_matched_rolling"
            else "15-minute receding-horizon planner"
            if strategy == "heatshift_floor"
            else "Fixed best-skill roster"
        ),
        "shift_hours": shift_hours,
        "simulated": True,
        "iron_temperature_min_c": min(
            item["temperatures_c"]["ironing"] for item in profile
        ),
        "iron_temperature_max_c": max(
            item["temperatures_c"]["ironing"] for item in profile
        ),
        "minimum_throughput_ratio": floor_ratio,
        "throughput_floor_met_replans": floor_met_replans,
        "optimizer_optimal_plans": (status_counts or {}).get("optimal", 0),
        "optimizer_feasible_plans": (status_counts or {}).get("feasible", 0),
        "optimizer_fallback_plans": (status_counts or {}).get("fallback", 0),
    }


def _write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as file:
        fieldnames = list(dict.fromkeys(
            field for row in rows for field in row
        ))
        writer = csv.DictWriter(file, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def run_simulation(
    output_path: str | Path | None = None,
    tradeoff_path: str | Path | None = None,
    sensitivity_path: str | Path | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    profile = _make_profile()
    base = Path(__file__).resolve().parent
    original_stations, original_workers = optimizer.load_inputs()
    datasets = [
        ("Original sample", original_stations, original_workers),
        (
            "Cross-training scenario",
            *optimizer.load_inputs(base / "data" / "workers_crosstrained_scenario.json"),
        ),
    ]
    results = []
    floor_rows = []
    sensitivity_rows = []
    for dataset_name, stations, workers in datasets:
        roster = optimizer.fixed_best_assignments(workers, stations)
        fixed_rows = _fixed_schedule(profile, stations, workers, roster, False)
        rest_rows = _fixed_schedule(profile, stations, workers, roster, True)
        fixed_metrics = _metrics(
            "fixed_no_rest", fixed_rows, stations, profile, dataset=dataset_name
        )
        rest_metrics = _metrics(
            "fixed_table_rest", rest_rows, stations, profile, dataset=dataset_name
        )
        results.extend([fixed_metrics, rest_metrics])
        safety_budget = rest_metrics["unsafe_worker_minutes"]
        matched = optimizer.optimize_shift(
            [entry["wbgt"] for entry in profile],
            workers=workers,
            stations=stations,
            restricted_heat_worker_minutes=safety_budget,
        )
        matched_schedule = [
            slot["assignments"] for slot in matched["slots"]
        ]
        matched_metrics = _metrics(
            "heatshift_safety_matched",
            matched_schedule,
            stations,
            profile,
            {
                matched["solver_status"]: 1,
            },
            binding_reasons=[matched["reason"]],
            dataset=dataset_name,
        )
        matched_metrics["safety_budget_worker_minutes"] = safety_budget
        results.append(matched_metrics)
        rolling_schedule, rolling_statuses, _, _ = _run_heatshift(
            profile,
            stations,
            workers,
            0.0,
            restricted_heat_worker_minutes_budget=safety_budget,
        )
        rolling_metrics = _metrics(
            "heatshift_safety_matched_rolling",
            rolling_schedule,
            stations,
            profile,
            rolling_statuses,
            binding_reasons=[
                "The full-shift restricted-heat budget is enforced across rolling replans."
            ],
            dataset=dataset_name,
        )
        rolling_metrics["safety_budget_worker_minutes"] = safety_budget
        results.append(rolling_metrics)
        for label, metrics in (
            ("Perfect foresight (upper bound)", matched_metrics),
            ("Rolling, real-time", rolling_metrics),
        ):
            delta = metrics["line_output_pieces"] - rest_metrics["line_output_pieces"]
            print(
                f"{dataset_name} — {label}: table-rest used "
                f"{rest_metrics['unsafe_worker_minutes']} restricted-heat "
                f"worker-minutes; HeatShift used {metrics['unsafe_worker_minutes']} "
                f"(budget <= {safety_budget}); line output "
                f"{metrics['line_output_pieces']:.2f} vs "
                f"{rest_metrics['line_output_pieces']:.2f} garments "
                f"({delta:+.2f}); solver "
                f"optimal/feasible={metrics['optimizer_optimal_plans']}/"
                f"{metrics['optimizer_feasible_plans']}."
            )

        default_heatshift = None
        for ratio in settings.SIMULATION_THROUGHPUT_RATIOS:
            schedule, statuses, reasons, floor_met_count = _run_heatshift(
                profile,
                stations,
                workers,
                ratio,
                print_diagnostics=math.isclose(
                    ratio, settings.MIN_THROUGHPUT_RATIO
                ),
            )
            row = _metrics(
                "heatshift_floor",
                schedule,
                stations,
                profile,
                statuses,
                ratio,
                reasons,
                floor_met_count,
                dataset=dataset_name,
            )
            floor_rows.append(row.copy())
            if math.isclose(ratio, settings.MIN_THROUGHPUT_RATIO):
                default_heatshift = row
        if default_heatshift is None:
            raise ValueError(
                "SIMULATION_THROUGHPUT_RATIOS must include MIN_THROUGHPUT_RATIO."
            )
        results.append(default_heatshift)

        for strictness, factor in (
            ("25% less strict", 0.75),
            ("25% more strict", 1.25),
        ):
            sensitivity_rest_schedule = _fixed_schedule(
                profile,
                stations,
                workers,
                roster,
                True,
                table_rest_strictness=factor,
            )
            sensitivity_rest = _metrics(
                "fixed_table_rest",
                sensitivity_rest_schedule,
                stations,
                profile,
                dataset=dataset_name,
            )
            sensitivity_rest["table_rest_strictness"] = strictness
            sensitivity_rest["table_rest_strictness_factor"] = factor
            sensitivity_rows.append(sensitivity_rest)
            sensitivity_rolling_schedule, sensitivity_statuses, _, _ = (
                _run_heatshift(
                    profile,
                    stations,
                    workers,
                    0.0,
                    restricted_heat_worker_minutes_budget=(
                        sensitivity_rest["unsafe_worker_minutes"]
                    ),
                )
            )
            sensitivity_rolling = _metrics(
                "heatshift_safety_matched_rolling",
                sensitivity_rolling_schedule,
                stations,
                profile,
                sensitivity_statuses,
                binding_reasons=[
                    "The rolling planner uses the table-rest row's restricted-minute budget."
                ],
                dataset=dataset_name,
            )
            sensitivity_rolling["safety_budget_worker_minutes"] = (
                sensitivity_rest["unsafe_worker_minutes"]
            )
            sensitivity_rolling["table_rest_strictness"] = strictness
            sensitivity_rolling["table_rest_strictness_factor"] = factor
            sensitivity_rows.append(sensitivity_rolling)
            print(
                f"{dataset_name} — table-rest sensitivity {strictness}: "
                f"rest={sensitivity_rest['line_output_pieces']:.2f} garments at "
                f"{sensitivity_rest['unsafe_worker_minutes']} restricted minutes; "
                f"rolling HeatShift={sensitivity_rolling['line_output_pieces']:.2f} "
                f"garments at {sensitivity_rolling['unsafe_worker_minutes']} "
                f"(budget <= {sensitivity_rest['unsafe_worker_minutes']})."
            )

    result_destination = (
        Path(output_path) if output_path else base / "results" / "results.csv"
    )
    tradeoff_destination = (
        Path(tradeoff_path)
        if tradeoff_path
        else base / "results" / "tradeoff.csv"
    )
    sensitivity_destination = (
        Path(sensitivity_path)
        if sensitivity_path
        else base / "results" / "sensitivity.csv"
    )
    _write_csv(result_destination, results)
    _write_csv(tradeoff_destination, floor_rows)
    _write_csv(sensitivity_destination, sensitivity_rows)
    return results, floor_rows, sensitivity_rows


def _print_table(title: str, rows: list[dict[str, Any]]) -> None:
    print(title)
    print(
        "Line output = minimum cumulative station output; opening WIP is zero."
    )
    print(
        f"{'Strategy / floor':<30} {'Restricted-heat worker-min':>27} "
        f"{'Line output garments':>21} {'Line pcs/h':>12} "
        f"{'Floor met':>12} {'Optimal/feasible':>18}"
    )
    for row in rows:
        label = {
            "heatshift_safety_matched": "Perfect foresight (upper bound)",
            "heatshift_safety_matched_rolling": "Rolling, real-time",
        }.get(row["strategy"], row["strategy"])
        if row.get("minimum_throughput_ratio") is not None:
            label += f" ({row['minimum_throughput_ratio']:.0%})"
        floor_met = row.get("throughput_floor_met_replans")
        optimal = row.get("optimizer_optimal_plans", 0)
        feasible = row.get("optimizer_feasible_plans", 0)
        fallback = row.get("optimizer_fallback_plans", 0)
        replan_count = optimal + feasible + fallback
        floor_label = (
            f"{floor_met}/{replan_count}" if floor_met is not None else "—"
        )
        print(
            f"{label:<30} {row['unsafe_worker_minutes']:>27.2f} "
            f"{row['line_output_pieces']:>21.2f} "
            f"{row['bottleneck_pieces_per_hour']:>12.2f} "
            f"{floor_label:>12} {optimal:>8}/{feasible:<9}"
        )


def _print_sensitivity_table(title: str, rows: list[dict[str, Any]]) -> None:
    print(title)
    print(
        "Strictness scales scheduled rest slots; less strict rounds rest down, "
        "more strict rounds rest up, and zero-work stations stay stopped."
    )
    print(
        f"{'Table-rest strictness':<25} {'Strategy':<30} "
        f"{'Safety budget (min)':>20} {'Restricted (min)':>18} "
        f"{'Line output':>13} {'Optimal/feasible':>18}"
    )
    for row in rows:
        strategy = (
            "Table rest"
            if row["strategy"] == "fixed_table_rest"
            else "Rolling, real-time"
        )
        optimal = row["optimizer_optimal_plans"]
        feasible = row["optimizer_feasible_plans"]
        print(
            f"{row['table_rest_strictness']:<25} {strategy:<30} "
            f"{row.get('safety_budget_worker_minutes', row['unsafe_worker_minutes']):>20} "
            f"{row['unsafe_worker_minutes']:>18.2f} "
            f"{row['line_output_pieces']:>13.2f} "
            f"{optimal:>8}/{feasible:<9}"
        )


if __name__ == "__main__":
    comparison, tradeoff, sensitivity = run_simulation()
    for dataset in ("Original sample", "Cross-training scenario"):
        _print_table(
            f"{dataset} — simulated strategy comparison",
            [row for row in comparison if row["dataset"] == dataset],
        )
        _print_table(
            f"{dataset} — simulated HeatShift throughput-floor trade-off",
            [row for row in tradeoff if row["dataset"] == dataset],
        )
        _print_sensitivity_table(
            f"{dataset} — table-rest sensitivity (work/rest limits are placeholders)",
            [row for row in sensitivity if row["dataset"] == dataset],
        )
