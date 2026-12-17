// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SyncAccumulator } from "../dev/client/web-chat/node_modules/matrix-js-sdk/lib/sync-accumulator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const roomId = "!p025-reentry:oysterun.local";

function matrixEvent(eventId, timestamp) {
  return {
    type: "m.room.message",
    event_id: eventId,
    sender: "@p025-owner:oysterun.local",
    origin_server_ts: timestamp,
    content: {
      msgtype: "m.text",
      body: `P025 event ${eventId}`,
    },
  };
}

function syncResponse({ nextBatch, events, prevBatch }) {
  return {
    next_batch: nextBatch,
    rooms: {
      join: {
        [roomId]: {
          timeline: {
            events,
            limited: false,
            ...(prevBatch ? { prev_batch: prevBatch } : {}),
          },
          state: { events: [] },
          ephemeral: { events: [] },
          account_data: { events: [] },
          unread_notifications: {
            notification_count: 0,
            highlight_count: 0,
          },
          summary: {},
        },
      },
      invite: {},
      leave: {},
      knock: {},
    },
    account_data: { events: [] },
  };
}

const firstEvent = matrixEvent("$p025-first", 1);
const secondEvent = matrixEvent("$p025-second", 2);

const defectiveAccumulator = new SyncAccumulator();
defectiveAccumulator.accumulate(
  syncResponse({
    nextBatch: "routec_s2",
    events: [firstEvent],
    prevBatch: null,
  })
);
const defectiveSavedSync = defectiveAccumulator.getJSON(true);
assert.equal(defectiveSavedSync.nextBatch, "routec_s2");
assert.equal(
  defectiveSavedSync.roomsData.join[roomId].timeline.events.length,
  0,
  "the test fixture must reproduce the pre-P025 saved-sync data loss"
);

const repairedAccumulator = new SyncAccumulator();
repairedAccumulator.accumulate(
  syncResponse({
    nextBatch: "routec_s2",
    events: [firstEvent],
    prevBatch: "routec_s1",
  })
);
let repairedSavedSync = repairedAccumulator.getJSON(true);
assert.deepEqual(
  repairedSavedSync.roomsData.join[roomId].timeline.events.map(
    (event) => event.event_id
  ),
  ["$p025-first"]
);
assert.equal(
  repairedSavedSync.roomsData.join[roomId].timeline.prev_batch,
  "routec_s1"
);

const restoredAccumulator = new SyncAccumulator();
restoredAccumulator.accumulate(
  {
    next_batch: repairedSavedSync.nextBatch,
    rooms: repairedSavedSync.roomsData,
    account_data: { events: repairedSavedSync.accountData },
  },
  true
);
assert.deepEqual(
  restoredAccumulator
    .getJSON(true)
    .roomsData.join[roomId].timeline.events.map((event) => event.event_id),
  ["$p025-first"]
);

restoredAccumulator.accumulate(
  syncResponse({
    nextBatch: "routec_s3",
    events: [secondEvent],
    prevBatch: "routec_s2",
  })
);
repairedSavedSync = restoredAccumulator.getJSON(true);
assert.equal(repairedSavedSync.nextBatch, "routec_s3");
assert.deepEqual(
  repairedSavedSync.roomsData.join[roomId].timeline.events.map(
    (event) => event.event_id
  ),
  ["$p025-first", "$p025-second"]
);

const matrixAdapterSource = readFileSync(
  join(root, "host-service/routec-matrix-storage-adapter.mjs"),
  "utf8"
);
assert.match(
  matrixAdapterSource,
  /const prevBatch = clientTimelineEvents\.length > 0[\s\S]{0,180}routeCCheckpointToken\(timeline\.prevBatchSeq\)/
);
assert.match(
  matrixAdapterSource,
  /timeline_persistence_anchor_contract:[\s\S]{0,120}non_empty_timeline_requires_prev_batch_independent_of_limited/
);

const initMatrixSource = readFileSync(
  join(root, "dev/client/web-chat/src/client/initMatrix.ts"),
  "utf8"
);
assert.match(
  initMatrixSource,
  /ROUTEC_INDEXEDDB_CACHE_GENERATION = 'p025-v2'/
);
assert.match(
  initMatrixSource,
  /oysterun-routec-web-sync-store-\$\{ROUTEC_INDEXEDDB_CACHE_GENERATION\}/
);
const initClientBody = initMatrixSource.slice(
  initMatrixSource.indexOf("export const initClient"),
  initMatrixSource.indexOf("export const startClient")
);
assert.doesNotMatch(initClientBody, /localStorage\.clear|deleteDatabase/);

console.log("P025 Route C sync re-entry persistence contracts passed.");
