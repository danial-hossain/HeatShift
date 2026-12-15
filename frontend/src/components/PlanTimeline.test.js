import assert from "node:assert/strict";
import test from "node:test";
import { buildWorkerBlocks } from "./planTimelineModel.js";

function slot(stations) {
  return {
    assignments: Object.entries(stations)
      .filter(([, stationId]) => stationId !== null)
      .map(([workerId, stationId]) => ({ worker_id: workerId, station_id: stationId })),
  };
}

test("first-slot outline is limited to changed workers and unchanged blocks merge", () => {
  const slots = [
    slot({ unchanged: "collar", changed: "ironing" }),
    slot({ unchanged: "collar", changed: "ironing" }),
    slot({ unchanged: "collar", changed: null }),
  ];

  const unchangedBlocks = buildWorkerBlocks(slots, "unchanged");
  const changedBlocks = buildWorkerBlocks(slots, "changed", { from_station: "collar" });

  assert.deepEqual(
    unchangedBlocks.map(({ stationId, startIndex, length, changed }) => ({
      stationId, startIndex, length, changed,
    })),
    [{ stationId: "collar", startIndex: 0, length: 3, changed: false }],
  );
  assert.equal(changedBlocks[0].changed, true);
  assert.equal(changedBlocks[0].length, 2);
  assert.equal(changedBlocks[1].stationId, null);
  assert.equal(changedBlocks[1].changed, false);
  assert.equal(changedBlocks[1].moved, false);
});

test("later moves are marked only on changed station blocks, never on rest", () => {
  const slots = [
    slot({ worker: "collar" }),
    slot({ worker: "sleeve" }),
    slot({ worker: null }),
    slot({ worker: null }),
    slot({ worker: "button" }),
  ];

  const blocks = buildWorkerBlocks(slots, "worker");

  assert.deepEqual(
    blocks.map(({ stationId, startIndex, length, moved }) => ({
      stationId, startIndex, length, moved,
    })),
    [
      { stationId: "collar", startIndex: 0, length: 1, moved: false },
      { stationId: "sleeve", startIndex: 1, length: 1, moved: true },
      { stationId: null, startIndex: 2, length: 2, moved: false },
      { stationId: "button", startIndex: 4, length: 1, moved: true },
    ],
  );
});
