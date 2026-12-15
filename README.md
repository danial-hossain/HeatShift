# HeatShift

HeatShift is a hackathon decision-support demo for heat-aware sewing-line balancing. Every plan is a proposal for a supervisor; an approval or validated override records only its first 15-minute slot.

## Files and responsibilities

- `config.py`, `heat_model.py`: existing work/rest placeholders and indoor WBGT estimate. Do not treat the thresholds as occupational guidance.
- `settings.py`: assumptions, demo temperatures, time limits, and environment-based runtime configuration.
- `data/stations.json`, `data/workers.json`: explicitly sample station rates and skill values.
- `data/workers_crosstrained_scenario.json`: separate sample scenario adding two workers with 0.75 ironing skill; the original workers file is unchanged.
- `optimizer.py`: eight-slot OR-Tools CP-SAT planner plus a full-shift offline optimizer for the safety-matched comparison.
- `simulator.py`: seeded eight-hour comparison for both worker datasets; reports per-replan constraints and writes line-output metrics to `results/results.csv` and `results/tradeoff.csv`.
- `mqtt_listener.py`: receives the existing ESP32 payload/topic, estimates WBGT, rate-limits persistence, and runs in the API background thread.
- `fake_sensor.py`: publishes clearly simulated ironing payloads as a sensor backup.
- `database.py`: SQLAlchemy models and automatic SQLite/Neon Postgres configuration.
- `api.py`: FastAPI zones, station/worker/status data, planning, supervisor decisions, what-if, and history endpoints.
- `dashboard.py`: optional Streamlit supervisor console backed by the API.
- `frontend/`: React/Vite supervisor dashboard with eight pages and shared sidebar navigation.
- `tests/`: optimizer, API authorization, decisions, exposure persistence, and non-persisting what-if tests.

## Local setup and run order

Use Python 3.10+ and Node.js 20+.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Set a private `ADMIN_KEY` in `.env` before using the protected supervisor actions. Never commit `.env`.

1. Run the tests: `python -m pytest -q`
2. Generate comparison metrics: `python simulator.py`
3. Install/build the React app: `Set-Location frontend; npm install; npm run build`
4. Start FastAPI in one terminal: `uvicorn api:app --reload`
5. Start the dashboard in another terminal: `Set-Location frontend; npm run dev`
6. If the hardware sensor is unavailable, run `python fake_sensor.py` in a separate terminal; it sends simulated MQTT readings in the real JSON format.
7. Optional Streamlit console: `streamlit run dashboard.py`.

The API starts the MQTT listener itself by default. `ENABLE_MQTT=false` disables that listener for offline tests.

## Demo API

- `GET /zones`, `/workers`, `/stations`, `/status`, `/log`, `/metrics`
- `POST /plan`, `/approve`, and `/override` require `X-Admin-Key: <ADMIN_KEY>`.
- `POST /simulate` accepts `{"zone":"ironing","temp":36,"hum":60}` and returns a real optimizer result without saving a plan or changing exposure history.

`DATABASE_URL` selects a Postgres database; if it is empty, data is stored in `data/heatshift.db`. Tables are created at startup.

## Assumptions and limitations

- Zone heat readings are per-zone. Sewing and finishing are simulated; ironing is live only when its DHT22 reading is current (60-second stale cutoff by default). Missing/stale ironing data stops ironing rather than inventing a sensor value.
- Indoor WBGT is approximated from Stull wet-bulb and air temperature; there is no globe-temperature sensor.
- `config.py` threshold values are placeholders. The optimizer treats a zero work fraction as station closure. A 15-minute work/rest slot represents a fraction of the allowed work share.
- Station rates, skills, demo profile, one-empty-slot WIP allowance, and work/rest thresholds are assumptions for a sample project, not factory measurements or validated safety policy.
- Restricted-heat worker-minutes count work slots at a station whose placeholder work fraction is below 1. They are an exposure-time proxy, not proof of a heat-limit violation.
- Line output is the minimum cumulative station output over the shift, assuming zero opening WIP. The model's WIP allowance limits empty station slots; it does not model piece-by-piece inventory or prove that a real buffer can bridge a stoppage.
- The safety-matched comparison caps HeatShift at the table-rest baseline's restricted-heat worker-minutes and enforces the rolling heat-load cap. It is an offline full-shift optimization with the seeded temperature profile known in advance, not a result from the live 15-minute planner.
- The replan throughput floor is measured against the fixed roster's bottleneck and includes every serial stage. If a stage has zero work fraction, the stage is excluded from active scheduling but the line floor is correctly reported as unmet.
- CP-SAT uses one worker, a fixed seed, and a deterministic search budget; outputs include optimal/feasible termination counts. Reproducibility assumes the same input data and OR-Tools version.
- Simulated output is modelled from sample rates and skills. It must not be presented as measured production or guaranteed output retention.
- `results/results.csv` is generated by the simulator and ignored by Git.
