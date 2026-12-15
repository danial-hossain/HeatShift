"""Streamlit supervisor console backed entirely by the HeatShift API."""
import json
import requests
import streamlit as st

import settings


st.set_page_config(page_title="HeatShift", page_icon="🌡️", layout="wide")
st.title("HeatShift · Supervisor Console")
api_url = st.sidebar.text_input("API URL", settings.API_URL).rstrip("/")
admin_key = st.sidebar.text_input("Admin key", type="password")
headers = {"X-Admin-Key": admin_key} if admin_key else {}


def api_get(path: str):
    response = requests.get(f"{api_url}{path}", timeout=5)
    response.raise_for_status()
    return response.json()


def api_post(path: str, payload=None):
    response = requests.post(
        f"{api_url}{path}", json=payload, headers=headers, timeout=30
    )
    response.raise_for_status()
    return response.json()


try:
    zones = api_get("/zones")
    stations_data = api_get("/stations")
    workers_data = api_get("/workers")
    log_data = api_get("/log")
    metrics_data = api_get("/metrics")
except requests.RequestException as error:
    st.error(f"HeatShift API unavailable: {error}")
    st.stop()

st.caption("Sewing and finishing conditions are simulated; ironing readings come from the MQTT sensor when online.")
columns = st.columns(3)
for column, zone in zip(columns, zones):
    with column:
        color = {"green": "🟢", "yellow": "🟡", "red": "🔴"}.get(zone["status"], "⚪")
        temp = "—" if zone["temp_c"] is None else f"{zone['temp_c']:.1f}°C"
        st.metric(f"{color} {zone['zone'].title()}", f"WBGT {zone['wbgt_c']:.1f}°C", temp)
        st.caption(f"{zone['source']}; {'stale/offline' if zone['stale'] else 'current'}")

st.subheader("Line and plan")
if st.sidebar.button("Propose plan"):
    try:
        st.session_state["plan"] = api_post("/plan")
    except requests.RequestException as error:
        st.error(f"Could not create plan: {error}")

latest_plan = st.session_state.get("plan")
if latest_plan is None and log_data:
    latest_plan = log_data[0]["plan"]
if latest_plan:
    plan_slots = latest_plan.get("slots", [])
    first = plan_slots[0] if plan_slots else {"assignments": [], "rest": []}
    assigned = {item["station_id"]: item for item in first["assignments"]}
    station_cols = st.columns(len(stations_data["stations"]))
    for column, station in zip(station_cols, stations_data["stations"]):
        worker = assigned.get(station["id"])
        with column:
            st.markdown(f"**{station['id'].title()}**")
            st.write(worker["worker_id"] if worker else "WIP buffer / empty")
            st.caption("WIP buffer" if not worker else f"Skill {worker['skill']:.2f}")
    rest_names = ", ".join(first.get("rest", [])) or "None"
    st.info(f"Rest this slot: {rest_names}")
    for why in latest_plan.get("why", []):
        st.write(f"• {why}")
    if latest_plan.get("plan_id"):
        approve_col, override_col = st.columns(2)
        with approve_col:
            if st.button("Approve plan"):
                try:
                    st.success(json.dumps(api_post("/approve", {"plan_id": latest_plan["plan_id"]})))
                    st.rerun()
                except requests.RequestException as error:
                    st.error(f"Approval failed: {error}")
        with override_col:
            reason = st.text_input("Override reason", key="override_reason")
            station_ids = [station["id"] for station in stations_data["stations"]]
            override_station = st.selectbox("Change station", station_ids)
            choices = ["rest"] + [worker["id"] for worker in workers_data["workers"]]
            override_worker = st.selectbox("Assign worker", choices)
            if st.button("Submit override"):
                try:
                    result = api_post("/override", {
                        "plan_id": latest_plan["plan_id"],
                        "reason": reason,
                        "assignments": {override_station: None if override_worker == "rest" else override_worker},
                    })
                    st.success(result)
                    st.rerun()
                except requests.RequestException as error:
                    st.error(f"Override failed: {error}")
else:
    st.info("No plan is available. Enter the admin key and propose a plan.")

st.subheader("Decision log")
for entry in log_data[:10]:
    st.markdown(f"**#{entry['id']} · {entry['status']} · {entry['created_at']}**")
    if entry["reason"]:
        st.caption(entry["reason"])
    for why in entry["plan"].get("why", []):
        st.write(f"• {why}")

st.subheader("Fixed vs HeatShift")
if metrics_data["available"]:
    st.dataframe(metrics_data["results"], use_container_width=True, hide_index=True)
    st.caption(
        "Simulated from Original sample and Cross-training scenario inputs; "
        "line output is the minimum cumulative station output, not the sum across stations."
    )
    if metrics_data.get("tradeoff"):
        st.subheader("Simulated — Original sample vs Cross-training scenario throughput-floor trade-off")
        st.dataframe(metrics_data["tradeoff"], use_container_width=True, hide_index=True)
else:
    st.info("No simulation metrics yet. Run `python simulator.py` to generate them.")
