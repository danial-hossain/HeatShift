import simulator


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


def test_seeded_temperature_profile_is_repeatable():
    assert simulator._make_profile() == simulator._make_profile()
