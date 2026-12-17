// P467: the transport reports which path carried a request and forwards the
// Session Setup records, on Direct as well as Managed pages.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {
  location: { href: "http://127.0.0.1:9000/app", origin: "http://127.0.0.1:9000" },
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => "dashboard-token" },
});

const { DirectHostBrowserConnection, sanitizeBrowserTransportDiagnostic } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

const record = {
  event_type: "session_setup_provider_check_request",
  stage: "finished",
  load_id: "load-1",
  request_name: "providers",
  started_at: "2026-11-05T01:02:03.004Z",
  finished_at: "2026-11-05T01:02:03.104Z",
  duration_ms: 100,
  selected_path: "direct_host",
  dispatched_paths: "direct_host",
  result: "http_error",
  status_code: 503,
  app_entry: "opened",
  since_app_entry_ms: 40,
  page_visibility_state: "visible",
};

test("the browser report keeps the provider check fields and nothing else", () => {
  assert.deepEqual(
    sanitizeBrowserTransportDiagnostic({ ...record, request_path: "/providers", message: "secret" }),
    record
  );
});

test("Direct pages name their path and post the record to the Host", async () => {
  const calls = [];
  const connection = new DirectHostBrowserConnection({
    origin: "http://127.0.0.1:9000",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    },
  });
  const paths = [];
  await connection.fetch("/providers", {}, { onDispatch: (pathKind) => paths.push(pathKind) });
  assert.deepEqual(paths, ["direct_host"]);
  await connection.fetch("/providers", {});
  assert.equal(calls.length, 2, "no record leaves the page without a report");

  connection.emitDiagnostic(record);
  connection.emitDiagnostic({ event_type: "not_reported" });
  assert.equal(calls.length, 3);
  const report = calls[2];
  assert.equal(report.url, "http://127.0.0.1:9000/connectivity/webrtc/diagnostic");
  assert.equal(report.init.headers.Authorization, "Bearer dashboard-token");
  const body = JSON.parse(report.init.body);
  assert.ok(body.client_instance_id);
  assert.deepEqual(body.event, record);
  connection.close?.();
});
