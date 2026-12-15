import pytest
from fastapi.testclient import TestClient
from datetime import timedelta

import database
import settings
from api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    db_path = tmp_path / "heatshift-test.db"
    database.configure_database(f"sqlite:///{db_path.as_posix()}")
    database.Base.metadata.drop_all(bind=database.engine)
    database.init_db()
    monkeypatch.setattr(settings, "ADMIN_KEY", "test-admin-key")
    monkeypatch.setattr(settings, "ENABLE_MQTT", False)
    with TestClient(app) as test_client:
        yield test_client
    database.engine.dispose()


def _propose(client):
    response = client.post("/plan", headers={"X-Admin-Key": "test-admin-key"})
    assert response.status_code == 200
    return response.json()


def test_approve_records_exposure_and_requires_admin(client):
    unauthorized = client.post("/plan")
    assert unauthorized.status_code == 401
    plan = _propose(client)
    response = client.post(
        "/approve",
        headers={"X-Admin-Key": "test-admin-key"},
        json={"plan_id": plan["plan_id"]},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "approved"
    with database.SessionLocal() as session:
        exposures = session.query(database.WorkerExposure).all()
    assert len(exposures) == 8
    assert client.get("/log").json()[0]["status"] == "approved"
    database_path = database.engine.url.database
    database.configure_database(f"sqlite:///{database_path}")
    database.init_db()
    assert client.get("/log").json()[0]["status"] == "approved"


def test_override_validates_and_persists_reason_and_rest(client):
    assert client.post("/approve", json={"plan_id": 1}).status_code == 401
    plan = _propose(client)
    stations = client.get("/stations").json()["stations"]
    assert client.post(
        "/override",
        json={"plan_id": plan["plan_id"], "reason": "Not authorized", "assignments": {}},
    ).status_code == 401
    response = client.post(
        "/override",
        headers={"X-Admin-Key": "test-admin-key"},
        json={
            "plan_id": plan["plan_id"],
            "reason": "Supervisor pauses all stations for the demonstration.",
            "assignments": {station["id"]: None for station in stations},
        },
    )
    assert response.status_code == 200
    assert response.json()["status"] == "overridden"
    record = client.get("/log").json()[0]
    assert record["reason"] == "Supervisor pauses all stations for the demonstration."
    assert all(not slot["assignments"] for slot in record["plan"]["slots"][:1])
    assert record["plan"]["solver_status"] == "supervisor_override"
    for station_id, output in record["plan"]["station_output"].items():
        expected = sum(
            item["output_pieces"]
            for slot in record["plan"]["slots"]
            for item in slot["assignments"]
            if item["station_id"] == station_id
        )
        assert output == pytest.approx(expected)
    assert sum(worker["today_rest_minutes"] for worker in client.get("/workers").json()["workers"]) == 8 * 15


def test_what_if_does_not_save_plan_or_exposure(client):
    initial_log = client.get("/log").json()
    response = client.post("/simulate", json={"zone": "ironing", "temp": 29, "hum": 60})
    assert response.status_code == 200
    assert response.json()["simulation_only"] is True
    assert client.get("/log").json() == initial_log
    with database.SessionLocal() as session:
        assert session.query(database.WorkerExposure).count() == 0
        assert session.query(database.Decision).count() == 0


def test_stale_sensor_is_offline_and_plan_stops_ironing(client):
    with database.SessionLocal() as session:
        session.add(database.SensorReading(
            zone="ironing",
            temp_c=29,
            humidity_percent=60,
            wbgt_c=28,
            source="mqtt",
            recorded_at=database.utc_now() - timedelta(seconds=settings.SENSOR_STALE_SECONDS + 1),
        ))
        session.commit()

    status = client.get("/status").json()
    assert status["sensor"]["online"] is False
    assert status["sensor"]["stale"] is True
    assert status["sensor"]["last_seen"] is not None

    plan = _propose(client)
    assert any(item["station_id"] == "ironing" for item in plan["stopped_stations"])


def test_health_reports_database_mqtt_and_last_reading(client):
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {
        "status": "ok",
        "database": "sqlite",
        "mqtt_connected": False,
        "last_reading_time": None,
    }


def test_demo_sensor_is_labeled_and_does_not_save_readings(client):
    response = client.get("/demo/ironing")
    assert response.status_code == 200
    reading = response.json()
    assert reading["simulated"] is True
    assert reading["source"] == "SIMULATED demo"
    assert reading["zone"] == "ironing"
    with database.SessionLocal() as session:
        assert session.query(database.SensorReading).count() == 0
        assert session.query(database.WorkerExposure).count() == 0


def test_plan_rationales_match_first_slot_assignments(client):
    plan = _propose(client)
    shown = {
        item["worker_id"]: item["station_id"]
        for item in plan["slots"][0]["assignments"]
    }
    changes = {item["worker_id"]: item for item in plan["changes"]}
    worker_lines = {
        line.split(":", 1)[0]: line
        for line in plan["why"]
        if line.split(":", 1)[0] in {worker["id"] for worker in plan["workers"]}
    } if "workers" in plan else {
        line.split(":", 1)[0]: line
        for line in plan["why"]
        if line.startswith("worker_")
    }

    assert set(worker_lines) == set(changes)
    for worker_id, line in worker_lines.items():
        actual_station = shown.get(worker_id)
        change = changes[worker_id]
        assert change["to_station"] == actual_station
        assert change["from_station"] != actual_station
        if actual_station is None:
            assert "rest" in line.lower()
        else:
            assert f"→ {actual_station};" in line


def test_method_endpoint_exposes_the_unchanged_wbgt_formula(client):
    response = client.get("/method")
    assert response.status_code == 200
    data = response.json()
    assert data["wbgt"]["weights"] == {"wet_bulb": 0.7, "air_temperature": 0.3}
    assert data["wbgt"]["radiant_or_steam_adjustment"] is False
    assert data["work_rest_limits_are_placeholders"] is True
    assert data["wbgt"]["missing_sensor_wbgt_c"] == settings.UNKNOWN_ZONE_WBGT_C


def test_workers_have_sample_names_and_current_status(client):
    response = client.get("/workers")
    assert response.status_code == 200
    data = response.json()
    worker = data["workers"][0]
    assert data["display_name_label"] == "Sample workers"
    assert worker["display_name"].startswith("Sample worker ")
    assert worker["id"] == "worker_01"
    assert worker["current_status"] == "unknown"


def test_readings_endpoint_returns_recent_sensor_data(client):
    with database.SessionLocal() as session:
        session.add(database.SensorReading(
            zone="ironing",
            temp_c=31,
            humidity_percent=60,
            wbgt_c=29,
            source="mqtt",
            recorded_at=database.utc_now(),
        ))
        session.commit()

    response = client.get("/readings?zone=ironing&minutes=60")

    assert response.status_code == 200
    assert response.json()["readings"][0]["wbgt_c"] == 29
