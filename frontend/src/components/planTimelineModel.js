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
