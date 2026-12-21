import { Component, Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, ArrowRight, BarChart3, CalendarDays, Check,
  ChevronDown, CircleHelp, ClipboardList, Clock3, Cloud, Coffee, Cpu,
  Database, Download, Flame, Gauge, House, Info, Layers, Menu, RefreshCw, Search,
  Server, ShieldCheck, SlidersHorizontal, Thermometer, Users, Waves, Wifi,
  WifiOff, X, Zap, Shirt,
} from "lucide-react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, ReferenceArea,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import PlanTimeline, { firstSlotRationales } from "./components/PlanTimeline.jsx";
import { countHorizonMoves } from "./components/planTimelineModel.js";
import {
  CloudMqtt, DatabaseCylinder, Esp32Board, HeatGauge, LaptopDashboard,
  OptimizerGear, ServerStack, StationIllustration, WorkerAvatar,
} from "./illustrations/index.jsx";

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
const LazyFactoryScene = lazy(() => import("./twin/FactoryScene.jsx"));
const LazyFactoryPreview = lazy(() => import("./twin/FactoryScene.jsx").then((mod) => ({ default: mod.FactoryPreview })));
async function api(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail || `API request failed (${response.status})`);
  return body;
}

function useResource(path, refresh = 0, interval = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    let lastIssue;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await api(path);
        setData(result);
        setLoading(false);
        return result;
      } catch (issue) {
        lastIssue = issue;
        if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 750 * (attempt + 1)));
      }
    }
    setError(lastIssue?.message || "Unable to reach the API.");
    setLoading(false);
    return null;
  }, [path]);
  useEffect(() => {
    load();
    if (!interval) return undefined;
    const timer = window.setInterval(load, interval);
    return () => window.clearInterval(timer);
  }, [load, interval, refresh]);
  return { data, error, loading, reload: load };
}

function PageTitle({ eyebrow, title, note, actions }) {
  return (
    <header className="page-header">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
      </div>
      <div className="header-actions">
        {note && <p className="page-note">{note}</p>}
        {actions}
      </div>
    </header>
  );
}

function SkeletonGrid({ count = 3 }) {
  return <div className="loading-grid">{Array.from({ length: count }, (_, index) => <div className="skeleton" key={index} />)}</div>;
}

function isNetworkOrWakeupError(error) {
  return /failed to fetch|networkerror|unable to reach|load failed|502|503|504/i.test(String(error || ""));
}

function ErrorNotice({ error }) {
  if (!error) return null;
  const waking = isNetworkOrWakeupError(error);
  return (
    <div className="notice error" role="alert">
      <AlertTriangle size={18} />
      <span>
        {waking && <><strong>Waking up server…</strong> Retried automatically. </>}
        {error}
      </span>
    </div>
  );
}

function EmptyState({ children }) {
  return <div className="empty-state">{children}</div>;
}

function displayName(worker) {
  return worker?.display_name || worker?.id || "Unassigned";
}

function getWorkFraction(wbgt, intensity, method) {
  if (!Number.isFinite(Number(wbgt))) return 1;
  const rows = method?.work_rest_table?.[intensity] || [];
  for (const [threshold, fraction] of rows) {
    if (Number(wbgt) <= Number(threshold)) return Number(fraction);
  }
  return 0;
}

function stationRisk(fraction) {
  if (fraction <= 0) return "stopped";
  if (fraction < 0.5) return "danger";
  if (fraction < 1) return "caution";
  return "safe";
}

function planSnapshotZone(plan, zoneName) {
  return plan?.zone_data?.find((zone) => zone.zone === zoneName);
}

function planSnapshotText(plan, zoneName) {
  const snapshot = planSnapshotZone(plan, zoneName);
  if (!plan || !snapshot) return null;
  const timestamp = plan.decision_created_at ? new Date(plan.decision_created_at) : null;
  const time = timestamp && !Number.isNaN(timestamp.getTime())
    ? timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
    : "--:--";
  return `From plan #${plan.plan_id ?? "—"} at ${time} · ${zoneName} ${Number(snapshot.wbgt_c).toFixed(1)}°C`;
}

function stationConditionsChanged(station, liveZones, plan, method) {
  const liveZone = liveZones.find((zone) => zone.zone === station.zone);
  const snapshot = planSnapshotZone(plan, station.zone);
  if (!liveZone || !snapshot || !(liveZone.online === true || liveZone.simulated === true)) return false;
  const liveLevel = stationRisk(getWorkFraction(liveZone.wbgt_c, station.intensity, method));
  const plannedLevel = stationRisk(getWorkFraction(snapshot.wbgt_c, station.intensity, method));
  return liveLevel !== plannedLevel;
}

function hasConditionsChanged(stations, liveZones, plan, method) {
  return Boolean(plan?.zone_data?.length)
    && stations.some((station) => stationConditionsChanged(station, liveZones, plan, method));
}

function titleCase(value = "") {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function WbgtHint({ zone, method }) {
  const model = method?.wbgt;
  const label = zone?.temp_c == null
    ? `Fail-safe WBGT ${Number(zone?.wbgt_c).toFixed(1)} degrees. ${model?.explanation || "No live sensor reading."}`
    : `${model?.formula || "WBGT estimate from air temperature and humidity."} It does not include a separate radiant or steam adjustment.`;
  return (
    <span className="tooltip-wrap" role="img" tabIndex={0} aria-label={label} title={label}>
      <CircleHelp size={13} />
    </span>
  );
}

function ZoneStrip({ zones, method }) {
  if (!zones?.length) return <EmptyState>Zone readings are not available yet.</EmptyState>;
  return (
    <div className="zone-strip">
      {zones.map((zone) => {
        const intensity = zone.zone === "ironing" ? "heavy" : "moderate";
        const fraction = getWorkFraction(zone.wbgt_c, intensity, method);
        const risk = stationRisk(fraction);
        const provenance = zone.simulated ? "simulated" : zone.online ? "live" : "offline";
        return (
          <div className={`zone-chip ${risk}`} key={zone.zone}>
            <span>{zone.zone} · {Number(zone.wbgt_c).toFixed(1)}° WBGT <WbgtHint zone={zone} method={method} /></span>
            <small>{provenance}</small>
          </div>
        );
      })}
    </div>
  );
}

function estimateWipRate(stoppedStation, stations, plan, workers, method) {
  const index = stations.findIndex((station) => station.id === stoppedStation.id);
  if (index <= 0) return 0;
  const slotCount = plan?.slots?.length || 8;
  const hours = slotCount * Number(method?.slot_minutes || 15) / 60;
  const rates = stations.slice(0, index).map((station) => {
    const plannedOutput = plan?.station_output?.[station.id];
    if (Number.isFinite(Number(plannedOutput)) && plannedOutput !== undefined) {
      return Number(plannedOutput) / hours;
    }
    const scheduledOutput = (plan?.slots || []).flatMap((slot) => slot.assignments || [])
      .filter((assignment) => assignment.station_id === station.id)
      .reduce((sum, assignment) => sum + Number(assignment.output_pieces || 0), 0);
    if (scheduledOutput) return scheduledOutput / hours;
    const bestSkill = Math.max(0, ...workers.map((worker) => Number(worker.skills?.[station.id] || 0)));
    return Number(station.rate || 0) * bestSkill;
  });
  return rates.length ? Math.max(0, Math.min(...rates)) : 0;
}

function StoppedStationBanner({ station, stations, plan, workers, method }) {
  if (!station) return null;
  const wipRate = estimateWipRate(station, stations, plan, workers, method);
  const label = titleCase(station.id);
  const provenance = plan?.plan_id ? planSnapshotText(plan, station.zone) : null;
  return (
    <div className="stopped-banner" role="alert">
      <Flame size={22} aria-hidden="true" />
      <div>
        <strong>{label} stopped — WBGT above safe limit.</strong>
        <p>WIP will build up before {station.id}.</p>
        <p>Expected WIP build-up: <b>{wipRate.toFixed(1)} garments/hour</b>.</p>
        <p>Suggested actions: add cooling/fans, move {station.id} to a cooler time.</p>
        {provenance && <p className="plan-provenance">{provenance}</p>}
      </div>
    </div>
  );
}

function SensorOfflineBanner({ zone, onWhatIf }) {
  if (!zone || zone.online !== false) return null;
  const parsedLastSeen = zone.last_seen ? new Date(zone.last_seen) : null;
  const lastSeenTime = parsedLastSeen && !Number.isNaN(parsedLastSeen.getTime())
    ? parsedLastSeen.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
    : null;
  return (
    <div className="stopped-banner sensor-offline-banner" role="alert">
      <WifiOff size={22} aria-hidden="true" />
      <div>
        <strong>{lastSeenTime
          ? `Sensor offline — using last reading from ${lastSeenTime}`
          : "Sensor offline — no last reading available"}</strong>
        <p>Stale readings are shown for context only; the plan treats the sensor as unsafe and keeps ironing stopped until fresh data returns.</p>
      </div>
      <button className="button primary" type="button" onClick={onWhatIf}>Use What-if instead</button>
    </div>
  );
}

function getStoppedStation(stations, zones, method) {
  return stations.find((station) => {
    const zone = zones?.find((item) => item.zone === station.zone);
    return zone && getWorkFraction(zone.wbgt_c, station.intensity, method) === 0;
  }) || null;
}

function FloorDiagram({ stations, zones, plan, workers, method }) {
  const assignments = plan?.slots?.[0]?.assignments || [];
  const assignmentByStation = new Map(assignments.map((item) => [item.station_id, item]));
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  if (!stations.length) return <EmptyState>Station definitions are not available from the API.</EmptyState>;
  return (
    <section className="card line-card">
      <div className="section-heading">
        <div><h2>Line 3 · who is where right now</h2><p>Current first-slot proposal · Sample workers</p></div>
        <span className="pill neutral">15-minute slots</span>
      </div>
      <div className="station-flow">
        {stations.map((station, index) => {
          const assignment = assignmentByStation.get(station.id);
          const zone = zones?.find((item) => item.zone === station.zone);
          const fraction = zone
            ? method
              ? getWorkFraction(zone.wbgt_c, station.intensity, method)
              : Number(assignment?.work_fraction ?? 1)
            : Number(assignment?.work_fraction ?? 1);
          const risk = stationRisk(fraction);
          const worker = assignment ? workerById.get(assignment.worker_id) : null;
          const changed = (plan?.changes || []).some((change) => change.worker_id === assignment?.worker_id);
          return (
            <div className="station-unit" key={station.id}>
              <article className={`station-card ${station.zone === "ironing" && fraction < 1 ? "hot" : ""}`}>
                <div className="station-top">
                  <span className="station-name">{station.id}</span>
                  <span className={`pill ${risk}`}>{risk.toUpperCase()}</span>
                </div>
                <div className="station-art"><StationIllustration station={station} hot={fraction < 1} /></div>
                <div className="station-worker">
                  {worker
                    ? <WorkerAvatar id={worker.id} name={displayName(worker)} size={35} />
                    : <Coffee size={18} aria-hidden="true" />}
                  <span>
                    <strong>{worker ? displayName(worker) : fraction === 0 ? "Station stopped" : "WIP buffer"}</strong>
                    <small>{worker ? `${changed ? "Swap in · " : ""}${station.id} · skill ${Number(assignment.skill).toFixed(2)}` : fraction === 0 ? "WBGT above safe limit" : "No worker assigned this slot"}</small>
                  </span>
                </div>
                {station.id === "ironing" && planSnapshotText(plan, station.zone) && (
                  <small className="station-plan-provenance">{planSnapshotText(plan, station.zone)}</small>
                )}
              </article>
              {index < stations.length - 1 && <ArrowRight className="flow-arrow" size={18} aria-hidden="true" />}
            </div>
          );
        })}
      </div>
      <ZoneStrip zones={zones} method={method} />
      <div className="rest-row">
        <Coffee size={16} aria-hidden="true" />
        <span>Paid rest this slot</span>
        <strong>{(plan?.slots?.[0]?.rest || []).map((id) => displayName(workerById.get(id)) || id).join(", ") || "No workers resting"}</strong>
      </div>
    </section>
  );
}

function LiveAlert({ zones, stations, method, plan, workers, onReview }) {
  const hasStoppedStation = stations.some((station) => {
    const zone = zones?.find((item) => item.zone === station.zone);
    return zone && getWorkFraction(zone.wbgt_c, station.intensity, method) === 0;
  });
  if (hasStoppedStation) return null;
  const risk = (zones || [])
    .map((zone) => {
      const fractions = stations
        .filter((station) => station.zone === zone.zone)
        .map((station) => getWorkFraction(zone.wbgt_c, station.intensity, method));
      const fraction = fractions.length ? Math.min(...fractions) : 1;
      return {
        zone,
        fraction,
        level: fraction < 0.5 ? "DANGER" : fraction < 1 ? "CAUTION" : "SAFE",
      };
    })
    .filter((item) => item.fraction < 1)
    .sort((left, right) => left.fraction - right.fraction)[0];
  if (!risk) return null;
  const planChanges = firstSlotRationales(plan, workers);
  return (
    <div className="notice warning">
      <Flame size={21} aria-hidden="true" />
      <div>
        <strong>{titleCase(risk.zone.zone)} heat is {risk.level} · {Number(risk.zone.wbgt_c).toFixed(1)}°C WBGT</strong>
        <div>{planChanges[0] || "Review the proposed work/rest schedule for this zone."}</div>
      </div>
      <button className="button warning" type="button" onClick={onReview}>Review plan <ArrowRight size={15} /></button>
    </div>
  );
}

function ConditionsChangedNotice({ changed, plan, zones, stations, method, onReview, onDismiss }) {
  if (!changed) return null;
  const changedStation = stations.find((station) => stationConditionsChanged(station, zones, plan, method));
  const liveZone = changedStation && zones.find((zone) => zone.zone === changedStation.zone);
  const liveLevel = liveZone && changedStation
    ? stationRisk(getWorkFraction(liveZone.wbgt_c, changedStation.intensity, method)).toUpperCase()
    : null;
  const liveSnapshot = liveZone && changedStation
    ? `Live ${titleCase(changedStation.zone)} ${Number(liveZone.wbgt_c).toFixed(1)}°C · ${liveLevel}`
    : null;
  const planSnapshot = changedStation ? planSnapshotText(plan, changedStation.zone) : null;
  return (
    <div className="notice conditions-changed" role="status">
      <AlertTriangle size={16} aria-hidden="true" />
      <div className="conditions-changed-copy">
        <strong>Conditions changed since this plan — generate a new plan</strong>
        <small>{[liveSnapshot, planSnapshot].filter(Boolean).join(" · ")}</small>
      </div>
      <button className="button" type="button" onClick={onReview}>Rotation Plan <ArrowRight size={14} /></button>
      {onDismiss && (
        <button className="notice-dismiss" type="button" aria-label="Dismiss conditions changed banner" onClick={onDismiss}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

function HeatHistoryChart({ readings, loading, method }) {
  const points = (readings || []).map((reading) => ({
    ...reading,
    time: new Date(reading.recorded_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  }));
  const heatThresholds = (method?.work_rest_table?.heavy || [])
    .map(([threshold]) => Number(threshold))
    .sort((a, b) => a - b);
  const [safeLimit, cautionLimit, dangerLimit] = heatThresholds;
  return (
    <section className="card chart-card">
      <div className="section-heading"><div><h2>Ironing WBGT · last 60 min</h2><p>Sensor history from the API</p></div><Activity size={18} color="var(--danger)" /></div>
      {loading ? <div className="skeleton chart-area" /> : points.length ? (
        <div className="chart-area">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
              <defs><linearGradient id="wbgtFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--danger)" stopOpacity={0.35} /><stop offset="100%" stopColor="var(--danger)" stopOpacity={0.02} /></linearGradient></defs>
              {safeLimit != null && <ReferenceArea y1={0} y2={safeLimit} fill="var(--safe)" fillOpacity={0.08} />}
              {safeLimit != null && cautionLimit != null && <ReferenceArea y1={safeLimit} y2={cautionLimit} fill="var(--caution)" fillOpacity={0.08} />}
              {cautionLimit != null && dangerLimit != null && <ReferenceArea y1={cautionLimit} y2={dangerLimit} fill="var(--danger)" fillOpacity={0.08} />}
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
              <XAxis dataKey="time" tick={{ fill: "var(--muted)", fontSize: 9 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: "var(--muted)", fontSize: 9 }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ background: "var(--card-top)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", boxShadow: "0 8px 20px rgb(15 23 42 / 12%)" }} />
              <Area type="monotone" dataKey="wbgt_c" name="WBGT °C" stroke="var(--danger)" fill="url(#wbgtFill)" strokeWidth={3} dot={{ r: 3, fill: "var(--danger)" }} activeDot={{ r: 5 }} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : <EmptyState>No sensor history yet — connect the ironing sensor or enable Demo mode.</EmptyState>}
    </section>
  );
}

function RestRoom({ plan, workers, method }) {
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const resting = plan?.slots?.[0]?.rest || [];
  const nextChange = (plan?.changes || []).find((change) => change.from_station !== change.to_station);
  const nextTime = new Date(Date.now() + Number(method?.slot_minutes || 15) * 60_000)
    .toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <section className="card rest-room">
      <div className="section-heading"><div><h2>Cool rest room</h2><p>Paid rest · simulated cool-room conditions</p></div><Coffee color="var(--rest)" /></div>
      {resting.length ? resting.map((id) => {
        const worker = workerById.get(id);
        return <div className="rest-person" key={id}><WorkerAvatar id={id} name={displayName(worker)} size={34} /><span><strong>{displayName(worker)}</strong><small>Resting · {method?.slot_minutes || 15} min slot</small></span></div>;
      }) : <p className="muted">No workers are resting in the first slot.</p>}
      <div className="next-swap">Next replan {nextTime} · {nextChange ? `${displayName(workerById.get(nextChange.worker_id))} → ${nextChange.to_station || "rest"}` : "no first-slot changes"}</div>
    </section>
  );
}

class TwinSceneErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function TwinSceneStage({
  stations, zones, plan, workers, method, readings, zonesOpen, onDetailOpenChange, onReviewPlan,
}) {
  const [smallScreen, setSmallScreen] = useState(
    () => window.matchMedia("(max-width: 899px)").matches,
  );
  const [sceneError, setSceneError] = useState("");
  useEffect(() => {
    const query = window.matchMedia("(max-width: 899px)");
    const update = () => setSmallScreen(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const floorDiagram = <FloorDiagram stations={stations} zones={zones} plan={plan} workers={workers} method={method} />;
  const fallback = <div className="twin-fallback-stage">{floorDiagram}</div>;
  if (smallScreen) return <div className="twin-stage">{fallback}</div>;
  return (
    <>
      {sceneError && <div className="notice warning" role="status">{sceneError} Showing the 2D floor instead.</div>}
      <div className="twin-stage">
        <TwinSceneErrorBoundary
          fallback={fallback}
          onError={(error) => {
            console.error("3D factory view failed to load; using the 2D floor.", error);
            setSceneError("The interactive 3D view is unavailable.");
          }}
        >
          <Suspense fallback={<div className="twin-loading" aria-label="Loading factory 3D scene"><div className="skeleton" /></div>}>
            <LazyFactoryScene
              stations={stations}
              zones={zones}
              workers={workers}
              fallback={fallback}
              plan={plan}
              method={method}
              readings={readings}
              zonesOpen={zonesOpen}
              onDetailOpenChange={onDetailOpenChange}
              onReviewPlan={onReviewPlan}
            />
          </Suspense>
        </TwinSceneErrorBoundary>
      </div>
    </>
  );
}

function zoneRiskLevel(zone, stations, method) {
  if (zone.online === false && zone.simulated !== true) return "stopped";
  if (!method?.work_rest_table) {
    return zone.status === "red" ? "danger" : zone.status === "yellow" ? "caution" : "safe";
  }
  const fractions = stations
    .filter((station) => station.zone === zone.zone)
    .map((station) => getWorkFraction(zone.wbgt_c, station.intensity, method));
  if (!fractions.length) return zone.status === "red" ? "danger" : zone.status === "yellow" ? "caution" : "safe";
  return stationRisk(Math.min(...fractions));
}

function sensorAge(lastSeen) {
  if (!lastSeen) return "no reading";
  const age = Math.max(0, Math.floor((Date.now() - new Date(lastSeen).getTime()) / 1000));
  if (!Number.isFinite(age)) return "unknown age";
  return age < 60 ? `${age}s ago` : `${Math.floor(age / 60)}m ago`;
}

function ZonesPanel({ zones, stations, workers, plan, method, status, health, open }) {
  const assignments = new Map((plan?.slots?.[0]?.assignments || []).map((entry) => [entry.station_id, entry.worker_id]));
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const currentSensor = status?.sensor || {};
  const lastSeen = currentSensor.last_seen || health?.last_reading_time;
  const connected = currentSensor.online === true;
  const mqttConnected = health?.mqtt_connected ?? currentSensor.mqtt_connected;
  return (
    <aside className={`zones-panel ${open ? "open" : ""}`} aria-label="Live zone overview">
      <header className="zones-panel-heading">
        <div><small>LINE 3 · DHAKA</small><h2>Zones</h2></div>
        <b>{workers.length} workers</b>
      </header>
      <div className="zones-panel-list">
        {zones.map((zone) => {
          const zoneStations = stations.filter((station) => station.zone === zone.zone);
          const risk = zoneRiskLevel(zone, stations, method);
          const provenance = zone.simulated ? "SIMULATED" : zone.online === true ? "LIVE SENSOR" : "SENSOR OFFLINE";
          return (
            <section className={`zones-panel-zone ${risk} ${risk !== "safe" ? "alert-zone" : ""}`} key={zone.zone}>
              <header>
                <i className={`zones-dot ${risk}`} />
                <strong>{titleCase(zone.zone)}</strong>
                <b>{Number(zone.wbgt_c).toFixed(1)}°</b>
              </header>
              <small className={`zones-level ${risk}`}>{risk.toUpperCase()} · {provenance}</small>
              {zoneStations.map((station) => {
                const workerId = assignments.get(station.id)
                  || workers.find((worker) => worker.current_station === station.id)?.id;
                const worker = workerById.get(workerId);
                return (
                  <div className="zones-station-row" key={station.id}>
                    {worker
                      ? <WorkerAvatar id={worker.id} name={displayName(worker)} size={27} />
                      : <span className="zones-empty-avatar"><Users size={14} /></span>}
                    <strong>{titleCase(station.id.replace(/[_-]+/g, " "))}</strong>
                    <small>{worker ? displayName(worker) : "Unassigned"}</small>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
      <footer className="zones-sensor-card">
        <Esp32Board />
        <div className="zones-sensor-copy">
          <strong>ESP32 + DHT22</strong>
          <small><i className={`connection-dot ${connected ? "online" : ""}`} />{connected ? `live · ${sensorAge(lastSeen)}` : `${currentSensor.stale ? "stale" : "offline"} · last seen ${sensorAge(lastSeen)}`}</small>
          <small>{mqttConnected ? "MQTT connected" : "MQTT offline"} · {health?.status === "ok" ? `${health.database || "API"} online` : "API offline"}</small>
        </div>
      </footer>
      <small
        className="zones-disclaimer"
        title="Sample workers · Simulated from sample inputs; work/rest limits are placeholders. HeatShift is a decision-support demo, not a medical or regulatory device."
      >
        Sample workers · Demo only, placeholder work/rest limits.
      </small>
    </aside>
  );
}

const RAIL_ITEMS = [
  ["Live Floor", "Floor", Activity],
  ["Rotation Plan", "Plan", CalendarDays],
  ["Workers", "People", Users],
  ["What-if Simulator", "What-if", SlidersHorizontal],
  ["Impact", "Impact", BarChart3],
  ["History", "History", ClipboardList],
  ["System & Method", "System", Cpu],
];

function FloorTopbar({ page, onNavigate, plan, planApproved, now, demoMode, onDemoChange, zonesOpen, onZonesToggle, onReview, onRefresh }) {
  const localTime = new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <header className="floor-topbar">
      <nav className="floor-tabs" aria-label="Floor shortcuts">
        <button type="button" className={page === "Live Floor" ? "active" : ""} onClick={() => onNavigate("Live Floor")}>Live floor</button>
        <button type="button" onClick={() => onNavigate("Rotation Plan")}>Rotation plan</button>
        <button type="button" onClick={() => onNavigate("What-if Simulator")}>What-if</button>
        <button type="button" className="zones-toggle" aria-expanded={zonesOpen} onClick={onZonesToggle}><Layers size={14} /> Zones</button>
        <label className={`floor-demo-toggle ${demoMode ? "active" : ""}`}><input type="checkbox" checked={demoMode} onChange={(event) => onDemoChange(event.target.checked)} /> {demoMode ? "SIMULATED · Demo mode" : "Demo mode"}</label>
      </nav>
      <div className="floor-top-actions">
        <button type="button" className="floor-refresh-button" aria-label="Refresh live floor data" onClick={onRefresh}><RefreshCw size={15} /></button>
        <span className="floor-clock"><i /> Local time {localTime}</span>
        {planApproved && plan?.plan_id ? (
          <button type="button" className="floor-approved-pill" onClick={onReview} title="View approved plan in Rotation Plan">
            <Check size={14} /> Plan #{plan.plan_id} approved
          </button>
        ) : (
          <button type="button" className="floor-approve-button" onClick={onReview}>
            Review plan #{plan?.plan_id ?? "—"} <ArrowRight size={14} />
          </button>
        )}
      </div>
    </header>
  );
}

function LiveFloorPage({ page, zones, zoneError, stations, plan, planApproved, workers, method, readings, readingsLoading, status, health, onNavigate, onReview, onWhatIf, onRefresh }) {
  const [demoMode, setDemoMode] = useState(false);
  const [demoReading, setDemoReading] = useState(null);
  const [demoError, setDemoError] = useState("");
  const [zonesOpen, setZonesOpen] = useState(() => window.matchMedia("(min-width: 1301px)").matches);
  const [detailOpen, setDetailOpen] = useState(false);
  const [dismissedBannerKey, setDismissedBannerKey] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1301px)");
    const update = () => setZonesOpen(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!demoMode) return undefined;
    let active = true;
    const load = async () => {
      try {
        const reading = await api("/demo/ironing");
        if (active) { setDemoReading(reading); setDemoError(""); }
      } catch (issue) {
        if (active) setDemoError(issue.message);
      }
    };
    load();
    const timer = window.setInterval(load, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [demoMode]);
  const displayedZones = useMemo(() => {
    if (!demoMode || !demoReading || !zones) return zones || [];
    return zones.map((zone) => zone.zone === "ironing"
      ? { ...zone, ...demoReading, online: null, simulated: true }
      : zone);
  }, [demoMode, demoReading, zones]);
  const stopped = method ? getStoppedStation(stations, displayedZones, method) : null;
  const ironingZone = displayedZones.find((zone) => zone.zone === "ironing");
  const conditionsChanged = method ? hasConditionsChanged(stations, displayedZones, plan, method) : false;
  const conditionsKey = `${plan?.plan_id ?? "none"}-${displayedZones.map((z) => `${z.zone}:${z.status}`).join("|")}`;
  const showConditionsBanner = conditionsChanged && dismissedBannerKey !== conditionsKey;
  const stoppedZone = stopped && displayedZones.find((zone) => zone.zone === stopped.zone);
  const showStoppedBanner = stopped
    && (stoppedZone?.online === true || stoppedZone?.simulated === true)
    && !stationConditionsChanged(stopped, displayedZones, plan, method);
  return (
    <div className="digital-floor-page">
      <TwinSceneStage
        stations={stations} zones={displayedZones} plan={plan} workers={workers} method={method}
        readings={readingsLoading ? [] : readings}
        zonesOpen={zonesOpen}
        onDetailOpenChange={setDetailOpen}
        onReviewPlan={onReview}
      />
      <FloorTopbar
        page={page}
        onNavigate={onNavigate}
        plan={plan}
        planApproved={planApproved}
        now={now}
        demoMode={demoMode}
        onDemoChange={setDemoMode}
        zonesOpen={zonesOpen}
        onZonesToggle={() => setZonesOpen((value) => !value)}
        onReview={onReview}
        onRefresh={onRefresh}
      />
      <ZonesPanel
        zones={displayedZones}
        stations={stations}
        workers={workers}
        plan={plan}
        method={method}
        status={status}
        health={health}
        open={zonesOpen}
      />
      {(zoneError || demoError) && <div className={`floor-notices ${zonesOpen ? "zones-open" : ""} ${detailOpen ? "detail-open" : ""}`}><ErrorNotice error={zoneError || demoError} /></div>}
      <div className={`floor-notices ${zonesOpen ? "zones-open" : ""} ${detailOpen ? "detail-open" : ""}`}>
        <SensorOfflineBanner zone={ironingZone} onWhatIf={onWhatIf} />
        <ConditionsChangedNotice
          changed={showConditionsBanner}
          plan={plan}
          zones={displayedZones}
          stations={stations}
          method={method}
          onReview={onReview}
          onDismiss={() => setDismissedBannerKey(conditionsKey)}
        />
        {showStoppedBanner && <StoppedStationBanner station={stopped} stations={stations} plan={plan} workers={workers} method={method} />}
      </div>
    </div>
  );
}

function overLimitMinutes(plan, method) {
  const limit = Number(method?.heat_limit_load || 0);
  return Object.values(plan?.excess_exposure || {})
    .filter((worker) => Number(worker.max_window_load || 0) > limit)
    .reduce((sum, worker) => sum + Number(worker.excess_windows || 0) * Number(method?.slot_minutes || 15), 0);
}

function PlanStats({ plan, workers, method }) {
  const output = plan?.stopped_stations?.length
    ? 0
    : Number(plan?.min_station_output_pieces ?? 0);
  const hours = (plan?.slots?.length || 8) * Number(method?.slot_minutes || 15) / 60;
  const swaps = firstSlotRationales(plan, workers).length;
  const horizonMoves = countHorizonMoves(plan?.slots, workers);
  const stats = [
    { title: "Expected line output", value: `${output.toFixed(2)}`, sub: `garments in the next ${hours} hours`, icon: Shirt, tone: "safe" },
    { title: "Over heat limit", value: `${overLimitMinutes(plan, method)} min`, sub: "rolling worker heat-load windows", icon: ShieldCheck, tone: "safe" },
    {
      title: "Swaps",
      icon: RefreshCw,
      tone: "orange",
      pair: [
        { value: `${swaps}`, label: "First-slot changes" },
        { value: `${horizonMoves}`, label: `Moves in next ${hours} h (incl. rest)` },
      ],
    },
    { title: "Solver", value: titleCase(plan?.solver_status || "unknown"), sub: `${Number(plan?.solver_time_seconds || 0).toFixed(2)} s · OR-Tools`, icon: Cpu, tone: "blue" },
  ];
  return (
    <div className="stat-grid">
      {stats.map(({ title, value, sub, icon: Icon, tone, pair }) => (
        <article className="card stat-card" key={title}>
          <span className={`stat-icon ${tone}`}><Icon size={22} /></span>
          {pair ? (
            <span className="stat-body">
              <small>{title}</small>
              <span className="stat-pair">
                {pair.map((item) => (
                  <span className="stat-pair-item" key={item.label}>
                    <strong>{item.value}</strong>
                    <small className="substat">{item.label}</small>
                  </span>
                ))}
              </span>
            </span>
          ) : (
            <span className="stat-body">
              <small>{title}</small>
              <strong>{value}</strong>
              <small className="substat">{sub}</small>
            </span>
          )}
        </article>
      ))}
    </div>
  );
}

function SupervisorPanel({ plan, workers, stations, setPlan, onRefresh, adminKey, onAdminKeyChange }) {
  const [reason, setReason] = useState("");
  const [overrides, setOverrides] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const headers = { "X-Admin-Key": adminKey };

  async function approve() {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api("/approve", { method: "POST", headers, body: JSON.stringify({ plan_id: plan.plan_id }) });
      setMessage(result.reason || "First slot approved.");
      await onRefresh();
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }

  async function submitOverride() {
    const assignments = Object.fromEntries(Object.entries(overrides)
      .filter(([, value]) => value !== "")
      .map(([station, value]) => [station, value === "__rest__" ? null : value]));
    setBusy(true); setError(""); setMessage("");
    try {
      await api("/override", {
        method: "POST", headers,
        body: JSON.stringify({ plan_id: plan.plan_id, reason, assignments }),
      });
      const entries = await onRefresh();
      const latestEntry = entries?.[0];
      if (latestEntry?.plan) {
        setPlan({ ...latestEntry.plan, decision_created_at: latestEntry.created_at });
      }
      setMessage("Override saved and recorded in History.");
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  return (
    <section className="card">
      <div className="section-heading"><div><h2>Supervisor sign-off</h2><p>Approval is required before execution.</p></div><ShieldCheck size={19} color="var(--lime)" /></div>
      <label className="field" htmlFor="heatshift-admin-key-supervisor">Admin key<input id="heatshift-admin-key-supervisor" name="heatshift-admin-key" type="password" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" value={adminKey} onChange={(event) => onAdminKeyChange(event.target.value)} placeholder="Enter admin key for this session" /></label>
      <div className="button-row"><button type="button" className="button primary" disabled={busy || !adminKey} onClick={approve}><Check size={15} /> Approve first slot</button></div>
      <p className="muted">Logged in History with time and reason. The key stays in this page's memory only.</p>
      <details className="method-details">
        <summary>Override first slot</summary>
        <p className="muted">Invalid skills or unsafe exposure are rejected by the API.</p>
        <div className="override-grid">{stations.map((station) => <label className="field" key={station.id}>{station.id}<select value={overrides[station.id] || ""} onChange={(event) => setOverrides({ ...overrides, [station.id]: event.target.value })}><option value="">Keep proposed</option><option value="__rest__">Leave empty / rest</option>{workers.map((worker) => <option value={worker.id} key={worker.id}>{displayName(worker)}</option>)}</select></label>)}</div>
        <label className="field">Reason for override<textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} /></label>
        <button type="button" className="button" disabled={busy || !adminKey || reason.trim().length < 3} onClick={submitOverride}>Submit validated override</button>
      </details>
      <ErrorNotice error={error} />
      {message && <div className="notice success">{message}</div>}
    </section>
  );
}

function PlanPage({ plan, setPlan, stations, workers, zones, method, refreshLog, onGenerate, onWhatIf, adminKey, onAdminKeyChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function generate() {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api("/plan", { method: "POST", headers: { "X-Admin-Key": adminKey } });
      setPlan({ ...result, decision_created_at: new Date().toISOString() });
      setMessage(`Plan #${result.plan_id} proposed. Review the first slot and rationale.`);
      const entries = await onGenerate();
      const savedEntry = entries?.find((entry) => entry.id === result.plan_id);
      if (savedEntry) {
        setPlan({ ...result, decision_created_at: savedEntry.created_at });
      }
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  const stopped = getStoppedStation(stations, zones, method);
  const ironingZone = zones?.find((zone) => zone.zone === "ironing");
  const rationales = firstSlotRationales(plan, workers);
  const workerIds = new Set(workers.map((worker) => worker.id));
  const generalReasons = (plan?.why || []).filter((line) => ![...workerIds].some((id) => line.startsWith(`${id}:`)));
  return (
    <>
      <PageTitle eyebrow="ROTATION PLAN" title="Next 2 hours, at a glance" note="Plan is a proposal; review the first slot before approving." actions={<button type="button" className="button primary" disabled={!adminKey || busy} onClick={generate}>{busy ? "Planning…" : "Generate plan"}</button>} />
      <section className="card action-panel">
        <label className="field" htmlFor="heatshift-admin-key-plan">Admin key<input id="heatshift-admin-key-plan" name="heatshift-admin-key" type="password" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" value={adminKey} onChange={(event) => onAdminKeyChange(event.target.value)} placeholder="Required to generate a plan" /></label>
        <span className="muted">The key stays in session memory only, never in browser storage.</span>
      </section>
      <ErrorNotice error={error} />
      {message && <div className="notice success">{message}</div>}
      <SensorOfflineBanner zone={ironingZone} onWhatIf={onWhatIf} />
      {!plan ? <EmptyState>Enter an admin key and generate a plan to view the 2-hour rotation.</EmptyState> : <>
        <PlanStats plan={plan} workers={workers} method={method} />
        {stopped && <StoppedStationBanner station={stopped} stations={stations} plan={plan} workers={workers} method={method} />}
        <section className="card">
          <div className="section-heading">
            <div><h2>Who works where · 15-minute slots</h2><p>Sample workers · first-slot changes are outlined</p></div>
            <div className="timeline-legend"><span><Flame size={13} /> Hot</span><span><Zap size={13} /> Cool</span><span><Coffee size={13} /> Paid rest</span><span>□ Changed</span></div>
          </div>
          <PlanTimeline plan={plan} workers={workers} stations={stations} />
        </section>
        <section className="card">
          <div className="section-heading"><div><h2>Why this plan?</h2><p>Rationales are checked against the assignment shown in slot one.</p></div></div>
          <div className="why-grid">
            <article className="why-card"><ShieldCheck size={18} color="var(--safe-text)" /><strong>Heat load</strong><p>{plan.unsafe_worker_minutes || 0} restricted-heat worker-minutes across the planning horizon. Restricted work minutes are not, by themselves, an exceedance.</p></article>
            <article className="why-card"><Users size={18} color="var(--rest)" /><strong>Changed assignments ({rationales.length})</strong>{rationales.length ? rationales.map((line) => <p key={line}>{line}</p>) : <p>No first-slot assignment changed from the previous plan/baseline.</p>}</article>
            <article className="why-card"><Activity size={18} color="var(--lime)" /><strong>Solver rationale</strong><p>{generalReasons[0] || `Solver status: ${plan.solver_status}.`}</p></article>
          </div>
        </section>
        <div className="supervisor-grid"><SupervisorPanel plan={plan} workers={workers} stations={stations} setPlan={setPlan} onRefresh={refreshLog} adminKey={adminKey} onAdminKeyChange={onAdminKeyChange} />
          <section className="card"><div className="section-heading"><div><h2>Plan context</h2><p>WBGT snapshots and station stops from the API.</p></div><Thermometer size={18} color="var(--danger)" /></div>
            {(plan.zone_data || zones || []).map((zone) => <p key={zone.zone} className="muted"><strong>{titleCase(zone.zone)}:</strong> {Number(zone.wbgt_c).toFixed(1)}°C WBGT <WbgtHint zone={zone} method={method} /></p>)}
            <p className="muted">Work/rest values are placeholders. HeatShift is a decision-support demo, not a medical or regulatory device.</p>
          </section>
        </div>
      </>}
    </>
  );
}

function stationIsCautionOrHigher(station, zones, method) {
  if (!station) return false;
  const zone = zones.find((item) => item.zone === station.zone);
  if (!zone) return false;
  if (zone.online === false && zone.simulated !== true) return true;
  if (zone.status && zone.status !== "green") return true;
  const fraction = getWorkFraction(zone.wbgt_c, station.intensity, method);
  return fraction != null && fraction < 1;
}

function workerInOrScheduledCaution(worker, stations, zones, plan, method) {
  const stationById = new Map(stations.map((item) => [item.id, item]));
  if (worker.current_station && stationIsCautionOrHigher(stationById.get(worker.current_station), zones, method)) {
    return true;
  }
  return (plan?.slots || []).some((slot) =>
    (slot.assignments || []).some(
      (assignment) =>
        assignment.worker_id === worker.id
        && stationIsCautionOrHigher(stationById.get(assignment.station_id), zones, method),
    ),
  );
}

function workerIsNearLimit(worker, stations, zones, plan, method) {
  const current = Number(worker.current_heat_load || 0);
  const limit = Number(worker.heat_limit_load || 4);
  return current >= limit * 0.75 && workerInOrScheduledCaution(worker, stations, zones, plan, method);
}

function workerCanIron(worker) {
  const ironSkill = Number(worker.skills?.ironing || 0);
  if (ironSkill <= 0) return false;
  const topThree = Object.entries(worker.skills || {})
    .sort((left, right) => Number(right[1]) - Number(left[1]))
    .slice(0, 3);
  return topThree.some(([station]) => station === "ironing");
}

function WorkerCard({ worker, stations, zones, plan, method }) {
  const current = Number(worker.current_heat_load || 0);
  const limit = Number(worker.heat_limit_load || 4);
  const progress = Math.min(100, (current / (limit || 1)) * 100);
  const highLoad = current >= limit * 0.75;
  const near = workerIsNearLimit(worker, stations, zones, plan, method);
  const station = stations.find((item) => item.id === worker.current_station);
  const zone = station && zones.find((item) => item.zone === station.zone);
  const workFraction = zone
    ? getWorkFraction(zone.wbgt_c, station.intensity, method)
    : null;
  const zoneIsSafe = Boolean(
    zone
    && (zone.online === true || zone.simulated === true)
    && (!zone.status || zone.status === "green")
    && workFraction != null
    && workFraction >= 1,
  );
  const status = near
    ? "near limit"
    : highLoad
      ? "ok"
      : worker.current_status === "resting"
        ? "resting"
        : station
          ? !zone || workFraction == null
            ? "heat level unavailable"
            : zoneIsSafe
              ? "cool station"
              : "hot station"
          : "ok";
  const statusTone = status === "near limit"
    ? "extreme"
    : status === "hot station"
      ? "danger"
      : status === "cool station" || status === "ok"
        ? "safe"
        : status === "resting"
          ? "rest"
          : "neutral";
  const skills = Object.entries(worker.skills || {}).sort((left, right) => Number(right[1]) - Number(left[1])).slice(0, 3);
  const windowSlots = Number(method?.heat_window_slots || 4);
  const slotMinutes = Number(method?.slot_minutes || 15);
  const windowMinutes = windowSlots * slotMinutes;
  const heatLoadExplanation = `Heat-load points accumulate only for work slots in CAUTION-or-higher zones over the rolling ${windowSlots} ${slotMinutes}-minute window; SAFE zones add 0 and cool rest slots recover load.`;
  return (
    <article className="card worker-card">
      <div className="worker-head">
        <WorkerAvatar id={worker.id} name={displayName(worker)} size={48} />
        <span className="worker-identity">
          <strong>{displayName(worker)}</strong>
          <small>now: {worker.current_station || titleCase(worker.current_status || "unknown")}</small>
          <span className={`pill worker-status-pill ${statusTone}`}>{status}</span>
        </span>
        <span className="load-ring" style={{ "--ring-color": near ? "var(--danger)" : "var(--safe)", "--ring-progress": `${progress}%` }} title={heatLoadExplanation}><strong>{current.toFixed(1)}</strong></span>
      </div>
      <div className="worker-status-line">
        <span>Heat-load points in the last {windowMinutes} min: {current.toFixed(2)} of {limit} allowed <span className="tooltip-wrap" role="img" tabIndex={0} aria-label={heatLoadExplanation} title={heatLoadExplanation}><CircleHelp size={13} /></span></span>
      </div>
      <p className="muted">Restricted-heat time today: {worker.today_restricted_minutes || 0} min</p>
      {skills.map(([station, value]) => <div className="skill-row" key={station}><span>{station}</span><span className="skill-track"><span className={`skill-fill ${station === "ironing" ? "iron" : ""}`} style={{ width: `${Math.min(100, Number(value) * 100)}%` }} /></span><span>{Number(value).toFixed(2)}</span></div>)}
    </article>
  );
}

function WorkersPage({ workers, stations, zones, plan, method, error, loading }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("exposure");
  const counts = useMemo(() => ({
    all: workers.length,
    near: workers.filter((worker) => workerIsNearLimit(worker, stations, zones, plan, method)).length,
    resting: workers.filter((worker) => worker.current_status === "resting").length,
    iron: workers.filter(workerCanIron).length,
  }), [workers, stations, zones, plan, method]);
  const filtered = workers.filter((worker) => {
    const matchesText = `${displayName(worker)} ${worker.id}`.toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === "all"
      || (filter === "near" && workerIsNearLimit(worker, stations, zones, plan, method))
      || (filter === "resting" && worker.current_status === "resting")
      || (filter === "iron" && workerCanIron(worker));
    return matchesText && matchesFilter;
  }).sort((a, b) => sort === "iron"
    ? Number(b.skills?.ironing || 0) - Number(a.skills?.ironing || 0)
    : Number(b.current_heat_load || 0) - Number(a.current_heat_load || 0));
  return (
    <>
      <PageTitle eyebrow={`WORKERS · SAMPLE DATA · ${workers.length} PEOPLE`} title="Who can go where — and who needs a break" note="Sample workers · IDs remain available in API records." />
      <ErrorNotice error={error} />
      <div className="worker-toolbar"><label className="field"><span>Search sample workers</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search worker" /></label><label className="field"><span>Sort by</span><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="exposure">Heat load</option><option value="iron">Ironing skill</option></select></label></div>
      <div className="filter-chips">
        {[["all", `All ${counts.all}`], ["near", `Near limit · ${counts.near}`], ["resting", `Resting · ${counts.resting}`], ["iron", `Can iron · ${counts.iron}`]].map(([key, label]) => <button type="button" key={key} className={`filter-chip ${filter === key ? "active" : ""}`} onClick={() => setFilter(key)}>{label}</button>)}
      </div>
      <p className="muted">Ring = current rolling heat-load units versus the backend limit. Bars show sample skill values; restricted-heat minutes are actual recorded work slots.</p>
      {loading && !workers.length ? <SkeletonGrid count={4} /> : filtered.length ? <div className="worker-grid">{filtered.map((worker) => <WorkerCard worker={worker} stations={stations} zones={zones} plan={plan} method={method} key={worker.id} />)}</div> : <EmptyState>No sample workers match this filter.</EmptyState>}
    </>
  );
}

function HomePage({ metrics, stations, zones, workers, plan, method, onNavigate }) {
  const rows = metrics?.results || [];
  const original = (strategy) => rows.find((row) => row.dataset === "Original sample" && row.strategy === strategy);
  const baseline = original("fixed_table_rest");
  const rolling = original("heatshift_safety_matched_rolling");
  const noRest = original("fixed_no_rest");
  const ratio = baseline && rolling ? Number(rolling.line_output_pieces) / Math.max(0.01, Number(baseline.line_output_pieces)) : null;
  const reduction = noRest && rolling ? (1 - Number(rolling.unsafe_worker_minutes) / Math.max(1, Number(noRest.unsafe_worker_minutes))) * 100 : null;
  const overLimit = plan ? overLimitMinutes(plan, method) : 0;
  const ironingZone = (zones || []).find((zone) => zone.zone === "ironing");
  const ironingRisk = ironingZone ? zoneRiskLevel(ironingZone, stations || [], method) : "stopped";
  const flowSteps = [
    [Esp32Board, "ESP32 + DHT22", "reads temp + humidity"],
    [CloudMqtt, "HiveMQ broker", "publishes via MQTT"],
    [ServerStack, "FastAPI", "WBGT + stale check"],
    [OptimizerGear, "Optimizer", "OR-Tools rotation plan"],
    [DatabaseCylinder, "Neon Postgres", "plans + decision log"],
    [LaptopDashboard, "Dashboard", "supervisor approves"],
  ];
  return (
    <div className="home-page">
      <section className="home-hero">
        <div className="home-hero-copy">
          <p className="eyebrow">INCEPTRIX 3.0 · OPEN INNOVATION</p>
          <h1>Keep garment workers safe in the heat — <span className="lime-text">without stopping the line.</span></h1>
          <p className="home-lead">HeatShift uses station heat and worker skills to suggest who works where, and when to rest. A supervisor stays in control of every plan.</p>
          <div className="button-row">
            <button className="button primary" type="button" onClick={() => onNavigate("Live Floor")}><Zap size={16} /> Start live demo</button>
            <button className="button" type="button" onClick={() => onNavigate("Impact")}>See the results <ArrowRight size={15} /></button>
          </div>
          <div className="home-stat-chips">
            <article className="card home-chip"><strong>{ratio == null ? "—" : `${ratio.toFixed(2)}×`}</strong><span>line output vs table rest</span></article>
            <article className="card home-chip"><strong>{reduction == null ? "—" : `−${reduction.toFixed(0)}%`}</strong><span>restricted-heat worker-min</span></article>
            <article className="card home-chip"><strong>{`${overLimit} min`}</strong><span>over the heat limit</span></article>
          </div>
          <p className="home-disclaimer">Simulated from sample inputs; work/rest limits are placeholders.</p>
        </div>
        <div className="home-preview-card" onClick={() => onNavigate("Live Floor")} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onNavigate("Live Floor"); }} aria-label="Open interactive Live Floor 3D view">
          <TwinSceneErrorBoundary fallback={<div className="home-preview-fallback">3D factory preview</div>}>
            <Suspense fallback={<div className="home-preview-fallback"><div className="skeleton" /></div>}>
              <LazyFactoryPreview stations={stations} zones={zones} workers={workers} plan={plan} method={method} />
            </Suspense>
          </TwinSceneErrorBoundary>
          <div className="home-preview-badge">
            <i className={`zones-dot ${ironingRisk}`} />
            <strong>Ironing press</strong>
            <span>· {ironingZone ? `${Number(ironingZone.wbgt_c).toFixed(1)}°C WBGT` : "—"}</span>
          </div>
        </div>
      </section>
      <section className="story-grid">
        {[["The problem", "Hot ironing areas expose one worker repeatedly; fixed breaks stall serial stations.", Flame],
          ["Our idea", "Rotate workers using sample skills and schedule paid rest from live zone heat.", RefreshCw],
          ["Human in charge", "Every plan is explained and requires supervisor approval or validated override.", ShieldCheck]].map(([title, copy, Icon]) => (
            <article className="card story-card" key={title}>
              <span className="story-icon"><Icon size={20} /></span>
              <div><h3>{title}</h3><p>{copy}</p></div>
            </article>
        ))}
      </section>
      <section className="card home-flow-card">
        <div className="section-heading"><div><h2>How it works · live data flow</h2><p>Live sensor to supervisor-approved decision.</p></div><span className="pill safe">Demo architecture</span></div>
        <div className="flow-diagram">
          {flowSteps.map(([Illustration, title, note], index) => (
            <Fragment key={title}>
              <div className="flow-node"><Illustration /><strong>{title}</strong><small>{note}</small></div>
              {index < flowSteps.length - 1 && (
                <span className="flow-connector" aria-hidden="true">
                  <span className="flow-dashed-line" />
                  <ArrowRight size={14} />
                </span>
              )}
            </Fragment>
          ))}
        </div>
      </section>
    </div>
  );
}

function WhatIfPage({ stations, workers, currentPlan, method }) {
  const [zone, setZone] = useState("ironing");
  const [temp, setTemp] = useState(34);
  const [humidity, setHumidity] = useState(Number(method?.default_relative_humidity_percent || 60));
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(event) {
    event?.preventDefault();
    setBusy(true); setError("");
    try {
      const plan = await api("/simulate", { method: "POST", body: JSON.stringify({ zone, temp_c: Number(temp), humidity_percent: Number(humidity) }) });
      setResult(plan);
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  const simulatedZone = result?.zone_data?.find((item) => item.zone === zone);
  const fraction = simulatedZone ? getWorkFraction(simulatedZone.wbgt_c, "heavy", method) : null;
  return (
    <>
      <PageTitle eyebrow="WHAT-IF SIMULATOR" title="Try a hotter zone" note="What-if only — nothing is saved." />
      <div className="notice warning"><Info size={16} /> What-if only — nothing is saved. The API does not write a plan, exposure, or sensor reading.</div>
      <form className="card page-section" onSubmit={run}>
        <div className="form-grid">
          <label className="field">Zone<select value={zone} onChange={(event) => setZone(event.target.value)}>{["sewing", "ironing", "finishing"].map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="field">Air temperature · {Number(temp).toFixed(1)}°C<input type="range" min="20" max="45" step="0.5" value={temp} onChange={(event) => setTemp(event.target.value)} /></label>
          <label className="field">Relative humidity · {Number(humidity).toFixed(0)}%<input type="range" min="10" max="95" step="1" value={humidity} onChange={(event) => setHumidity(event.target.value)} /></label>
        </div>
        <div className="preset-row">{[["Normal day", 30], ["Hot afternoon", 36], ["Heatwave", 40]].map(([label, value]) => <button className="filter-chip" type="button" key={label} onClick={() => { setTemp(value); setHumidity(Number(method?.default_relative_humidity_percent || 60)); }}>{label} · {value}°C</button>)}</div>
        <button className="button primary" disabled={busy}>{busy ? "Simulating…" : "Simulate plan"}</button>
      </form>
      <ErrorNotice error={error} />
      {result && <>
        <div className="two-column page-section">
          <section className="card"><div className="section-heading"><div><h2>Simulated {zone}</h2><p>Air {Number(temp).toFixed(1)}°C · RH {Number(humidity).toFixed(0)}%</p></div><WbgtHint zone={simulatedZone} method={method} /></div><HeatGauge value={simulatedZone?.wbgt_c || 0} thresholds={method?.work_rest_table?.[zone === "ironing" ? "heavy" : "moderate"] || []} /><p className="muted">Placeholder rule: {fraction === 0 ? "station stopped" : fraction == null ? "work fraction unavailable" : `${Math.round(fraction * 60)} work minutes per hour`}.</p></section>
          <section className="card"><div className="section-heading"><div><h2>Compared with current proposal</h2><p>First-slot differences · simulation only</p></div></div><PlanTimeline plan={result} workers={workers} stations={stations} /><p className="muted">Current plan: {currentPlan?.solver_status || "not loaded"} · simulated solver: {result.solver_status}.</p></section>
        </div>
        {result.stopped_stations?.length > 0 && <StoppedStationBanner station={stations.find((item) => item.id === result.stopped_stations[0].station_id) || { id: "station", zone }} stations={stations} plan={result} workers={workers} method={method} />}
      </>}
    </>
  );
}

function strategyRow(results, dataset, strategy) {
  return (results || []).find((row) => row.dataset === dataset && row.strategy === strategy);
}

function ImpactPage({ metrics }) {
  const [dataset, setDataset] = useState("Original sample");
  const rows = metrics?.results || [];
  const baseline = strategyRow(rows, dataset, "fixed_table_rest");
  const rolling = strategyRow(rows, dataset, "heatshift_safety_matched_rolling");
  const perfect = strategyRow(rows, dataset, "heatshift_safety_matched");
  const noRest = strategyRow(rows, dataset, "fixed_no_rest");
  const ratio = baseline && rolling ? Number(rolling.line_output_pieces) / Math.max(0.01, Number(baseline.line_output_pieces)) : null;
  const gain = baseline && rolling ? Number(rolling.line_output_pieces) - Number(baseline.line_output_pieces) : null;
  const reduction = noRest && rolling ? (1 - Number(rolling.unsafe_worker_minutes) / Math.max(1, Number(noRest.unsafe_worker_minutes))) * 100 : null;
  const chartData = [
    { name: "No rest · over heat limit", output: Number(noRest?.line_output_pieces || 0), fill: "var(--danger)" },
    { name: "Fixed table rest", output: Number(baseline?.line_output_pieces || 0), fill: "var(--rest)" },
    { name: "HeatShift real-time", output: Number(rolling?.line_output_pieces || 0), fill: "var(--lime)" },
    { name: "Perfect foresight · upper bound", output: Number(perfect?.line_output_pieces || 0), fill: "var(--muted)" },
  ];
  const sensitivity = (metrics?.sensitivity || []).filter((row) => row.dataset === dataset);
  const strictnessGroups = ["25% less strict", "Original", "25% more strict"].map((name) => {
    if (name === "Original") return { name, rest: baseline, rolling };
    const tableName = name === "25% less strict" ? name : name;
    const rest = sensitivity.find((row) => row.table_rest_strictness === tableName && row.strategy === "fixed_table_rest");
    const matched = sensitivity.find((row) => row.table_rest_strictness === tableName && row.strategy === "heatshift_safety_matched_rolling");
    return { name, rest, rolling: matched };
  });
  return (
    <>
      <PageTitle eyebrow="IMPACT" title={`${ratio == null ? "Same safety." : `${ratio.toFixed(2)}× the output.`}`} note="Simulated from sample inputs; work/rest limits are placeholders." />
      <div className="notice warning"><Activity size={16} /> HeatShift is a decision-support demo, not a medical or regulatory device.</div>
      <div className="toolbar page-section">
        <button type="button" className={`filter-chip ${dataset === "Original sample" ? "active" : ""}`} onClick={() => setDataset("Original sample")}>Original sample</button>
        <button type="button" className={`filter-chip ${dataset === "Cross-training scenario" ? "active" : ""}`} onClick={() => setDataset("Cross-training scenario")}>Cross-training scenario</button>
      </div>
      <div className="impact-stats page-section">
        <article className="card impact-stat"><span className="data-label">Rolling output vs table rest</span><strong>{ratio == null ? "—" : `${ratio.toFixed(2)}×`}</strong><small>{gain == null ? "Results loading" : `+${gain.toFixed(2)} garments at matched safety`}</small></article>
        <article className="card impact-stat"><span className="data-label">Restricted minutes vs cap</span><strong>{rolling ? `${rolling.unsafe_worker_minutes}/${rolling.safety_budget_worker_minutes}` : "—"}</strong><small>Worker-minutes actually used / allowed.</small></article>
        <article className="card impact-stat"><span className="data-label">Reduction vs no rest</span><strong>{reduction == null ? "—" : `${reduction.toFixed(1)}%`}</strong><small>Restricted-heat worker-minute reduction.</small></article>
      </div>
      <section className="card page-section">
        <div className="section-heading"><div><h2>Same safety, line output</h2><p>Finished-garment bottleneck estimate; perfect foresight is an upper bound.</p></div><span className="pill safe">Rolling highlighted</span></div>
        <div className="chart-box"><ResponsiveContainer width="100%" height="100%"><BarChart data={chartData} layout="vertical" margin={{ top: 6, right: 22, left: 18, bottom: 6 }}>
          <CartesianGrid stroke="var(--border)" horizontal={false} />
          <XAxis type="number" tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis type="category" dataKey="name" width={180} tick={{ fill: "var(--text)", fontSize: 10 }} axisLine={false} tickLine={false} />
          <Tooltip contentStyle={{ background: "var(--card-top)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", boxShadow: "0 8px 20px rgb(15 23 42 / 12%)" }} />
          <Bar dataKey="output" name="Line output garments" radius={[0, 7, 7, 0]}>{chartData.map((item) => <Cell key={item.name} fill={item.fill} stroke={item.name.startsWith("Perfect") ? "var(--text)" : "none"} strokeDasharray={item.name.startsWith("Perfect") ? "5 4" : undefined} />)}</Bar>
        </BarChart></ResponsiveContainer></div>
        <p className="muted">No-rest output is shown for context and exceeds the restricted-heat worker-minute level of the matched comparison.</p>
      </section>
      <section className="card page-section">
        <div className="section-heading"><div><h2>Work/rest placeholder sensitivity</h2><p>Rolling HeatShift gets the table-rest row's exposure-minute budget.</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>Table-rest limit</th><th>Table rest garments</th><th>Rolling garments</th><th>Safety budget</th><th>Rolling used</th><th>Gain</th></tr></thead>
          <tbody>{strictnessGroups.map((row) => {
            const restOutput = Number(row.rest?.line_output_pieces || 0);
            const rollingOutput = Number(row.rolling?.line_output_pieces || 0);
            return <tr key={row.name}><th>{row.name}</th><td>{restOutput.toFixed(2)}</td><td>{rollingOutput.toFixed(2)}</td><td>{row.rolling?.safety_budget_worker_minutes ?? row.rest?.unsafe_worker_minutes ?? "—"}</td><td>{row.rolling?.unsafe_worker_minutes ?? "—"}</td><td>{row.rest && row.rolling ? `${rollingOutput >= restOutput ? "+" : ""}${(rollingOutput - restOutput).toFixed(2)}` : "—"}</td></tr>;
          })}</tbody>
        </table></div>
      </section>
      <section className="card page-section"><h2>Comparison data</h2><div className="table-wrap"><table><thead><tr><th>Dataset</th><th>Strategy</th><th>Restricted worker-min</th><th>Line garments</th><th>Solver optimal/feasible</th></tr></thead><tbody>{rows.filter((row) => row.dataset === dataset).map((row) => <tr key={row.strategy}><td>{row.dataset}</td><td>{row.strategy}</td><td>{row.unsafe_worker_minutes}</td><td>{row.line_output_pieces}</td><td>{row.optimizer_optimal_plans}/{row.optimizer_feasible_plans}</td></tr>)}</tbody></table></div></section>
    </>
  );
}

function HistoryPage({ error, workers }) {
  const [statusFilter, setStatusFilter] = useState("");
  const [zoneFilter, setZoneFilter] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const history = useResource("/log", 0);
  const entries = history.data || [];
  const filtered = entries.filter((entry) => {
    const date = new Date(entry.created_at);
    return (!statusFilter || entry.status === statusFilter)
      && (!zoneFilter || (entry.plan?.zone_data || []).some((zone) => zone.zone === zoneFilter))
      && (!start || date >= new Date(start))
      && (!end || date <= new Date(end));
  });
  const byDay = Object.values(filtered.reduce((groups, entry) => {
    const date = new Date(entry.created_at);
    const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const key = Number.isNaN(dayStart) ? String(entry.created_at) : String(dayStart);
    if (!groups[key]) {
      groups[key] = {
        dayStart: Number.isNaN(dayStart) ? 0 : dayStart,
        day: Number.isNaN(dayStart) ? String(entry.created_at) : date.toLocaleDateString(),
        proposed: 0,
        approved: 0,
        overridden: 0,
      };
    }
    if (entry.status === "approved") groups[key].approved += 1;
    else if (entry.status === "overridden" || entry.status === "override") groups[key].overridden += 1;
    else groups[key].proposed += 1;
    return groups;
  }, {})).sort((a, b) => a.dayStart - b.dayStart);
  function exportCsv() {
    const rows = [["id", "created_at", "status", "reason", "why"]];
    filtered.forEach((entry) => rows.push([entry.id, entry.created_at, entry.status, entry.reason || "", (entry.plan?.why || []).join(" | ")]));
    const csv = rows.map((row) => row.map((field) => `"${String(field).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = "heatshift-history.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <>
      <PageTitle eyebrow="HISTORY" title="Supervisor decision log" note="Persistent API records; filters and export use returned records." actions={<button type="button" className="button" disabled={!filtered.length} onClick={exportCsv}><Download size={15} /> Export CSV</button>} />
      <ErrorNotice error={error || history.error} />
      <section className="card page-section"><div className="form-grid">
        <label className="field">Decision type<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="">All types</option><option value="proposed">Proposed</option><option value="approved">Approved</option><option value="overridden">Overridden</option></select></label>
        <label className="field">Zone<select value={zoneFilter} onChange={(event) => setZoneFilter(event.target.value)}><option value="">All zones</option><option value="sewing">Sewing</option><option value="ironing">Ironing</option><option value="finishing">Finishing</option></select></label>
        <label className="field">From<input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} /></label>
        <label className="field">To<input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} /></label>
      </div></section>
      {byDay.length > 0 && (
        <section className="card page-section">
          <div className="section-heading"><div><h2>Decisions over time</h2><p>Decisions per day by type, oldest to newest.</p></div><CalendarDays size={18} /></div>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byDay} margin={{ top: 6, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
                <XAxis dataKey="day" tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fill: "var(--muted)", fontSize: 10 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ background: "var(--card-top)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", boxShadow: "0 8px 20px rgb(15 23 42 / 12%)" }} />
                <Legend wrapperStyle={{ fontSize: 11, color: "var(--muted)" }} />
                <Bar dataKey="proposed" name="Proposed" stackId="decisions" fill="var(--rest)" maxBarSize={44} />
                <Bar dataKey="approved" name="Approved" stackId="decisions" fill="var(--safe)" maxBarSize={44} />
                <Bar dataKey="overridden" name="Override" stackId="decisions" fill="var(--danger)" maxBarSize={44} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
      {history.loading && !entries.length ? <SkeletonGrid count={2} /> : filtered.length ? (
        <section className="card page-section">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Supervisor note</th>
                  <th>First-slot changes</th>
                  <th>Moves in next 2 h</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((entry) => {
                  const firstSlot = firstSlotRationales(entry.plan, workers);
                  const hasSlots = Boolean(entry.plan?.slots?.length);
                  const horizonMoves = hasSlots ? countHorizonMoves(entry.plan.slots, workers) : null;
                  return (
                    <tr key={entry.id}>
                      <td>{entry.id}</td>
                      <td>{new Date(entry.created_at).toLocaleString()}</td>
                      <td>{entry.status}</td>
                      <td>{entry.reason || "—"}</td>
                      <td>{firstSlot.length ? firstSlot.join(" · ") : "None"}</td>
                      <td>{horizonMoves == null ? "—" : `${horizonMoves} (incl. rest)`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : <EmptyState>No saved history matches these filters yet.</EmptyState>}
    </>
  );
}

function SystemPage({ status, health, method, zones, error }) {
  const cards = [
    ["API", health?.status === "ok" ? "Online" : "Unavailable", Server, Boolean(health?.status === "ok")],
    ["Database", health?.database || "Unknown", Database, Boolean(health?.database)],
    ["MQTT", health?.mqtt_connected ? "Connected" : "Disconnected", Cloud, Boolean(health?.mqtt_connected)],
    ["Ironing sensor", status?.sensor?.online ? "Live" : "Offline / stale", status?.sensor?.online ? Wifi : WifiOff, Boolean(status?.sensor?.online)],
  ];
  const example = method?.wbgt?.example_39c_air_40_percent_rh;
  return (
    <>
      <PageTitle eyebrow="SYSTEM & METHOD" title="What HeatShift knows — and assumes" note="Read-only diagnostics and model disclosure from the API." />
      <ErrorNotice error={error} />
      <div className="system-grid">{cards.map(([label, value, Icon, good]) => <article className="card status-card" key={label}><span className={`stat-icon ${good ? "" : "orange"}`}><Icon size={20} /></span><span><strong>{label}</strong><small>{value}</small></span></article>)}</div>
      <section className="card page-section"><h2>Method and assumptions</h2>
        <details className="method-details" open><summary>WBGT calculation</summary>
          <p>{method?.wbgt?.formula || "WBGT is estimated from air temperature and relative humidity."} The natural wet-bulb input is estimated using the Stull (2011) approximation. No globe sensor, radiant heat, or steam multiplier is included in this model.</p>
          {example && <p>Example from the API: {example.air_temperature_c}°C air at {example.relative_humidity_percent}% RH gives wet-bulb estimate {example.wet_bulb_c}°C and model WBGT {example.wbgt_c}°C. If the dashboard instead shows the fail-safe {method.wbgt.missing_sensor_wbgt_c}°C when no live ironing reading exists, that is the unknown-sensor setting—not the formula output.</p>}
        </details>
        <details className="method-details"><summary>Placeholder work/rest table</summary>
          <p className="muted">These table values are placeholders, not occupational guidance.</p>
          <div className="table-wrap"><table><thead><tr><th>Intensity</th><th>WBGT thresholds °C</th><th>Work fractions</th></tr></thead><tbody>{Object.entries(method?.work_rest_table || {}).map(([intensity, rows]) => <tr key={intensity}><th>{intensity}</th><td>{rows.map(([threshold]) => threshold).join(" · ")}</td><td>{rows.map(([, fraction]) => fraction).join(" · ")}</td></tr>)}</tbody></table></div>
        </details>
        <details className="method-details"><summary>Assumptions and limitations</summary>
          <ul><li>Station rates and worker skills are sample data; display names are labeled Sample workers.</li><li>Sewing and finishing conditions are simulated; ironing readings use MQTT when fresh.</li><li>A stale/missing ironing sensor uses the API's fail-safe unknown WBGT value.</li><li>WIP and line output are planning estimates, not measured garment counts.</li><li>HeatShift is a decision-support demo, not a medical or regulatory device.</li></ul>
        </details>
        <details className="method-details"><summary>Heat safety accounting</summary><p>Rolling window: {method?.heat_window_slots || "—"} slots × {method?.slot_minutes || "—"} minutes, with a load cap of {method?.heat_limit_load || "—"}. Restricted-heat worker-minutes count work in stations below a full work fraction; they are not the same as a rolling-load-limit violation.</p></details>
      </section>
      <section className="card page-section"><div className="section-heading"><div><h2>Zone readings</h2><p>Current source and values.</p></div><Thermometer size={18} /></div><ZoneStrip zones={zones} method={method} /></section>
    </>
  );
}

function Sidebar({ page, workers, onNavigate }) {
  const profile = workers[0];
  return (
    <aside className="sidebar icon-rail">
      <button type="button" className="rail-logo" aria-label="HeatShift home" onClick={() => onNavigate("Home")}><Flame size={22} /></button>
      <nav className="sidebar-nav" aria-label="Main navigation">
        {RAIL_ITEMS.map(([name, label, Icon]) => (
          <button type="button" key={name} title={name} className={`rail-link ${page === name ? "active" : ""}`} onClick={() => onNavigate(name)}>
            <Icon size={20} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <button type="button" className="rail-profile" aria-label="Open sample workers" title={profile ? displayName(profile) : "Sample workers"} onClick={() => onNavigate("Workers")}>
        {profile ? <WorkerAvatar id={profile.id} name={displayName(profile)} size={40} /> : <Users size={20} />}
      </button>
    </aside>
  );
}

function App() {
  const [page, setPage] = useState("Live Floor");
  const [refresh, setRefresh] = useState(0);
  const [plan, setPlan] = useState(null);
  const [adminKey, setAdminKey] = useState("");
  const [toast, setToast] = useState("");
  const previousRisk = useRef(null);
  const zoneResource = useResource("/zones", refresh, 5000);
  const stationsResource = useResource("/stations", refresh);
  const workersResource = useResource("/workers", refresh, 15000);
  const statusResource = useResource("/status", refresh, 5000);
  const healthResource = useResource("/health", refresh, 15000);
  const methodResource = useResource("/method", refresh);
  const metricsResource = useResource("/metrics", refresh);
  const logResource = useResource("/log", refresh, 15000);
  const readingsResource = useResource("/readings?zone=ironing&minutes=60", refresh, 15000);
  const zones = zoneResource.data || [];
  const stations = stationsResource.data?.stations || [];
  const workers = workersResource.data?.workers || [];
  const method = methodResource.data;
  const log = logResource.data || [];
  const savedPlanEntry = log.find((entry) => entry.status === "proposed") || log[0];
  const savedPlan = savedPlanEntry?.plan
    ? { ...savedPlanEntry.plan, decision_created_at: savedPlanEntry.created_at }
    : null;
  const activePlan = plan || savedPlan;
  const matchingLogEntry = activePlan?.plan_id
    ? log.find((entry) => entry.id === activePlan.plan_id)
    : savedPlanEntry;
  const latestPlanApproved = matchingLogEntry?.status === "approved";
  const changePage = (next) => setPage(next);
  const refreshAll = () => setRefresh((value) => value + 1);
  const refreshLog = useCallback(async () => {
    const entries = await api("/log");
    setRefresh((value) => value + 1);
    return entries;
  }, []);

  useEffect(() => {
    if (!zones.length) return;
    const riskStamp = zones.map((zone) => `${zone.zone}:${zone.status}`).join("|");
    if (previousRisk.current && previousRisk.current !== riskStamp) {
      setToast("A zone heat-risk level changed. Review the latest station plan.");
      window.setTimeout(() => setToast(""), 5000);
    }
    previousRisk.current = riskStamp;
  }, [zones]);

  let content;
  if (page === "Live Floor") content = <LiveFloorPage page={page} zones={zones} zoneError={zoneResource.error} stations={stations} plan={activePlan} planApproved={latestPlanApproved} workers={workers} method={method} readings={readingsResource.data?.readings || []} readingsLoading={readingsResource.loading} status={statusResource.data} health={healthResource.data} onNavigate={changePage} onReview={() => changePage("Rotation Plan")} onWhatIf={() => changePage("What-if Simulator")} onRefresh={refreshAll} />;
  else if (page === "Rotation Plan") content = <PlanPage plan={activePlan} setPlan={setPlan} stations={stations} workers={workers} zones={zones} method={method} refreshLog={refreshLog} onGenerate={refreshLog} onWhatIf={() => changePage("What-if Simulator")} adminKey={adminKey} onAdminKeyChange={setAdminKey} />;
  else if (page === "Workers") content = <WorkersPage workers={workers} stations={stations} zones={zones} plan={activePlan} method={method} error={workersResource.error} loading={workersResource.loading} />;
  else if (page === "What-if Simulator") content = <WhatIfPage stations={stations} workers={workers} currentPlan={activePlan} method={method} />;
  else if (page === "Impact") content = <ImpactPage metrics={metricsResource.data} />;
  else if (page === "Home") content = <HomePage metrics={metricsResource.data} stations={stations} zones={zones} workers={workers} plan={activePlan} method={method} onNavigate={changePage} />;
  else if (page === "History") content = <HistoryPage error={logResource.error} workers={workers} />;
  else content = <SystemPage status={statusResource.data} health={healthResource.data} method={method} zones={zones} error={statusResource.error || healthResource.error || methodResource.error} />;

  return (
    <div className="app-shell">
      <Sidebar page={page} workers={workers} onNavigate={changePage} />
      <main className={`main-content ${page === "Live Floor" ? "floor-main" : page === "Home" ? "home-main" : ""}`}>
        <div className={`page-content ${page === "Live Floor" ? "floor-content" : page === "Home" ? "home-content" : ""}`}>{content}</div>
        <footer className="page-footer"><strong>Sample workers.</strong> Simulated from sample inputs; work/rest limits are placeholders. HeatShift is a decision-support demo, not a medical or regulatory device.</footer>
      </main>
      {toast && <div className="notice success toast" role="status"><Activity size={16} />{toast}</div>}
    </div>
  );
}

export default App;
