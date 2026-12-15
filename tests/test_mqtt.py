import json
from types import SimpleNamespace

import database
import mqtt_listener
from heat_model import approx_wbgt


def test_mqtt_client_ids_are_unique_per_process():
    client_ids = {
        mqtt_listener.make_client_id("line-3-local")
        for _ in range(10)
    }

    assert len(client_ids) == 10
    assert all(
        client_id.startswith("heatshift-api-line-3-local-")
        for client_id in client_ids
    )


def test_sensor_payload_is_saved_and_rate_limited(tmp_path):
    db_path = tmp_path / "sensor-test.db"
    database.configure_database(f"sqlite:///{db_path.as_posix()}")
    database.Base.metadata.drop_all(bind=database.engine)
    database.init_db()
    payload = json.dumps({"zone": "ironing", "temp": 27.8, "hum": 40.0}).encode()
    message = SimpleNamespace(payload=payload)

    mqtt_listener.on_message(None, None, message)
    mqtt_listener.on_message(None, None, message)

    with database.SessionLocal() as session:
        readings = session.query(database.SensorReading).all()
    assert len(readings) == 1
    assert readings[0].zone == "ironing"
    assert readings[0].wbgt_c == approx_wbgt(27.8, 40.0)
    database.engine.dispose()
