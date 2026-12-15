"""Runtime settings and explicitly documented demo assumptions."""
import math
import os

from dotenv import load_dotenv

load_dotenv()

# Assumption: each optimization horizon contains eight 15-minute slots (two hours).
SLOT_MINUTES = 15
HORIZON_SLOTS = 8
SLOT_HOURS = SLOT_MINUTES / 60

# Assumption: use four load units as the rolling one-hour limit from the project brief.
HEAT_WINDOW_SLOTS = 4
HEAT_LIMIT_LOAD = 4.0
HEAT_LOAD_SCALE = 1000
OUTPUT_SCALE = 1000
# Assumption: keep at least 90% of the fixed best-skill baseline bottleneck when feasible.
MIN_THROUGHPUT_RATIO = 0.90

# Assumption: the project brief's penalty is 1000 pieces per excess load unit.
HEAT_PENALTY_PER_UNIT = 1000

# Assumption: allow one empty slot per station in an eight-slot horizon.
WIP_EMPTY_ALLOWANCE = 1
# Assumption: penalize each unavoidable extra empty slot by 1000 pieces.
WIP_EXTRA_EMPTY_PENALTY = 1000

# Assumption: CP-SAT has at most ten seconds for each optimization unless overridden.
try:
    SOLVER_TIME_LIMIT_SECONDS = float(os.getenv("SOLVER_TIME_LIMIT_S", "10"))
except ValueError as error:
    raise ValueError("SOLVER_TIME_LIMIT_S must be a positive finite number.") from error
if not math.isfinite(SOLVER_TIME_LIMIT_SECONDS) or SOLVER_TIME_LIMIT_SECONDS <= 0:
    raise ValueError("SOLVER_TIME_LIMIT_S must be a positive finite number.")

# Assumption: no/stale ironing sensor data means stop the ironing station until data returns.
UNKNOWN_ZONE_WBGT_C = 40.0
# Assumption: synthetic API/demo temperatures are clearly identified as simulated.
SIMULATED_ZONE_TEMPERATURES_C = {"sewing": 29.0, "finishing": 30.0}
SIMULATED_RELATIVE_HUMIDITY_PERCENT = 60.0
# Assumption: demo shift starts at 10:00 and reaches its heat peak at 15:00.
SIMULATION_SHIFT_START_HOUR = 10
SIMULATION_PEAK_HOUR = 15
SIMULATION_HOURS = 8
SIMULATION_SEED = 42
# Assumption: the temperature profile falls to its minimum four hours from the peak.
SIMULATION_PROFILE_HALF_WIDTH_HOURS = 4.0
# Assumption: seeded shift temperature ranges are only for illustrative simulator data.
SIMULATION_ZONE_TEMPERATURE_RANGES_C = {
    "ironing": (28.0, 38.0),
    "finishing": (28.0, 33.0),
    "sewing": (28.0, 30.0),
}
# Assumption: seeded sensor noise is uniformly distributed within this range.
SIMULATION_TEMPERATURE_NOISE_C = 0.3
# Assumption: fake MQTT backup starts near 33 C, varies by 3 C, and oscillates over five minutes.
FAKE_SENSOR_BASE_TEMPERATURE_C = 33.0
FAKE_SENSOR_TEMPERATURE_AMPLITUDE_C = 3.0
FAKE_SENSOR_PERIOD_SECONDS = 300.0
# Assumption: fake MQTT temperature noise is uniformly distributed within 0.15 C.
FAKE_SENSOR_NOISE_C = 0.15
# Assumption: count every physical work minute in a station whose table work fraction is below 1 as heat-exposed.
UNSAFE_WORK_FRACTION_THRESHOLD = 1.0
CP_RANDOM_SEED = 42
# Assumption: use one CP-SAT worker for repeatable seeded demo runs.
CP_NUM_SEARCH_WORKERS = 1
# Assumption: use a deterministic CP-SAT search budget so wall-clock timing does not choose the incumbent.
CP_DETERMINISTIC_TIME_LIMIT = 0.5
# Assumption: compare these four minimum-throughput floors in the seeded trade-off study.
SIMULATION_THROUGHPUT_RATIOS = (1.00, 0.95, 0.90, 0.85)

# Assumption: readings older than one minute are offline; sampling is rate-limited to 10 seconds.
SENSOR_STALE_SECONDS = int(os.getenv("SENSOR_STALE_SECONDS", "60"))
SENSOR_SAVE_INTERVAL_SECONDS = 10
MQTT_HOST = os.getenv("MQTT_HOST", os.getenv("MQTT_BROKER", "broker.hivemq.com"))
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_TOPIC = os.getenv("MQTT_TOPIC", "heatshift-aust-danial/line3/ironing")
ENABLE_MQTT = os.getenv("ENABLE_MQTT", "true").lower() == "true"

# Assumption: CORS permits the deployed UI origin and standard local Vite development origins.
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")
CORS_ORIGINS = list(dict.fromkeys([
    FRONTEND_URL,
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
]))
ADMIN_KEY = os.getenv("ADMIN_KEY", "")
DATABASE_URL = os.getenv("DATABASE_URL", "")
API_URL = os.getenv("API_URL", "http://localhost:8000")
