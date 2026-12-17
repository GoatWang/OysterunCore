import assert from "node:assert/strict";
import { createSessionDataController } from "./session-data-controller.mjs";

const waits = [];
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
};
const row = {
  kind: "running",
  session_id: "a",
  agent_id: "agent-a",
  session_name: "A",
  agent_folder: "/fixture/a",
  runtime: "codex",
  model: "fixture",
  started_at: null,
  last_active_at: null,
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
};
const metadata = {
  status: "session_list_metadata",
  session_switcher_metadata_contract: "routec.p236_live_session_metadata.v1",
  session_rows: [row],
  session_count: 1,
};
const decoration = {
  status: "session_list_previews",
  session_rows: [{ ...row, matrix_room_id: "!a" }],
  session_count: 1,
  previews: [{
    session_id: "a",
    status: "ready",
    last_message_preview: "fixture",
    latest_committed_seq: 1,
    completed_unread_status: "ready",
    latest_completed_event_id: null,
    latest_completed_stream_seq: 0,
    read_through_stream_seq: 0,
    has_unread_completed_message: false,
    cache_status: "miss",
    error_code: null,
  }],
  unread_session_count: 0,
  session_switcher_projection_contract:
    "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  unread_scope: "live",
  unread_projection_contract:
    "routec.p236_live_completed_session_unread_projection.v1",
};

const controller = createSessionDataController({
  scope: "chat:fixture",
  readMetadata: () => metadata,
  readDecoration: () => {
    const wait = deferred();
    waits.push(wait);
    return wait.promise;
  },
});
await controller.refreshMetadata();
const first = controller.refreshDecoration();
await Promise.resolve();
const startedAt = Date.now();
for (let index = 0; index < 100; index += 1) {
  controller.refreshDecoration({ changed: true }).catch(() => undefined);
  if (index < 99) await new Promise((resolve) => setTimeout(resolve, 100));
}
const elapsedMs = Date.now() - startedAt;
assert.equal(waits.length, 1);
waits[0].resolve(decoration);
await first;
await Promise.resolve();
assert.equal(waits.length, 2);
waits[1].resolve(decoration);
await waits[1].promise;
await Promise.resolve();
assert.equal(waits.length, 2);
assert.equal(controller.diagnostics().decoration_dirty, false);
assert(elapsedMs >= 9_800 && elapsedMs < 12_000);
console.log(JSON.stringify({
  status: "PASS",
  triggers: 100,
  elapsed_ms: elapsedMs,
  requests: waits.length,
  pending_followups: 0,
}));
