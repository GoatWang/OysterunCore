// P724: an unexpected error inside the Route C Matrix facade (seen on 8802 during media uploads) is answered as the
// facade's own 500 with its request id, and the original error is what the Host records. Before the fix the error
// handler called an undefined getRouteCFacadeRequestId and threw a ReferenceError that hid the original error.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p724-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), JSON.stringify({ port: 39724 }));

const { createRouteCMatrixFacade } = await import("./matrix-facade.mjs");
const { getHostRuntimeDiagnosticsPath } = await import("./host-runtime-diagnostics.mjs");

const facade = createRouteCMatrixFacade({ sessionManager: { getSession: () => null, list: () => [] } });

// A request that fails inside the facade's handler the first time its method is read (as an upload handler that
// throws would), then reads normally for the error report.
function failingRequest(message) {
  let reads = 0;
  return {
    headers: { host: "p724.test" },
    get method() { reads += 1; if (reads === 1) throw new Error(message); return "POST"; },
  };
}

test("an unexpected facade error is answered with the facade's 500 and its request id, not a ReferenceError", async () => {
  const headers = {};
  const res = { headersSent: false, writableEnded: false, setHeader(name, value) { headers[name.toLowerCase()] = value; } };
  let response = null;
  const respond = (_res, status, body) => (response = { status, body });
  const path = "/_matrix/media/v3/upload";
  const original = "p724 simulated media upload failure";
  await facade.handleMatrixRequest({ req: failingRequest(original), res, url: new URL(`http://p724.test${path}`), path, respond,
    readBody: async () => ({}), readRawBody: async () => Buffer.alloc(0) });

  assert.ok(response, "the facade answered");
  assert.equal(response.status, 500);
  assert.equal(response.body.errcode, "M_UNKNOWN");
  assert.equal(response.body.oysterun_diagnostic_code, "routec_matrix_facade_internal_error");
  assert.match(response.body.facade_request_id, /^oysterun-facade-request-/);
  assert.equal(headers["x-oysterun-matrix-facade-internal-error"], "unexpected_exception");
  // The response and the request header carry the same id, so a report can be matched to the Host record.
  assert.ok(Object.values(headers).includes(response.body.facade_request_id));

  const records = readFileSync(getHostRuntimeDiagnosticsPath(), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const record = records.find((r) => r.kind === "routec_matrix_facade_internal_exception");
  assert.ok(record, "the Host recorded the internal exception");
  assert.equal(record.facade_request_id, response.body.facade_request_id);
  assert.equal(record.request_path, path);
  assert.match(JSON.stringify(record.error), new RegExp(original));
  assert.doesNotMatch(JSON.stringify(record.error), /ReferenceError|getRouteCFacadeRequestId/);
});

test("when the response was already sent, the original error is still recorded and nothing more is written", async () => {
  const res = { headersSent: true, writableEnded: true, setHeader() { throw new Error("must not write headers"); } };
  let responded = false;
  const original = "p724 failure after the response started";
  const result = await facade.handleMatrixRequest({ req: failingRequest(original), res: { ...res, setHeader() {} },
    url: new URL("http://p724.test/_matrix/media/v3/upload"), path: "/_matrix/media/v3/upload",
    respond: () => { responded = true; }, readBody: async () => ({}), readRawBody: async () => Buffer.alloc(0) });
  assert.equal(result, null);
  assert.equal(responded, false);
  const records = readFileSync(getHostRuntimeDiagnosticsPath(), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const record = records.findLast((r) => r.kind === "routec_matrix_facade_internal_exception");
  assert.equal(record.response_kind, "diagnostic_only");
  assert.match(JSON.stringify(record.error), new RegExp(original));
});
