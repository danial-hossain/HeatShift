import copy

import optimizer
import pytest
import settings


def _loads_by_worker(plan, worker_ids):
    loads = {worker_id: [] for worker_id in worker_ids}
    for slot in plan["slots"]:
        assignments = {item["worker_id"]: item["load"] for item in slot["assignments"]}
        for worker_id in worker_ids:
            loads[worker_id].append(assignments.get(worker_id, 0.0))
    return loads


def test_normal_heat_produces_a_feasible_plan():
    plan = optimizer.optimize_plan({"sewing": 24, "ironing": 24, "finishing": 24})
    assert plan["solver_status"] in {"optimal", "feasible"}
    assert len(plan["slots"]) == settings.HORIZON_SLOTS
    assert plan["min_station_output_pieces"] > 0
    assert not plan["stopped_stations"]
    assert plan["throughput_floor"]["met"]
    assert plan["bottleneck_unstaffed_slots"] == []
    for station_id, total in plan["station_output"].items():
        expected = sum(
            item["output_pieces"]
            for slot in plan["slots"]
            for item in slot["assignments"]
            if item["station_id"] == station_id
        )
        assert total == pytest.approx(expected)


def test_hot_ironing_rotates_workers():
    stations, workers = optimizer.load_inputs()
    plan = optimizer.optimize_plan({"sewing": 24, "ironing": 28, "finishing": 24})
    ironing_workers = {
        item["worker_id"]
        for slot in plan["slots"]
        for item in slot["assignments"]
        if item["station_id"] == "ironing"
    }
    assert len(ironing_workers) >= 2
    loads = _loads_by_worker(plan, [worker["id"] for worker in workers])
    for worker_id, values in loads.items():
        history = []
        for load in values:
            assert sum(history[-3:]) + load <= settings.HEAT_LIMIT_LOAD + 1e-6
            history.append(load)
    if not plan["throughput_floor"]["met"]:
        assert any("Throughput floor binding" in reason for reason in plan["why"])
    assert plan["unsafe_work_reason"]


def test_zero_work_fraction_stops_station_and_excludes_it_from_minimum():
    plan = optimizer.optimize_plan({"sewing": 24, "ironing": 35, "finishing": 24})
    assert any(station["station_id"] == "ironing" for station in plan["stopped_stations"])
    assert "ironing" not in plan["station_output"]
    assert plan["throughput_floor"]["met"] is False
    assert plan["throughput_floor"]["limiting_station"] == "ironing"
    assert plan["throughput_floor"]["binding_constraint"] == "station stopped (zero work fraction)"
    assert plan["throughput_floor"]["baseline_bottleneck_rate_pieces_per_hour"] == pytest.approx(25.2)
    assert plan["throughput_floor"]["required_rate_pieces_per_hour"] == pytest.approx(22.68)
    assert all(
        item["station_id"] != "ironing"
        for slot in plan["slots"]
        for item in slot["assignments"]
    )


def test_previous_three_slots_are_included_in_first_window():
    _, workers = optimizer.load_inputs()
    history = {worker["id"]: [1.5, 1.5, 1.5] for worker in workers}
    plan = optimizer.optimize_plan(
        {"sewing": 24, "ironing": 24, "finishing": 24},
        previous_loads=history,
    )
    assert plan["slots"][0]["assignments"] == []


def test_penalty_exceeds_maximum_possible_horizon_output():
    assert optimizer.heat_penalty_dominates_output()
    assert settings.HEAT_PENALTY_PER_UNIT > optimizer.max_possible_output_pieces()


def test_zero_skill_worker_is_never_assigned(monkeypatch):
    stations, workers = copy.deepcopy(optimizer.load_inputs())
    worker_id = workers[0]["id"]
    workers[0]["skills"]["collar"] = 0
    monkeypatch.setattr(optimizer, "load_inputs", lambda: (stations, workers))
    plan = optimizer.optimize_plan({"sewing": 24, "ironing": 24, "finishing": 24})
    assert all(
        not (item["worker_id"] == worker_id and item["station_id"] == "collar")
        for slot in plan["slots"]
        for item in slot["assignments"]
    )


def test_solver_failure_returns_all_rest_safe_fallback(monkeypatch):
    monkeypatch.setattr(
        optimizer.cp_model.CpSolver,
        "Solve",
        lambda self, model: optimizer.cp_model.UNKNOWN,
    )
    plan = optimizer.optimize_plan({"sewing": 24, "ironing": 24, "finishing": 24})
    assert plan["solver_status"] == "fallback"
    assert all(not slot["assignments"] for slot in plan["slots"])
    assert all(
        item["max_window_load"] <= settings.HEAT_LIMIT_LOAD
        for item in plan["excess_exposure"].values()
    )


def test_fixed_seed_and_deterministic_time_produce_repeatable_schedule():
    zone_wbgt = {"sewing": 24, "ironing": 28, "finishing": 24}
    first = optimizer.optimize_plan(zone_wbgt)
    second = optimizer.optimize_plan(zone_wbgt)

    def signature(plan):
        return [
            sorted((item["worker_id"], item["station_id"]) for item in slot["assignments"])
            for slot in plan["slots"]
        ]

    assert first["solver_status"] == second["solver_status"]
    assert signature(first) == signature(second)


def test_stable_input_keeps_workers_on_their_station_across_slots():
    stations = [
        {"id": "collar", "zone": "sewing", "intensity": "moderate", "rate": 10},
        {"id": "ironing", "zone": "ironing", "intensity": "moderate", "rate": 10},
    ]
    workers = [
        {"id": "worker_a", "skills": {"collar": 1.0, "ironing": 1.0}},
        {"id": "worker_b", "skills": {"collar": 1.0, "ironing": 1.0}},
    ]
    baseline = optimizer.fixed_best_assignments(workers, stations)
    plan = optimizer.optimize_plan(
        {"sewing": 24, "ironing": 24},
        stations=stations,
        workers=workers,
        previous_assignments=baseline,
    )

    assert plan["solver_status"] in {"optimal", "feasible"}
    for slot in plan["slots"]:
        assignments = {
            item["worker_id"]: item["station_id"]
            for item in slot["assignments"]
        }
        assert assignments == baseline


def test_plan_respects_shift_remaining_restricted_minute_budget():
    stations, workers = optimizer.load_inputs()
    plan = optimizer.optimize_plan(
        {"sewing": 24.0, "ironing": 29.0, "finishing": 24.0},
        min_throughput_ratio=0,
        stations=stations,
        workers=workers,
        max_restricted_heat_worker_minutes=15,
    )

    assert plan["solver_status"] in {"optimal", "feasible"}
    assert plan["unsafe_worker_minutes"] <= 15
    assert plan["restricted_heat_worker_minutes_budget"] == 15
