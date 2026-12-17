import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const phase = process.argv[2];
if (!phase) {
  const config = process.env.OYSTERUN_CONFIG_DIR;
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.json"), JSON.stringify({ port: 19708, default_browse_path: process.env.HOME }));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(import.meta.url), ...args,
  ], { encoding: "utf8" }).trim().split("\n").at(-1));
  const first = run("write");
  const reopened = run("read", JSON.stringify(first.ids));
  assert.notEqual(first.pid, reopened.pid);
  assert.deepEqual(first.ids, reopened.ids);
  console.log(JSON.stringify({ first, reopened }));
} else {
  const { createRouteCMatrixRoomBinding } = await import("./matrix-room-binding.mjs");
  const { ensureRouteCMatrixRoomStorage, handleRouteCMatrixStorageRequest, saveRouteCIntakeReceipt,
    readRouteCIntakeReceipts } = await import("./routec-matrix-storage-adapter.mjs");
  const { registerRouteCOutboxCorrelation, recordRouteCSendResponse, buildRouteCHost2IntakeProof,
    getRouteCHost2IntakeProof } = await import("./matrix-event-correlator.mjs");
  const binding = createRouteCMatrixRoomBinding({
    session: { id: "p708", sessionName: "P708 receipt", provider: "debug-fixture" }, agentId: "p708",
  });
  const { host_session_id: session, matrix_room_id: room, matrix_user_id: user } = binding;
  const request = async (method, suffix, body) => {
    const url = new URL(`http://fixture.invalid/_matrix/client/v3/rooms/${encodeURIComponent(room)}${suffix}`);
    const response = await handleRouteCMatrixStorageRequest({ req: { method }, url, path: url.pathname, body, binding });
    assert.equal(response.status, 200);
    return response.body;
  };
  let ids = [];
  if (phase === "write") {
    ensureRouteCMatrixRoomStorage({ binding });
    for (const [i, msgtype] of ["m.text", "m.file", "m.image", "org.oysterun.multi_media", "m.text"].entries()) {
      const txnId = `txn-${i}`;
      const content = { msgtype, body: `fixture-${i}` };
      const { event_id: id } = await request("PUT", `/send/m.room.message/${txnId}`, content);
      ids.push(id);
      if (i === 4) break; // This control stops at Matrix commit.
      registerRouteCOutboxCorrelation({ hostSessionId: session, matrixUserId: user, matrixRoomId: room,
        txnId, eventType: "m.room.message", clientContent: content });
      const proof = buildRouteCHost2IntakeProof(recordRouteCSendResponse({
        matrixRoomId: room, txnId, responseBody: { event_id: id }, forwardedContent: content,
      }));
      assert.equal(saveRouteCIntakeReceipt(binding, { ...proof, host2_receipt_target_event_id: "$other" }), false);
      assert.equal(saveRouteCIntakeReceipt(binding, { ...proof, host2_receipt_user_id: "@other" }), false);
      assert.equal(saveRouteCIntakeReceipt(binding, proof), true);
      assert.equal(saveRouteCIntakeReceipt(binding, proof), false, "retry does not rewrite the receipt");
    }
  } else {
    ids = JSON.parse(process.argv[3]);
    assert.equal(getRouteCHost2IntakeProof({ hostSessionId: session, matrixRoomId: room, serverEventId: ids[0] }), null);
  }
  const expected = ids.slice(0, -1);
  assert.deepEqual(new Set(readRouteCIntakeReceipts(binding, [...ids, ids[0]])), new Set(expected));
  for (const wrong of [{ host_session_id: "other" }, { matrix_room_id: "!other" }, { matrix_user_id: "@other" }]) {
    assert.deepEqual(readRouteCIntakeReceipts({ ...binding, ...wrong }, ids), []);
  }
  assert.throws(() => readRouteCIntakeReceipts(binding, Array(81).fill(ids[0])), RangeError);
  const { chunk } = await request("GET", "/messages?dir=b&limit=20");
  for (const id of ids) {
    const event = chunk.find(item => item.event_id === id);
    assert.equal(event.unsigned.oysterun_received_event_id, expected.includes(id) ? id : undefined);
  }
  console.log(JSON.stringify({ pid: process.pid, ids, exactReceipts: expected, matrixOnly: ids.at(-1) }));
}
