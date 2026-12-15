import { Coffee, Flame, MoveRight, Shirt } from "lucide-react";
import { WorkerAvatar } from "../illustrations/index.jsx";
import { buildWorkerBlocks } from "./planTimelineModel.js";

const slotMinutes = 15;

function workerName(worker) {
  return worker?.display_name || worker?.id || "Unassigned";
}

function topSkill(worker) {
  const [station, value] = Object.entries(worker?.skills || {})
    .sort((left, right) => Number(right[1]) - Number(left[1]))[0] || [];
  return station ? `${station} ${Number(value).toFixed(2)}` : "No listed skills";
}

function timeLabel(start, slot) {
  const date = new Date(start.getTime() + slot * slotMinutes * 60_000);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function firstSlotRationales(plan, workers = []) {
  const shown = new Map(
    (plan?.slots?.[0]?.assignments || []).map((assignment) => [
      assignment.worker_id,
      assignment.station_id,
    ]),
  );
  const names = new Map(workers.map((worker) => [worker.id, workerName(worker)]));
  return (plan?.changes || [])
    .filter((change) => change.from_station !== (shown.get(change.worker_id) || null))
    .map((change) => {
      const actualStation = shown.get(change.worker_id) || null;
      return actualStation
        ? `${names.get(change.worker_id) || change.worker_id}: assigned to ${actualStation}; changed from ${change.from_station || "rest"}.`
        : `${names.get(change.worker_id) || change.worker_id}: resting instead of ${change.from_station || "an assigned station"}.`;
    });
}

export default function PlanTimeline({ plan, workers = [], stations = [] }) {
  const slots = plan?.slots || [];
  const stationById = new Map(stations.map((station) => [station.id, station]));
  const changeByWorker = new Map((plan?.changes || []).map((change) => [change.worker_id, change]));
  const start = new Date();
  if (!workers.length || !slots.length) {
    return <div className="empty-state">Generate a plan to view worker assignments and paid rest intervals.</div>;
  }
  return (
    <div className="timeline-wrap" aria-label="Two-hour worker assignment timeline">
      <div className="timeline" style={{ "--slot-count": slots.length }}>
        <div className="timeline-header">
          <span>Sample workers</span>
          {slots.map((slot, index) => <span key={slot.slot ?? index}>{timeLabel(start, index)}</span>)}
        </div>
        {workers.map((worker) => {
          const change = changeByWorker.get(worker.id);
          const blocks = buildWorkerBlocks(slots, worker.id, change);
          return (
            <div className="timeline-row" key={worker.id}>
              <div className="timeline-worker">
                <WorkerAvatar id={worker.id} name={workerName(worker)} size={34} />
                <span><strong>{workerName(worker)}</strong><small>{topSkill(worker)}</small></span>
              </div>
              {blocks.map((block) => {
                const assignment = block.assignment;
                const stationId = block.stationId;
                const station = stationById.get(stationId);
                const isRest = !assignment;
                const isHot = Boolean(assignment && (
                  station?.zone === "ironing" || Number(assignment.work_fraction) < 1
                ));
                const reason = isRest ? "Paid rest in this interval." : `Assigned to ${stationId}.`;
                const label = isRest
                  ? "Paid rest"
                  : `${stationId}${block.changed ? " ← swaps in" : block.moved ? " ← moved" : ""}`;
                const time = timeLabel(start, block.startIndex);
                const endTime = timeLabel(start, block.startIndex + block.length);
                const title = [
                  `${workerName(worker)}: ${isRest ? "rest" : stationId}`,
                  `Time ${time}–${endTime}`,
                  assignment ? `WBGT ${Number(assignment.wbgt_c).toFixed(1)}°C` : "",
                  reason,
                ].filter(Boolean).join(" · ");
                return (
                  <button
                    className={`slot-cell ${isRest ? "rest" : isHot ? "hot" : "cool"} ${block.changed ? "changed" : ""}`}
                    type="button"
                    key={`${worker.id}-${block.startIndex}`}
                    style={{ gridColumn: `${block.startIndex + 2} / span ${block.length}` }}
                    title={title}
                    aria-label={title}
                  >
                    {isRest ? <Coffee size={14} aria-hidden="true" /> : isHot ? <Flame size={14} aria-hidden="true" /> : <Shirt size={14} aria-hidden="true" />}
                    <span>{label}</span>
                    {block.moved && <MoveRight size={12} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
