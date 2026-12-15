import { useCallback, useEffect, useMemo, useState } from "react";

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
const NAV_ITEMS = [
  ["Live Floor", "Live Floor"],
  ["Rotation Plan", "Rotation Plan"],
  ["Workers", "Workers"],
  ["What-if Simulator", "What-if Simulator"],
  ["Impact", "Impact"],
  ["Home", "Home"],
  ["History", "History"],
  ["System & Method", "System & Method"],
];

async function api(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.detail || `API request failed (${response.status})`);
  }
  return body;
}

function useResource(path, refresh = 0, interval = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setData(await api(path));
      setError("");
    } catch (issue) {
      setError(issue.message);
    }
  }, [path]);
  useEffect(() => {
    load();
    if (!interval) return undefined;
    const timer = window.setInterval(load, interval);
    return () => window.clearInterval(timer);
  }, [load, interval, refresh]);
  return { data, error, reload: load };
}

function ErrorNotice({ error }) {
  return error ? <div className="notice error">API error: {error}</div> : null;
}

function EmptyState({ children }) {
  return <div className="empty-state">{children}</div>;
}

function PageTitle({ eyebrow, title, note }) {
  return (
    <header className="page-title">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
      </div>
      {note && <p className="title-note">{note}</p>}
    </header>
  );
}

function ZoneCards({ zones }) {
  if (!zones?.length) return <EmptyState>Zone readings are not available from the API.</EmptyState>;
  return (
    <div className="zone-grid">
      {zones.map((zone) => (
        <article className={`zone-card ${zone.status}`} key={zone.zone}>
          <div className="zone-top">
            <span className="status-dot" aria-label={zone.status} />
            <span>{zone.zone}</span>
            <span className="source-tag">{zone.source}</span>
          </div>
          <strong>{zone.wbgt_c?.toFixed(1)}°</strong>
          <span className="muted">WBGT</span>
          <div className="zone-bottom">
            <span>{zone.temp_c == null ? "—" : `${Number(zone.temp_c).toFixed(1)}°C air`}</span>
            <span>{zone.simulated ? "SIMULATED" : zone.stale ? "STALE / OFFLINE" : zone.online === false ? "OFFLINE" : "CURRENT"}</span>
          </div>
        </article>
      ))}
    </div>
  );
}

function FloorDiagram({ stations, plan }) {
  const firstSlot = plan?.slots?.[0];
  const assignments = firstSlot?.assignments || [];
  const byStation = Object.fromEntries(assignments.map((entry) => [entry.station_id, entry]));
  if (!stations?.length) return <EmptyState>Station definitions are unavailable.</EmptyState>;
  return (
    <div className="line-wrap">
      <div className="line-label">LINE 3 · CURRENT SLOT</div>
      <div className="station-line">
        {stations.map((station, index) => {
          const entry = byStation[station.id];
          return (
            <div className="line-item" key={station.id}>
              <article className={`station-card ${entry ? "occupied" : "buffer"}`}>
                <span className="station-zone">{station.zone}</span>
                <h3>{station.id}</h3>
                <strong>{entry ? entry.worker_id : "WIP BUFFER"}</strong>
                <span>{entry ? `Skill ${Number(entry.skill).toFixed(2)}` : "Station empty"}</span>
              </article>
              {index < stations.length - 1 && <span className="line-arrow">→</span>}
            </div>
          );
        })}
      </div>
      <div className="rest-strip">
        <span className="rest-icon">Ⅱ</span>
        <span>Paid rest this slot:</span>
        <strong>{firstSlot?.rest?.join(", ") || "No plan loaded"}</strong>
      </div>
    </div>
  );
}

function HomePage() {
  return (
    <>
      <PageTitle eyebrow="HEATSHIFT / AUST" title="Safer shifts. Steady lines." note="Supervisor-approved heat-aware line balancing" />
      <section className="hero">
        <div>
          <p className="eyebrow">THE PROBLEM</p>
          <h2>Hot stations can keep the same worker exposed all shift.</h2>
          <p>Fixed operations and piece-rate pressure make breaks hard to take. When one worker steps away, a bottleneck can threaten line output.</p>
        </div>
        <div className="hero-solution">
          <p className="eyebrow">THE SOLUTION</p>
          <h2>Rotate by skill. Schedule paid rest. Keep the line moving.</h2>
          <p>HeatShift reads zone heat, estimates WBGT, and proposes a new station-and-rest plan every 15 minutes. A supervisor approves or overrides every proposal.</p>
        </div>
      </section>
      <section className="panel">
        <h2>From sensor to supervisor</h2>
        <div className="flow">
          {["ESP32 + DHT22", "MQTT · ironing", "WBGT + history", "CP-SAT plan", "Supervisor approval"].map((item, index) => (
            <div className="flow-step" key={item}><span>0{index + 1}</span><strong>{item}</strong></div>
          ))}
        </div>
        <p className="muted">Sewing and finishing conditions are simulated in this demo. Worker skills and station rates are flagged sample data.</p>
      </section>
      <section className="callout">
        <strong>Novelty, stated narrowly:</strong> ergonomic assembly-line balancing has prior work; HeatShift explores time-varying heat exposure and near-real-time rebalancing.
      </section>
    </>
  );
}

function LiveFloorPage({ zones, zoneError, stations, plan, log }) {
  const [demoMode, setDemoMode] = useState(false);
  const [demoReading, setDemoReading] = useState(null);
  const [demoError, setDemoError] = useState("");
  const ironing = zones?.find((zone) => zone.zone === "ironing");
  const demoAvailable = ironing && ironing.online !== true;
  useEffect(() => {
    if (!demoMode || !demoAvailable) return undefined;
    let active = true;
    const loadDemoReading = async () => {
      try {
        const reading = await api("/demo/ironing");
        if (active) {
          setDemoReading(reading);
          setDemoError("");
        }
      } catch (issue) {
        if (active) setDemoError(issue.message);
      }
    };
    loadDemoReading();
    const timer = window.setInterval(loadDemoReading, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [demoMode, demoAvailable]);
  const displayedZones = useMemo(() => {
    if (!demoMode || !demoAvailable || !demoReading) return zones;
    return zones.map((zone) => zone.zone === "ironing"
      ? { ...zone, ...demoReading, online: null, stale: false }
      : zone);
  }, [demoMode, demoAvailable, demoReading, zones]);
  return (
    <>
      <PageTitle eyebrow="LIVE FLOOR" title="Heat across the line" note="Ironing telemetry is live only when its sensor is online." />
      <ErrorNotice error={zoneError} />
      {demoMode && <ErrorNotice error={demoError} />}
      {demoAvailable && <section className="panel demo-controls">
        <label><input type="checkbox" checked={demoMode} onChange={(event) => setDemoMode(event.target.checked)} /> Demo mode (ironing)</label>
        <span className="muted">Uses a simulated fake-sensor-style temperature curve; does not change planning inputs or save readings.</span>
      </section>}
      {demoMode && demoAvailable && <div className="notice warning">SIMULATED — demo values only; live sensor is offline.</div>}
      <ZoneCards zones={displayedZones} />
      <FloorDiagram stations={stations} plan={plan || log?.[0]?.plan} />
    </>
  );
}

function DecisionLog({ entries }) {
  if (!entries?.length) return <EmptyState>No saved supervisor decisions yet.</EmptyState>;
  return (
    <div className="decision-list">
      {entries.map((entry) => (
        <article className="decision-row" key={entry.id}>
          <div className="decision-meta"><strong>#{entry.id} · {entry.status}</strong><time>{new Date(entry.created_at).toLocaleString()}</time></div>
          {entry.reason && <p>{entry.reason}</p>}
          {(entry.plan?.why || []).map((why, index) => <p className="why" key={`${entry.id}-${index}`}>↳ {why}</p>)}
        </article>
      ))}
    </div>
  );
}

function PlanPage({ plan, setPlan, refreshLog, workers, stations, zones }) {
  const [adminKey, setAdminKey] = useState("");
  const [reason, setReason] = useState("");
  const [changes, setChanges] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [log, setLog] = useState([]);
  useEffect(() => { api("/log").then(setLog).catch((issue) => setError(issue.message)); }, [refreshLog]);
  const headers = { "X-Admin-Key": adminKey };

  async function generatePlan() {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api("/plan", { method: "POST", headers });
      setPlan(result);
      setMessage(`Plan #${result.plan_id} proposed. Review the first slot and rationale.`);
      setLog(await refreshLog());
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }

  async function approvePlan() {
    if (!plan) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api("/approve", { method: "POST", headers, body: JSON.stringify({ plan_id: plan.plan_id }) });
      setMessage(result.reason);
      setLog(await refreshLog());
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }

  async function submitOverride() {
    if (!plan) return;
    const assignments = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== ""));
    const normalized = Object.fromEntries(Object.entries(assignments).map(([station, worker]) => [station, worker === "__rest__" ? null : worker]));
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api("/override", {
        method: "POST", headers,
        body: JSON.stringify({ plan_id: plan.plan_id, reason, assignments: normalized }),
      });
      setMessage(`Plan overridden: ${result.reason}`);
      setLog(await refreshLog());
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageTitle eyebrow="ROTATION PLAN" title="Review before the next slot" note="Every proposal requires supervisor approval or a validated override." />
      <section className="panel action-panel">
        <label className="field">Admin key<input type="password" autoComplete="current-password" value={adminKey} onChange={(event) => setAdminKey(event.target.value)} placeholder="Enter ADMIN_KEY" /></label>
        <button className="button primary" disabled={busy || !adminKey} onClick={generatePlan}>{busy ? "Working…" : "Generate plan"}</button>
      </section>
      <ErrorNotice error={error} />
      {message && <div className="notice success">{message}</div>}
      {!plan ? <EmptyState>Generate a proposal to review the rotation and rest plan.</EmptyState> : (
        <>
          <div className="panel plan-summary">
            <div><span className="eyebrow">SOLVER</span><strong>{plan.solver_status}</strong></div>
            <div><span className="eyebrow">MIN STATION OUTPUT</span><strong>{Number(plan.min_station_output_pieces || 0).toFixed(2)} pcs / horizon</strong></div>
            <div><span className="eyebrow">PLAN ID</span><strong>#{plan.plan_id}</strong></div>
          </div>
          <FloorDiagram stations={stations} plan={plan} />
          {plan.stopped_stations?.length > 0 && <div className="notice warning">Stopped stations: {plan.stopped_stations.map((station) => `${station.station_id} (${station.wbgt_c.toFixed(1)}°C WBGT)`).join(", ")}</div>}
          <section className="panel">
            <h2>Why this change?</h2>
            {(plan.why || []).length ? plan.why.map((item, index) => <p className="why" key={index}>{item}</p>) : <p className="muted">No worker assignment changes from the baseline.</p>}
          </section>
          <section className="panel">
            <h2>Supervisor decision</h2>
            <div className="button-row">
              <button className="button primary" disabled={busy || !adminKey} onClick={approvePlan}>Approve first slot</button>
            </div>
            <h3>Override first slot</h3>
            <p className="muted">Blank means keep the proposed assignment. Invalid skills or unsafe exposure are rejected by the API.</p>
            <div className="override-grid">
              {stations?.map((station) => (
                <label className="field" key={station.id}>{station.id}
                  <select value={changes[station.id] || ""} onChange={(event) => setChanges({ ...changes, [station.id]: event.target.value })}>
                    <option value="">Keep proposed</option>
                    <option value="__rest__">Leave empty / rest</option>
                    {workers?.map((worker) => <option key={worker.id} value={worker.id}>{worker.id}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <label className="field">Reason for override<textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} /></label>
            <button className="button secondary" disabled={busy || !adminKey || reason.trim().length < 3} onClick={submitOverride}>Submit validated override</button>
          </section>
          <section className="panel">
            <h2>Saved decisions</h2>
            <DecisionLog entries={log} />
          </section>
        </>
      )}
    </>
  );
}

function WorkersPage({ workers, error }) {
  const stationIds = useMemo(() => Object.keys(workers?.[0]?.skills || {}), [workers]);
  return (
    <>
      <PageTitle eyebrow="WORKERS" title="Skills, exposure, and rest" note="Sample skill matrix; exposure and rest come from approved or overridden slots." />
      <ErrorNotice error={error} />
      {!workers?.length ? <EmptyState>Worker data is not available from the API.</EmptyState> : (
        <div className="table-scroll"><table>
          <thead><tr><th>Worker</th>{stationIds.map((id) => <th key={id}>{id}</th>)}<th>Exposure load today</th><th>Rest today</th></tr></thead>
          <tbody>{workers.map((worker) => <tr key={worker.id}><th>{worker.id}</th>
            {stationIds.map((id) => <td key={id}>{Number(worker.skills[id]).toFixed(2)}</td>)}
            <td>{Number(worker.today_exposure_load).toFixed(2)}</td><td>{worker.today_rest_minutes} min</td>
          </tr>)}</tbody>
        </table></div>
      )}
    </>
  );
}

function WhatIfPage({ stations }) {
  const [zone, setZone] = useState("ironing");
  const [temp, setTemp] = useState("");
  const [humidity, setHumidity] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(event) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const plan = await api("/simulate", { method: "POST", body: JSON.stringify({ zone, temp: Number(temp), hum: Number(humidity) }) });
      setResult(plan);
    } catch (issue) { setError(issue.message); }
    finally { setBusy(false); }
  }
  return (
    <>
      <PageTitle eyebrow="WHAT-IF SIMULATOR" title="Try a hotter zone" note="A simulation returns a real optimizer proposal; it saves no plan and changes no history." />
      <form className="panel what-if-form" onSubmit={run}>
        <label className="field">Zone<select value={zone} onChange={(event) => setZone(event.target.value)}>{["sewing", "ironing", "finishing"].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label className="field">Air temperature °C<input type="number" min="-20" max="50" step="0.1" value={temp} onChange={(event) => setTemp(event.target.value)} required /></label>
        <label className="field">Relative humidity %<input type="number" min="5" max="99" step="0.1" value={humidity} onChange={(event) => setHumidity(event.target.value)} required /></label>
        <button className="button primary" disabled={busy}>{busy ? "Simulating…" : "Simulate plan"}</button>
      </form>
      <ErrorNotice error={error} />
      {result && <section className="panel">
        <div className="plan-summary"><div><span className="eyebrow">SIMULATION ONLY</span><strong>{result.solver_status}</strong></div><div><span className="eyebrow">MIN OUTPUT</span><strong>{Number(result.min_station_output_pieces).toFixed(2)} pcs</strong></div></div>
        {result.stopped_stations?.length > 0 && <div className="notice warning">Stopped: {result.stopped_stations.map((item) => item.station_id).join(", ")}</div>}
        <FloorDiagram stations={stations} plan={result} />
        {(result.why || []).map((why, index) => <p className="why" key={index}>{why}</p>)}
      </section>}
    </>
  );
}

function ImpactPage({ data, error }) {
  const strategyLabels = {
    fixed_no_rest: "Fixed best-skill · no rest",
    fixed_table_rest: "Fixed best-skill · table rest",
    heatshift_floor: "HeatShift · throughput floor",
    heatshift_safety_matched: "Perfect foresight (upper bound)",
    heatshift_safety_matched_rolling: "Rolling, real-time",
  };
  const headlineRows = (data?.results || []).filter((row) =>
    row.strategy === "fixed_table_rest" ||
    row.strategy === "heatshift_safety_matched_rolling"
  );
  const tradeoffFields = [
    ["dataset", "Dataset"],
    ["minimum_throughput_ratio", "Throughput floor"],
    ["throughput_floor_met_replans", "Replans meeting floor"],
    ["unsafe_worker_minutes", "Restricted-heat work minutes"],
    ["line_output_pieces", "Line output (finished garments)"],
    ["bottleneck_pieces_per_hour", "Line output pieces/hour"],
    ["optimizer_optimal_plans", "Optimal replans"],
    ["optimizer_feasible_plans", "Feasible replans"],
  ];
  return (
    <>
      <PageTitle eyebrow="IMPACT" title="Rolling safety-matched comparison" note="Simulated from sample inputs; work/rest limits are placeholders" />
      <ErrorNotice error={error} />
      {!data?.available ? <EmptyState>Simulation results are not available. Run <code>python simulator.py</code> to generate results/results.csv.</EmptyState> : (
        <>
          <div className="notice warning">SIMULATED — ORIGINAL SAMPLE AND CROSS-TRAINING SCENARIO</div>
          <div className="metric-grid">{headlineRows.map((row) => <article className="metric-card" key={`${row.dataset}-${row.strategy}`}>
            <span className="eyebrow">{row.dataset} · {strategyLabels[row.strategy] || row.strategy}</span>
            <strong>{Number(row.line_output_pieces).toFixed(2)}</strong><span>line output garments</span>
            <strong>{Number(row.unsafe_worker_minutes).toFixed(1)}</strong><span>restricted-heat worker-minutes* {row.safety_budget_worker_minutes != null ? `(cap ${row.safety_budget_worker_minutes})` : row.strategy === "fixed_table_rest" ? "(baseline)" : ""}</span>
          </article>)}</div>
          <p className="muted">* These are minutes worked at stations whose placeholder work fraction is below 1.0. They measure restricted-heat exposure time and do not by themselves mean the rolling load cap was exceeded.</p>
          <p className="muted">Line output is the minimum cumulative output across serial stations, assuming zero opening WIP. WIP shifts timing; it cannot increase completed garments beyond the bottleneck station.</p>
          <div className="table-scroll"><table><thead><tr><th>Dataset</th><th>Strategy</th><th>Restricted-heat worker-min</th><th>Line output garments</th><th>Line output pieces/hour</th><th>Solver optimal</th><th>Solver feasible</th></tr></thead>
            <tbody>{data.results.map((row) => <tr key={`${row.dataset}-${row.strategy}`}><td>{row.dataset}</td><td>{strategyLabels[row.strategy] || row.strategy}</td><td>{row.unsafe_worker_minutes}</td><td>{row.line_output_pieces}</td><td>{row.bottleneck_pieces_per_hour}</td><td>{row.optimizer_optimal_plans}</td><td>{row.optimizer_feasible_plans}</td></tr>)}</tbody></table></div>
          {data.sensitivity?.length > 0 && <section className="panel">
            <h2>Table-rest sensitivity</h2>
            <p className="muted">The strictness adjustment scales scheduled rest slots (rounded to whole slots); zero-work stations remain stopped. Each rolling HeatShift row receives the same restricted-minute budget as its table-rest counterpart.</p>
            <div className="table-scroll"><table>
              <thead><tr><th>Dataset</th><th>Table-rest limit</th><th>Strategy</th><th>Safety budget (worker-min)</th><th>Restricted (worker-min)</th><th>Line output garments</th><th>Optimal/feasible</th></tr></thead>
              <tbody>{data.sensitivity.map((row, index) => <tr key={`${row.dataset}-${row.table_rest_strictness}-${row.strategy}-${index}`}>
                <td>{row.dataset}</td><td>{row.table_rest_strictness}</td><td>{row.strategy === "fixed_table_rest" ? "Table rest" : "Rolling, real-time"}</td>
                <td>{row.safety_budget_worker_minutes || row.unsafe_worker_minutes}</td><td>{Number(row.unsafe_worker_minutes).toFixed(0)}</td>
                <td>{Number(row.line_output_pieces).toFixed(2)}</td><td>{row.optimizer_optimal_plans}/{row.optimizer_feasible_plans}</td>
              </tr>)}</tbody>
            </table></div>
          </section>}
          {data.tradeoff?.length > 0 && <>
            <section className="panel">
              <h2>Throughput-floor trade-off</h2>
              <p className="muted">Simulated from sample inputs. Each row reruns HeatShift on the same seeded temperature profile.</p>
              <div className="table-scroll"><table>
                <thead><tr>{tradeoffFields.map(([, title]) => <th key={title}>{title}</th>)}</tr></thead>
                <tbody>{data.tradeoff.map((row) => <tr key={`${row.dataset}-${row.minimum_throughput_ratio}`}>
                  {tradeoffFields.map(([key]) => <td key={key}>{key === "dataset" ? row[key] : key === "minimum_throughput_ratio" ? `${(Number(row[key]) * 100).toFixed(0)}%` : key === "throughput_floor_met_replans" || key === "optimizer_optimal_plans" || key === "optimizer_feasible_plans" ? String(row[key]) : Number(row[key]).toFixed(2)}</td>)}
                </tr>)}</tbody>
              </table></div>
            </section>
          </>}
        </>
      )}
    </>
  );
}

function HistoryPage() {
  const [status, setStatus] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load(event) {
    event?.preventDefault();
    setLoading(true); setError("");
    try {
      const query = new URLSearchParams();
      if (status) query.set("status", status);
      if (start) query.set("start", new Date(start).toISOString());
      if (end) query.set("end", new Date(end).toISOString());
      setEntries(await api(`/log${query.size ? `?${query}` : ""}`));
    } catch (issue) { setError(issue.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  function exportCsv() {
    const rows = [["id", "created_at", "status", "reason", "why"]];
    entries.forEach((entry) => rows.push([
      entry.id, entry.created_at, entry.status, entry.reason || "", (entry.plan?.why || []).join(" | "),
    ]));
    const csv = rows.map((row) => row.map((field) => `"${String(field).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = "heatshift-history.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <>
      <PageTitle eyebrow="HISTORY" title="Supervisor decision log" note="Persistent API records; filter or export the records returned by the backend." />
      <form className="panel filter-bar" onSubmit={load}>
        <label className="field">Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option><option>proposed</option><option>approved</option><option>overridden</option></select></label>
        <label className="field">From<input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} /></label>
        <label className="field">To<input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} /></label>
        <button className="button primary" disabled={loading}>{loading ? "Loading…" : "Apply filters"}</button>
        <button className="button secondary" type="button" disabled={!entries.length} onClick={exportCsv}>Export CSV</button>
      </form>
      <ErrorNotice error={error} />
      <DecisionLog entries={entries} />
    </>
  );
}

function SystemPage({ status, error, zones }) {
  return (
    <>
      <PageTitle eyebrow="SYSTEM & METHOD" title="What HeatShift knows—and assumes" note="Sensor state is checked against the backend's latest reading." />
      <ErrorNotice error={error} />
      <section className="panel">
        <h2>Sensor status</h2>
        {!status ? <EmptyState>System status is not available from the API.</EmptyState> : <>
          <p><span className={`pill ${status.sensor.online ? "good" : "bad"}`}>{status.sensor.online ? "ONLINE" : "OFFLINE / STALE"}</span> Ironing DHT22 · {status.sensor.last_seen ? new Date(status.sensor.last_seen).toLocaleString() : "No reading received"}</p>
          <p className="muted">Expected MQTT topic: <code>{status.sensor.topic}</code>. Staleness threshold: 60 seconds.</p>
          <p>Database: <strong>{status.database}</strong>. CORS is restricted to the configured frontend origin.</p>
        </>}
      </section>
      <section className="panel">
        <h2>WBGT method</h2>
        <p>Indoor WBGT is approximated as 0.7 × Stull wet-bulb + 0.3 × air temperature. A globe sensor is not used; this estimate is not a certified WBGT measurement.</p>
        <p>The existing config.py work/rest thresholds are explicitly placeholders, not occupational guidance. A zero work fraction stops the affected station. Missing or stale ironing telemetry is fail-safe and also stops ironing.</p>
      </section>
      <section className="panel">
        <h2>Assumptions and limitations</h2>
        <ul className="plain-list">
          <li>Station rates and eight-worker skill values are sample data.</li>
          <li>Sewing and finishing temperatures are simulated; ironing uses live MQTT readings when online.</li>
          <li>The 1000-piece heat penalty and one empty WIP slot per station are demo model settings, not validated factory parameters.</li>
          <li>Plans cover two hours, but only the first 15-minute slot is recorded when approved or overridden.</li>
          <li>Optimized output is an estimate based on sample rates and skills, not observed production.</li>
        </ul>
      </section>
      <section className="panel">
        <h2>Current data provenance</h2>
        <ZoneCards zones={zones} />
      </section>
    </>
  );
}

function App() {
  const [page, setPage] = useState("Live Floor");
  const [refresh, setRefresh] = useState(0);
  const [plan, setPlan] = useState(null);
  const { data: zones, error: zoneError } = useResource("/zones", refresh, 5000);
  const { data: stationsData } = useResource("/stations", refresh);
  const { data: workersData, error: workerError } = useResource("/workers", refresh);
  const { data: status, error: statusError } = useResource("/status", refresh, 5000);
  const { data: metrics, error: metricsError } = useResource("/metrics", refresh);
  const { data: initialLog } = useResource("/log", refresh);
  const workers = workersData?.workers || [];
  const stations = stationsData?.stations || [];
  const log = initialLog || [];
  const refreshLog = useCallback(async () => {
    setRefresh((value) => value + 1);
    const records = await api("/log");
    if (records[0]?.status !== "proposed") setPlan(records[0]?.plan || null);
    return records;
  }, []);

  let content;
  switch (page) {
    case "Live Floor": content = <LiveFloorPage zones={zones} zoneError={zoneError} stations={stations} plan={plan} log={log} />; break;
    case "Rotation Plan": content = <PlanPage plan={plan} setPlan={setPlan} refreshLog={refreshLog} workers={workers} stations={stations} zones={zones} />; break;
    case "Workers": content = <WorkersPage workers={workers} error={workerError} />; break;
    case "What-if Simulator": content = <WhatIfPage stations={stations} />; break;
    case "Impact": content = <ImpactPage data={metrics} error={metricsError} />; break;
    case "Home": content = <HomePage />; break;
    case "History": content = <HistoryPage />; break;
    case "System & Method": content = <SystemPage status={status} error={statusError} zones={zones} />; break;
    default: content = <HomePage />;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">H</span><div><strong>HeatShift</strong><small>FACTORY FLOOR / LINE 3</small></div></div>
        <nav aria-label="Main navigation">
          {NAV_ITEMS.map(([label, title]) => <button key={label} className={`nav-item ${page === title ? "active" : ""}`} onClick={() => setPage(title)}>{label}</button>)}
        </nav>
        <div className="sidebar-footer"><span className={`connection-dot ${status?.sensor?.online ? "online" : ""}`} /> MQTT {status?.sensor?.online ? "online" : "offline"}<small>Supervisor controls enabled</small></div>
      </aside>
      <main className="main-content">
        <div className="topbar"><span>HEATSHIFT / LINE 3</span><button className="refresh-button" onClick={() => setRefresh((value) => value + 1)}>Refresh data ↻</button></div>
        <div className="page-content">{content}</div>
        <footer className="page-footer">HeatShift is a decision-support demo, not a medical or regulatory device.</footer>
      </main>
    </div>
  );
}

export default App;
