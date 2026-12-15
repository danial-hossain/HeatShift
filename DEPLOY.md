# Deploy HeatShift with Neon and Render

## 1. Create a Neon database

1. Create a Neon project and database.
2. Copy the pooled connection string from Neon. Keep it private; do not put it in Git or a browser variable.
3. Set Render's backend `DATABASE_URL` environment variable to that connection string. It should use `postgresql://` or `postgres://`; the backend selects `psycopg` and enables SQLAlchemy `pool_pre_ping`.
4. Tables are created automatically when the FastAPI service starts. Local runs with no `DATABASE_URL` use `data/heatshift.db`.

## 2. Deploy the FastAPI service

1. Connect the repository to Render and deploy the `heatshift-api` web service from `render.yaml`.
2. Keep the service at one instance: a single MQTT consumer runs in its FastAPI lifespan. Do not increase Uvicorn workers or Render instances without introducing a separate MQTT consumer/leader mechanism.
3. Set `DATABASE_URL` to the Neon connection string in Render's secret environment settings.
4. Render generates `ADMIN_KEY` from `render.yaml`. Copy it from the private service environment page for authorized supervisor use; never expose or commit it.
5. Set `MQTT_HOST` to `broker.hivemq.com`, `MQTT_PORT` to `1883`, and `MQTT_TOPIC` to the exact unique topic configured on the Wokwi ESP32. Keep the payload unchanged: `{"zone":"ironing","temp":<float>,"hum":<float>}`.
6. Check `https://<your-api-service>.onrender.com/health` and `/status`.

## 3. Deploy the React static site

1. Deploy the `heatshift-ui` static site from `render.yaml`.
2. Set its `VITE_API_URL` environment variable to the HTTPS URL of the deployed FastAPI service, for example `https://heatshift-api.onrender.com` (use your actual Render hostname).
3. Redeploy after setting `VITE_API_URL`; Vite embeds it at build time.
4. The backend `FRONTEND_URL` is configured for `https://heatshift-ui.onrender.com`. If Render assigns a different static-site hostname, update `FRONTEND_URL` in the API service environment to that exact origin and redeploy the API. CORS also permits local Vite development origins.
5. In Rotation Plan, enter the API's `ADMIN_KEY` to propose, approve, or override plans.

## 4. Verify deployment

- `GET /health`, `/zones`, `/workers`, `/stations`, and `/status` should return API data.
- Confirm the ironing sensor's `online` state becomes true after MQTT readings arrive and becomes offline after `SENSOR_STALE_SECONDS` (60 seconds by default) without a reading.
- Confirm `POST /plan`, `/approve`, and `/override` reject missing or incorrect `X-Admin-Key`.
- Confirm `POST /simulate` returns a proposal without creating a history/log entry.
- Run `python -m pytest -q` and `npm run build` in `frontend/` before release.

## Security and operations

Use Render's private environment settings for `ADMIN_KEY` and `DATABASE_URL`. `.env.example` contains placeholders only. Restrict Neon credentials and rotate them if exposed. CORS allows the configured frontend origin and localhost development origins only. Render's local filesystem is ephemeral; Neon is required for decision and exposure history to survive service restarts/deploys.

Render's free web service may sleep while idle. When it sleeps, the in-process MQTT listener stops; after the last stored reading ages past `SENSOR_STALE_SECONDS`, the API and UI report the sensor offline rather than presenting stale readings as live. The Live Floor's optional Demo mode is visibly simulated and display-only; it does not change planning inputs or persist readings.
