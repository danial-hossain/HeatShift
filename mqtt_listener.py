"""MQTT receiver for the existing ironing sensor topic and JSON payload."""
from __future__ import annotations

import json
import logging
import math
import re
import socket
import threading
import uuid
from datetime import timedelta

import paho.mqtt.client as mqtt
from sqlalchemy import select

import database
import heat_model
import settings

logger = logging.getLogger(__name__)
TOPIC = settings.MQTT_TOPIC
_client: mqtt.Client | None = None
_client_lock = threading.Lock()


def make_client_id(hostname: str | None = None) -> str:
    host = hostname or socket.gethostname()
    safe_host = re.sub(r"[^A-Za-z0-9.-]", "-", host)[:48] or "unknown-host"
    return f"heatshift-api-{safe_host}-{uuid.uuid4().hex[:10]}"


def on_connect(client, userdata, flags, reason_code, properties=None):
    if reason_code == 0:
        logger.info("MQTT connected successfully: reason_code=%s", reason_code)
        result, mid = client.subscribe(settings.MQTT_TOPIC)
        logger.info(
            "MQTT subscribe requested: topic=%s mid=%s result=%s reason_code=%s",
            settings.MQTT_TOPIC,
            mid,
            result,
            reason_code,
        )
    else:
        logger.error("MQTT connection rejected: reason_code=%s", reason_code)


def on_disconnect(client, userdata, disconnect_flags, reason_code, properties=None):
    log = logger.info if reason_code == 0 else logger.warning
    log("MQTT disconnected: reason_code=%s", reason_code)


def on_subscribe(client, userdata, mid, reason_code_list, properties=None):
    logger.info(
        "MQTT subscription acknowledged: topic=%s mid=%s reason_code=%s",
        settings.MQTT_TOPIC,
        mid,
        ", ".join(str(reason_code) for reason_code in reason_code_list),
    )


def on_message(client, userdata, msg):
    try:
        data = json.loads(msg.payload.decode("utf-8"))
        zone = data["zone"]
        temp = float(data["temp"])
        humidity = float(data["hum"])
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        logger.warning("Ignoring invalid sensor payload: %s", error)
        return
    if zone != "ironing" or not math.isfinite(temp) or not math.isfinite(humidity):
        logger.warning("Ignoring out-of-range sensor data for zone %r", zone)
        return
    if not -20 <= temp <= 50 or not 5 <= humidity <= 99:
        logger.warning("Ignoring sensor data outside the WBGT approximation range")
        return

    session = database.SessionLocal()
    try:
        now = database.utc_now()
        latest = session.scalar(
            select(database.SensorReading)
            .where(database.SensorReading.zone == zone)
            .order_by(database.SensorReading.recorded_at.desc())
            .limit(1)
        )
        if latest and (now - latest.recorded_at.replace(tzinfo=now.tzinfo)) < timedelta(
            seconds=settings.SENSOR_SAVE_INTERVAL_SECONDS
        ):
            logger.debug("Rate-limited sensor reading for %s", zone)
            return
        session.add(database.SensorReading(
            zone=zone,
            temp_c=temp,
            humidity_percent=humidity,
            wbgt_c=heat_model.approx_wbgt(temp, humidity),
            source="mqtt",
            recorded_at=now,
        ))
        session.commit()
        logger.info("Saved %s reading: %.1f°C, %.1f%% RH", zone, temp, humidity)
    except Exception:
        session.rollback()
        logger.exception("Could not save MQTT sensor reading")
    finally:
        session.close()


def start_listener() -> mqtt.Client:
    """Start the single-process MQTT network loop without blocking API startup."""
    global _client
    with _client_lock:
        if _client is not None:
            return _client
        client_id = make_client_id()
        client = mqtt.Client(
            mqtt.CallbackAPIVersion.VERSION2,
            client_id=client_id,
        )
        client.on_connect = on_connect
        client.on_disconnect = on_disconnect
        client.on_subscribe = on_subscribe
        client.on_message = on_message
        client.reconnect_delay_set(min_delay=1, max_delay=120)
        logger.info(
            "Starting MQTT listener: client_id=%s host=%s port=%s topic=%s reconnect_backoff=1-120s",
            client_id,
            settings.MQTT_HOST,
            settings.MQTT_PORT,
            settings.MQTT_TOPIC,
        )
        client.connect_async(settings.MQTT_HOST, settings.MQTT_PORT, keepalive=60)
        client.loop_start()
        _client = client
        return client


def is_connected() -> bool:
    with _client_lock:
        return _client is not None and _client.is_connected()


def stop_listener() -> None:
    global _client
    with _client_lock:
        if _client is not None:
            _client.loop_stop()
            _client.disconnect()
            _client = None


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    database.init_db()
    start_listener()
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        stop_listener()
