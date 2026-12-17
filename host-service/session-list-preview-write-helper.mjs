// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import {
  openRouteCMatrixSQLiteStore,
  writeRouteCMatrixSQLiteEvent,
} from "./routec-matrix-sqlite-store.mjs";

const [jsonStoragePath, roomId, sender, rawSeq] = process.argv.slice(2);
const seq = Number(rawSeq);
if (!jsonStoragePath || !roomId || !sender || !Number.isSafeInteger(seq)) {
  throw new Error(
    "usage: session-list-preview-write-helper.mjs <json-path> <room-id> <sender> <seq>",
  );
}

const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
db.exec("BEGIN IMMEDIATE");
writeRouteCMatrixSQLiteEvent(db, {
  event: {
    type: "m.room.message",
    room_id: roomId,
    sender,
    content: {
      msgtype: "m.text",
      body: "Writer committed lifecycle event",
      "org.oysterun.semantic.v1": {
        semantic_type: "session_lifecycle",
        semantic_category: "session_lifecycle",
        body: "Writer committed lifecycle event",
      },
    },
    event_id: `$p032-writer-${seq}`,
    origin_server_ts: Date.now(),
    unsigned: {},
    routec_stream_seq: seq,
  },
  nextStreamSeq: seq + 1,
});
process.stdout.write("LOCKED\n");
setTimeout(() => {
  db.exec("COMMIT");
  db.close();
  process.stdout.write("COMMITTED\n");
}, 200);
