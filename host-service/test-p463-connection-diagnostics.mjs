// P463 item 3: the Host log tells an App from a browser, which page a connection
// belongs to, and why a connection was kept or rebuilt.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeBrowserTransportDiagnostic } from "./connectivity/webrtc-signaling-service.mjs";
import { sanitizeBrowserTransportDiagnostic } from "../dev/client/connectivity/managed-host-browser.mjs";

const trigger = {
  event_type: "managed_webrtc_restart_trigger",
  reason: "page_focused",
  result: "restart",
  initiator: "browser",
  page_visibility_state: "visible",
  app_state: "active",
  page_section: "sessions",
  health_failed_check: "last_request_failed",
};

test("P463 the restart trigger survives the browser report and the Host normalizer", () => {
  const reported = normalizeBrowserTransportDiagnostic(sanitizeBrowserTransportDiagnostic(trigger));
  for (const [field, value] of Object.entries(trigger)) assert.equal(reported[field], value, field);
});

test("P463 the Host log carries the new fields and the trigger stays out of Cloud", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const logFields = server.slice(server.indexOf("const MANAGED_WEBRTC_LOG_FIELDS"));
  for (const field of ["client_kind", "client_reference_hash", "app_state", "page_section", "health_failed_check", "result"]) {
    assert(logFields.includes(`"${field}"`), field);
  }
  assert(server.includes('"managed_webrtc_restart_trigger"'));
  const service = readFileSync(new URL("./connectivity/webrtc-signaling-service.mjs", import.meta.url), "utf8");
  assert(service.includes("BROWSER_RESTART_TRIGGER_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type)"));
  assert(service.includes('clientKind: clientAuthorityKind === "app_installation" ? "app" : "browser"'));
});
