function assignmentFor(slots, workerId, index) {
  return slots[index]?.assignments?.find((assignment) => assignment.worker_id === workerId);
}

export function buildWorkerBlocks(slots, workerId, change) {
  const firstAssignment = assignmentFor(slots, workerId, 0);
  let previousStation = change
    ? change.from_station || null
    : firstAssignment?.station_id || null;
  const blocks = [];

  slots.forEach((slot, index) => {
    const assignment = assignmentFor(slots, workerId, index);
    const stationId = assignment?.station_id || null;
    const differsFromPrevious = stationId !== previousStation;
    const lastBlock = blocks[blocks.length - 1];

    if (lastBlock?.stationId === stationId) {
      lastBlock.length += 1;
    } else {
      blocks.push({
        stationId,
        startIndex: index,
        length: 1,
        assignment,
        changed: index === 0 && Boolean(change) && differsFromPrevious,
        moved: index > 0 && differsFromPrevious && stationId !== null,
      });
    }

    previousStation = stationId;
  });

  return blocks;
}

export function countHorizonMoves(slots = [], workers = []) {
  if (!slots || slots.length < 2) return 0;
  const workerIds = new Set(workers.map((worker) => worker.id));
  slots.forEach((slot) => {
    (slot.assignments || []).forEach((assignment) => {
      if (assignment?.worker_id) workerIds.add(assignment.worker_id);
    });
  });

  let moves = 0;
  workerIds.forEach((workerId) => {
    for (let index = 1; index < slots.length; index += 1) {
      const prevStation = assignmentFor(slots, workerId, index - 1)?.station_id || null;
      const currStation = assignmentFor(slots, workerId, index)?.station_id || null;
      if (currStation !== prevStation) {
        moves += 1;
      }
    }
  });
  return moves;
}
