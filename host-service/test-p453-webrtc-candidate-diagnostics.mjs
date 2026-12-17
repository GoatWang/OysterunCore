// P453: the Host log shows candidate types, stage timings, concurrent requests
// and any Host answer without a relay candidate.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  managedWebRtcHostAnswerDiagnostics,
  normalizeBrowserTransportDiagnostic,
} from "./connectivity/webrtc-signaling-service.mjs";
import { sanitizeBrowserTransportDiagnostic } from "../dev/client/connectivity/managed-host-browser.mjs";

const candidate = (type) => ({ candidate: `candidate:1 1 udp 1 192.0.2.1 9 typ ${type}`, mid: "0" });

const attemptFields = {
  configuration_fetch_ms: 120,
  configuration_validation_ms: 1,
  browser_offer_ms: 4,
  browser_ice_gathering_ms: 410,
  browser_ticket_ms: 300,
  signaling_exchange_ms: 900,
  answer_application_ms: 3,
  datachannel_open_ms: 1200,
  logical_path_promotion_ms: 25,
  candidate_host_count: 2,
  candidate_srflx_count: 1,
  candidate_prflx_count: 0,
  candidate_relay_count: 1,
  concurrent_request_count: 12,
};

test("P453 attempt fields survive the browser report and the Host normalizer", () => {
  for (const event_type of ["managed_webrtc_connected", "managed_webrtc_connect_failed"]) {
    const reported = normalizeBrowserTransportDiagnostic(
      sanitizeBrowserTransportDiagnostic({ event_type, ...attemptFields })
    );
    for (const [field, value] of Object.entries(attemptFields)) {
      assert.equal(reported[field], value, field);
    }
  }
});

test("P453 every field and event reaches the Host log allow lists", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const logFields = server.slice(server.indexOf("const MANAGED_WEBRTC_LOG_FIELDS"));
  for (const field of [
    ...Object.keys(attemptFields),
    "browser_candidate_relay_count",
    "answer_candidate_relay_count",
    "answer_duration_ms",
  ]) {
    assert(logFields.includes(`"${field}"`), field);
  }
  for (const eventType of ["managed_webrtc_host_answer", "managed_webrtc_host_answer_without_relay"]) {
    assert(server.includes(`"${eventType}"`), eventType);
  }
});

test("P453 a Host answer with a relay candidate is one record with both sides' types", () => {
  const events = managedWebRtcHostAnswerDiagnostics({
    connection_id: "c1",
    browserCandidates: [candidate("host"), candidate("relay")],
    answerCandidates: [candidate("host"), candidate("srflx"), candidate("relay")],
    answerDurationMs: 640,
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, "managed_webrtc_host_answer");
  assert.equal(events[0].connection_id, "c1");
  assert.equal(events[0].browser_candidate_host_count, 1);
  assert.equal(events[0].browser_candidate_relay_count, 1);
  assert.equal(events[0].answer_candidate_srflx_count, 1);
  assert.equal(events[0].answer_candidate_relay_count, 1);
  assert.equal(events[0].answer_duration_ms, 640);
});

test("P453 a Host answer without a relay candidate also gets its own record", () => {
  for (const answerCandidates of [[candidate("host"), candidate("srflx")], []]) {
    const events = managedWebRtcHostAnswerDiagnostics({
      browserCandidates: [candidate("relay")],
      answerCandidates,
      answerDurationMs: 20,
    });
    assert.deepEqual(
      events.map((event) => event.event_type),
      ["managed_webrtc_host_answer", "managed_webrtc_host_answer_without_relay"]
    );
    assert.equal(events[1].answer_candidate_relay_count, 0);
  }
});
