"""Publish clearly simulated ironing readings in the real sensor JSON format."""
import json
import math
import random
import time

import paho.mqtt.client as mqtt

import settings


def main() -> None:
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.connect(settings.MQTT_BROKER, settings.MQTT_PORT, keepalive=60)
    client.loop_start()
    rng = random.Random(settings.SIMULATION_SEED)
    started = time.monotonic()
    try:
        while True:
            elapsed = time.monotonic() - started
            temperature = (
                settings.FAKE_SENSOR_BASE_TEMPERATURE_C
                + settings.FAKE_SENSOR_TEMPERATURE_AMPLITUDE_C
                * math.sin(elapsed / settings.FAKE_SENSOR_PERIOD_SECONDS)
                + rng.uniform(-settings.FAKE_SENSOR_NOISE_C, settings.FAKE_SENSOR_NOISE_C)
            )
            payload = {
                "zone": "ironing",
                "temp": round(temperature, 2),
                "hum": round(settings.SIMULATED_RELATIVE_HUMIDITY_PERCENT + rng.uniform(-1, 1), 1),
            }
            client.publish(settings.MQTT_TOPIC, json.dumps(payload), qos=0)
            print(f"SIMULATED publish {settings.MQTT_TOPIC}: {payload}")
            time.sleep(2)
    except KeyboardInterrupt:
        pass
    finally:
        client.loop_stop()
        client.disconnect()


if __name__ == "__main__":
    main()
