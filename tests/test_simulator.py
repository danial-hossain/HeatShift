import simulator
import optimizer
import pytest
import settings


def test_fixed_table_rest_staggers_breaks_without_exceeding_hour_allowance():
    stations = [
        {
            "id": f"station_{index}",
            "zone": "sewing",
            "intensity": "moderate",
            "rate": 40,
        }
        for index in range(4)
    ]
    workers = [
        {
            "id": f"worker_{index}",
            "skills": {f"station_{index}": 1.0},
        }
        for index in range(4)
    ]
    roster = {
        f"worker_{index}": f"station_{index}"
        for index in range(4)
    }
    profile = [
        {"wbgt": {"sewing": 29.0}}
        for _ in range(4)
    ]

    schedule = simulator._fixed_schedule(
        profile,
        stations,
        workers,
        roster,
        with_table_rest=True,
    )

    assert all(len(slot) == 2 for slot in schedule)
    working_slots = {
        worker["id"]: sum(
            any(assignment["worker_id"] == worker["id"] for assignment in slot)
            for slot in schedule
        )
        for worker in workers
    }
    assert set(working_slots.values()) == {2}
    assert len({
        tuple(
            slot_index
            for slot_index, slot in enumerate(schedule)
            if any(assignment["worker_id"] == worker_id for assignment in slot)
        )
        for worker_id in working_slots
    }) == 2


def test_table_rest_sensitivity_changes_allowed_work_slots():
    stations = [
        {"id": "ironing", "zone": "ironing", "intensity": "heavy", "rate": 28},
    ]
    workers = [{"id": "worker", "skills": {"ironing": 1.0}}]
    roster = {"worker": "ironing"}
    profile = [{"wbgt": {"ironing": 28.0}}] * 8

    less_strict = simulator._fixed_schedule(
        profile, stations, workers, roster, True, table_rest_strictness=0.75
    )
    more_strict = simulator._fixed_schedule(
        profile, stations, workers, roster, True, table_rest_strictness=1.25
    )

    assert sum(bool(slot) for slot in less_strict) > sum(bool(slot) for slot in more_strict)


def test_less_strict_table_never_reopens_a_stopped_station():
    stations = [
        {"id": "ironing", "zone": "ironing", "intensity": "heavy", "rate": 28},
    ]
    workers = [{"id": "worker", "skills": {"ironing": 1.0}}]
    profile = [{"wbgt": {"ironing": 35.0}}] * 8

    schedule = simulator._fixed_schedule(
        profile,
        stations,
        workers,
        {"worker": "ironing"},
        True,
        table_rest_strictness=0.75,
    )

    assert all(not slot for slot in schedule)


def test_seeded_temperature_profile_is_repeatable():
    assert simulator._make_profile() == simulator._make_profile()


def test_line_output_is_bottleneck_not_sum_of_station_output():
    stations = [
        {"id": "upstream", "zone": "sewing", "intensity": "moderate", "rate": 40},
        {"id": "ironing", "zone": "ironing", "intensity": "heavy", "rate": 28},
    ]
    schedule = [
        [
            {"station_id": "upstream", "output_pieces": 80, "work_fraction": 1.0},
            {"station_id": "ironing", "output_pieces": 40, "work_fraction": 0.5},
        ]
    ]
    profile = [{"temperatures_c": {"ironing": 30}, "wbgt": {"ironing": 29}}]

    metrics = simulator._metrics("fixed_no_rest", schedule, stations, profile)

    assert metrics["line_output_pieces"] == 40
    assert metrics["bottleneck_pieces_per_hour"] == 160
    assert "total_pieces" not in metrics


def test_cross_training_scenario_has_two_added_ironing_workers():
    base_stations, base_workers = optimizer.load_inputs()
    _, scenario_workers = optimizer.load_inputs(
        optimizer.DATA_DIR / "workers_crosstrained_scenario.json"
    )
    base_ironing_count = sum(worker["skills"].get("ironing", 0) > 0 for worker in base_workers)
    scenario_ironing_count = sum(
        worker["skills"].get("ironing", 0) > 0 for worker in scenario_workers
    )

    assert len(scenario_workers) == len(base_workers) + 2
    assert scenario_ironing_count == base_ironing_count + 2
    assert all(
        worker["skills"]["ironing"] == 0.75
        for worker in scenario_workers[-2:]
    )
    assert base_stations


def test_shift_optimizer_respects_safety_budget_and_returns_bottleneck_output():
    stations, workers = optimizer.load_inputs()
    profile = [{"sewing": 24.0, "ironing": 29.0, "finishing": 24.0}] * 4
    plan = optimizer.optimize_shift(
        profile,
        workers,
        stations,
        restricted_heat_worker_minutes=30,
        time_limit_seconds=3,
    )

    assert plan["solver_status"] in {"optimal", "feasible"}
    assert plan["restricted_heat_worker_minutes"] <= 30
    assert plan["line_output_pieces"] == pytest.approx(
        min(plan["station_output"].values())
    )


def test_rolling_planner_does_not_peek_at_future_temperature_slots():
    stations, workers = optimizer.load_inputs()
    first = {"sewing": 24.0, "ironing": 28.0, "finishing": 24.0}
    profiles = [
        [{"wbgt": first}, {"wbgt": {"sewing": 24.0, "ironing": 35.0, "finishing": 24.0}}],
        [{"wbgt": first}, {"wbgt": {"sewing": 24.0, "ironing": 24.0, "finishing": 24.0}}],
    ]
    first_slot_signatures = []
    for profile in profiles:
        schedule, _, _, _ = simulator._run_heatshift(
            profile,
            stations,
            workers,
            0.0,
            restricted_heat_worker_minutes_budget=30,
        )
        first_slot_signatures.append(
            sorted(
                (item["worker_id"], item["station_id"])
                for item in schedule[0]
            )
        )

    assert first_slot_signatures[0] == first_slot_signatures[1]
