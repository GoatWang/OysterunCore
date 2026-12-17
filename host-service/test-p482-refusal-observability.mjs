import assert from "node:assert/strict";
import test from "node:test";

import {
  authorizeBrowserDiagnostic,
  buildRefusedRequestRecord,
  createGlobalWindowBudget,
  createRateLimitedRuntimeDiagnostic,
  createRefusalRecorder,
  refusedRequestRateLimitKey,
} from "./refusal-observability.mjs";
import {
  bufferBrowserDiagnostic,
  sanitizeBrowserTransportDiagnostic,
  sendBrowserDiagnostic,
} from "../dev/client/connectivity/managed-host-browser.mjs";
import { boundedDiagnosticErrorMessage } from "../dev/client/connectivity/diagnostic-error-message.mjs";

test("P482 refused-request record exposes presence only and identifies transport", () => {
  const record = buildRefusedRequestRecord(
    {
      method: "POST",
      url: "/routec/matrix/host-scoped-cinny-session-bootstrap?token=secret",
      headers: {
        authorization: "Bearer never-log-this",
        cookie: "oysterun_dashboard=never-log-this",
        "x-oysterun-logical-transport": "webrtc",
      },
    },
    403,
    { refusal_code: "session_forbidden" }
  );
  assert.deepEqual(record, {
    request_method: "POST",
    request_path: "/routec/matrix/host-scoped-cinny-session-bootstrap",
    status_code: 403,
    transport: "managed_data_channel",
    bearer_present: true,
    cookie_present: true,
    refusal_code: "session_forbidden",
  });
  assert.equal(JSON.stringify(record).includes("never-log-this"), false);
});

test("P482 runtime diagnostic limiter bounds duplicate records", () => {
  let current = 1_000;
  const appended = [];
  const record = createRateLimitedRuntimeDiagnostic({
    now: () => current,
    intervalMs: 100,
    append: (payload) => appended.push(payload),
  });
  assert.equal(record("same", { kind: "refused" }).rate_limited, undefined);
  assert.equal(record("same", { kind: "refused" }).rate_limited, true);
  current += 101;
  record("same", { kind: "refused" });
  assert.equal(appended.length, 2);
  assert.equal(appended[1].suppressed_since_previous, 1);
});

test("P482 unauthenticated diagnostics reject non-P482 events and authenticated events remain allowed", () => {
  const consume = createGlobalWindowBudget();
  assert.deepEqual(
    authorizeBrowserDiagnostic({
      dashboardToken: "",
      eventType: "managed_webrtc_connected",
      consumeUnauthenticatedBudget: consume,
    }),
    {
      allowed: false,
      status_code: 401,
      code: "managed_webrtc_owner_auth_required",
    }
  );
  assert.deepEqual(
    authorizeBrowserDiagnostic({
      dashboardToken: "authenticated",
      eventType: "managed_webrtc_connected",
      consumeUnauthenticatedBudget: consume,
    }),
    { allowed: true, authenticated: true }
  );
});

test("P482 rotating unauthenticated client ids cannot bypass the global budget", () => {
  let current = 1_000;
  const consume = createGlobalWindowBudget({ now: () => current, limit: 3 });
  for (let index = 0; index < 3; index += 1) {
    const result = authorizeBrowserDiagnostic({
      dashboardToken: "",
      eventType: "session_switch_failed",
      consumeUnauthenticatedBudget: consume,
      clientInstanceId: `rotated-${index}`,
    });
    assert.equal(result.allowed, true);
  }
  const refused = authorizeBrowserDiagnostic({
    dashboardToken: "",
    eventType: "session_switch_failed",
    consumeUnauthenticatedBudget: consume,
    clientInstanceId: "rotated-again",
  });
  assert.equal(refused.allowed, false);
  assert.equal(refused.status_code, 429);
  current += 60_000;
  assert.equal(
    authorizeBrowserDiagnostic({
      dashboardToken: "",
      eventType: "session_switch_failed",
      consumeUnauthenticatedBudget: consume,
    }).allowed,
    true
  );
});

test("P482 daily diagnostic cap writes one exhaustion record and stays bounded", () => {
  let current = Date.parse("2026-11-09T00:00:00Z");
  const appended = [];
  const record = createRateLimitedRuntimeDiagnostic({
    now: () => current,
    intervalMs: 1,
    dailyRecordLimit: 2,
    append: (payload) => {
      appended.push(payload);
      return { written: true };
    },
  });
  record("one", { kind: "one" });
  record("two", { kind: "two" });
  record("three", { kind: "three" });
  record("four", { kind: "four" });
  assert.equal(appended.length, 3);
  assert.equal(appended[2].kind, "p482_daily_diagnostic_budget_exhausted");
  assert.equal(appended[2].context.daily_record_limit, 2);
  assert.equal(appended[2].context.suppressed_count, 1);
  current += 86_400_000;
  record("next-day", { kind: "next-day" });
  assert.equal(appended.length, 4);
});

test("P482 browser records allow bounded failure, resend, lifecycle and switch fields", () => {
  const switchFailure = sanitizeBrowserTransportDiagnostic({
    event_type: "session_switch_failed",
    error_name: "RouteCSessionTokenRejectedError",
    switch_source: "message_search",
    selected_path: "datachannel",
    token_state: "absent",
  });
  assert.deepEqual(switchFailure, {
    event_type: "session_switch_failed",
    selected_path: "datachannel",
    error_name: "RouteCSessionTokenRejectedError",
    switch_source: "message_search",
    token_state: "absent",
  });
  assert.deepEqual(
    sanitizeBrowserTransportDiagnostic({
      event_type: "browser_diagnostic_send_failed",
      failure_kind: "http",
      status_code: 503,
      token_state: "present",
    }),
    {
      event_type: "browser_diagnostic_send_failed",
      failure_kind: "http",
      token_state: "present",
      status_code: 503,
    }
  );
  // Correction 2: the message is kept for the monitoring, with secrets scrubbed.
  assert.equal(
    sanitizeBrowserTransportDiagnostic({
      event_type: "session_switch_failed",
      error_message: "Bearer secret",
    }).error_message,
    "Bearer [redacted]"
  );
});

test("P482 a failed tokenless diagnostic is buffered and resent after success", async () => {
  const values = new Map();
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  try {
    const report = sanitizeBrowserTransportDiagnostic({
      event_type: "session_switch_failed",
      error_name: "ForbiddenError",
      token_state: "absent",
    });
    await sendBrowserDiagnostic({
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
      origin: "https://host.invalid",
      clientInstanceId: "11111111-1111-4111-8111-111111111111",
      report,
    });
    const buffered = JSON.parse(values.values().next().value);
    assert.equal(buffered.length, 2);
    assert.equal(buffered[1].failure_kind, "network");
    assert.equal(buffered[1].token_state, "absent");

    const sent = [];
    await sendBrowserDiagnostic({
      fetchImpl: async (_url, init) => {
        sent.push(JSON.parse(init.body).event);
        return new Response(null, { status: 202 });
      },
      origin: "https://host.invalid",
      clientInstanceId: "11111111-1111-4111-8111-111111111111",
      report: sanitizeBrowserTransportDiagnostic({
        event_type: "browser_visible_heartbeat",
        token_state: "absent",
      }),
    });
    assert.deepEqual(
      sent.map((event) => event.event_type),
      [
        "browser_visible_heartbeat",
        "session_switch_failed",
        "browser_diagnostic_send_failed",
        "browser_diagnostic_failures_resent",
      ]
    );
    assert.deepEqual(JSON.parse(values.values().next().value), []);
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
  }
});

// Correction 2 (Verifier 2 FAIL items b, d, and the buffer notes).

test("P482 anonymous refusals cannot use up the signed-in records of the day", () => {
  const appended = [];
  const append = (payload) => appended.push(payload);
  const refusals = createRateLimitedRuntimeDiagnostic({ budget: "refusals", dailyRecordLimit: 3, append });
  const authenticated = createRateLimitedRuntimeDiagnostic({ budget: "authenticated", dailyRecordLimit: 3, append });
  for (let index = 0; index < 50; index += 1) refusals(`anonymous-${index}`, { kind: "dashboard_auth_refused" });
  const exhausted = appended.filter((item) => item.kind === "p482_daily_diagnostic_budget_exhausted");
  assert.equal(exhausted.length, 1);
  assert.equal(exhausted[0].context.budget, "refusals");
  const before = appended.length;
  authenticated("page-event", { kind: "managed_webrtc_observation" });
  assert.equal(appended.length, before + 1, "a genuine signed-in record is still written");
  assert.equal(appended.at(-1).kind, "managed_webrtc_observation");
});

test("P482 a bogus-token refusal is not hidden by a no-credential refusal on the same path", () => {
  const base = { request_method: "GET", request_path: "/sessions", status_code: 401, transport: "tunnel" };
  const keys = new Set([
    refusedRequestRateLimitKey("dashboard_auth_refused", { ...base, bearer_present: false, cookie_present: false, refusal_code: "authentication_required" }),
    refusedRequestRateLimitKey("dashboard_auth_refused", { ...base, bearer_present: true, cookie_present: false, refusal_code: "jwt_rejected" }),
    refusedRequestRateLimitKey("dashboard_auth_refused", { ...base, bearer_present: false, cookie_present: true, refusal_code: "authentication_required" }),
  ]);
  assert.equal(keys.size, 3);
});

test("P482 the switch error message is kept, bounded and scrubbed of secrets", () => {
  assert.equal(boundedDiagnosticErrorMessage("Failed to fetch"), "Failed to fetch");
  assert.equal(boundedDiagnosticErrorMessage("Authentication required"), "Authentication required");
  const jwt = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.c2lnbmF0dXJlc2lnbmF0dXJl";
  const scrubbed = boundedDiagnosticErrorMessage(
    `Bearer abc.def.ghi rejected ${jwt} oysterun_facade_0123456789abcdef https://u:p@host.invalid/a?token=s3cret ` +
      "x".repeat(300)
  );
  for (const secret of ["abc.def.ghi", jwt, "oysterun_facade_0123456789abcdef", "u:p@", "s3cret"]) {
    assert.equal(scrubbed.includes(secret), false, secret);
  }
  assert.ok(scrubbed.length <= 160);
  assert.equal(boundedDiagnosticErrorMessage(42), undefined);
  const sanitized = sanitizeBrowserTransportDiagnostic({
    event_type: "session_switch_failed",
    error_name: "Error",
    error_message: `Session open was not permitted ${jwt}`,
    status_code: 403,
    switch_source: "switcher",
  });
  assert.equal(sanitized.status_code, 403);
  assert.equal(sanitized.error_message, "Session open was not permitted [redacted]");
});

test("P482 while the route is unavailable records wait in the buffer; overlapping sends lose nothing", async () => {
  const values = new Map();
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  try {
    const sent = [];
    const fetchImpl = async (_url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      sent.push(JSON.parse(init.body).event.event_type);
      return new Response(null, { status: 202 });
    };
    const options = { fetchImpl, origin: "https://host.invalid", clientInstanceId: "11111111-1111-4111-8111-111111111111" };
    let requests = 0;
    await bufferBrowserDiagnostic(sanitizeBrowserTransportDiagnostic({ event_type: "browser_visible_heartbeat", token_state: "present" }));
    assert.equal(requests, 0, "no request while the Host is unavailable");
    const buffered = JSON.parse(values.values().next().value);
    assert.deepEqual(buffered.map((item) => item.failure_kind ?? item.event_type), ["browser_visible_heartbeat", "host_unavailable"]);
    await Promise.all([
      sendBrowserDiagnostic({ ...options, report: sanitizeBrowserTransportDiagnostic({ event_type: "browser_page_resumed", token_state: "present" }) }),
      sendBrowserDiagnostic({ ...options, report: sanitizeBrowserTransportDiagnostic({ event_type: "browser_page_frozen", token_state: "present" }) }),
    ]);
    assert.deepEqual(sent, [
      "browser_page_resumed",
      "browser_visible_heartbeat",
      "browser_diagnostic_send_failed",
      "browser_diagnostic_failures_resent",
      "browser_page_frozen",
    ]);
    assert.deepEqual(JSON.parse(values.values().next().value), []);
    requests = sent.length;
    assert.equal(requests, 5);
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test("P482 a resend that fails partway keeps only the records not yet sent", async () => {
  const values = new Map();
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  try {
    for (const event_type of ["browser_visible_heartbeat", "browser_page_frozen", "browser_page_resumed"]) {
      await bufferBrowserDiagnostic(sanitizeBrowserTransportDiagnostic({ event_type, token_state: "present" }));
    }
    let calls = 0;
    await sendBrowserDiagnostic({
      origin: "https://host.invalid",
      clientInstanceId: "11111111-1111-4111-8111-111111111111",
      report: sanitizeBrowserTransportDiagnostic({ event_type: "browser_visible_heartbeat", token_state: "present" }),
      fetchImpl: async () => {
        calls += 1;
        if (calls === 4) throw new TypeError("offline");
        return new Response(null, { status: 202 });
      },
    });
    const left = JSON.parse(values.values().next().value).map((item) => item.failure_kind ?? item.event_type);
    assert.deepEqual(
      left,
      ["browser_page_frozen", "host_unavailable", "browser_page_resumed", "host_unavailable"],
      "the two records already resent are not buffered again"
    );
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
  }
});

// Correction 3 (Verifier 2 re-check, point d and the stuck buffer).

test("P482 an anonymous refusal flood cannot hide a signed-in 403 or bootstrap 404", () => {
  const appended = [];
  const record = createRefusalRecorder({
    isSignedIn: (req) => req.headers.authorization === "Bearer valid-session",
    append: (payload) => appended.push(payload),
    dailyRecordLimit: 1_500,
  });
  for (let index = 0; index < 1_600; index += 1) {
    record({ method: "GET", url: `/session/snapshot-${index}`, headers: {} }, 401, "request_refused", {
      refusal_code: "http_401",
    });
  }
  const anonymous = appended.filter((item) => item.kind === "request_refused");
  assert.equal(anonymous.length, 1_500);
  assert.equal(
    appended.find((item) => item.kind === "p482_daily_diagnostic_budget_exhausted").context.budget,
    "refusals"
  );
  const signedIn = { authorization: "Bearer valid-session" };
  record({ method: "POST", url: "/session/routec-viewport-geometry-diagnostic", headers: signedIn }, 403, "request_refused", {
    refusal_code: "http_403",
  });
  record({ method: "POST", url: "/routec/matrix/host-scoped-cinny-session-bootstrap", headers: signedIn }, 404, "session_bootstrap_refused", {
    refusal_code: "session_not_found",
  });
  const after = appended.slice(-2).map((item) => [item.kind, item.context.status_code, item.context.dashboard_session_valid]);
  assert.deepEqual(after, [
    ["request_refused", 403, true],
    ["session_bootstrap_refused", 404, true],
  ]);
  assert.equal(JSON.stringify(appended.slice(-2)).includes("valid-session"), false, "no token content");
});

test("P482 a record the Host refuses for good is dropped, noted once, and later records still go out", async () => {
  const values = new Map();
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  try {
    for (const event_type of ["browser_page_frozen", "browser_page_resumed"]) {
      await bufferBrowserDiagnostic(sanitizeBrowserTransportDiagnostic({ event_type, token_state: "present" }));
    }
    const sent = [];
    await sendBrowserDiagnostic({
      origin: "https://host.invalid",
      clientInstanceId: "11111111-1111-4111-8111-111111111111",
      report: sanitizeBrowserTransportDiagnostic({ event_type: "browser_visible_heartbeat", token_state: "present" }),
      fetchImpl: async (_url, init) => {
        const event = JSON.parse(init.body).event;
        // The Host refuses the frozen record for good (400), and also a drop note once.
        if (event.event_type === "browser_page_frozen") return new Response(null, { status: 400 });
        sent.push(event.failure_kind ?? event.event_type);
        return new Response(null, { status: 202 });
      },
    });
    assert.deepEqual(sent, [
      "browser_visible_heartbeat",
      "host_unavailable",
      "browser_page_resumed",
      "host_unavailable",
      "dropped_refused",
      "browser_diagnostic_failures_resent",
    ]);
    assert.deepEqual(JSON.parse(values.values().next().value), [], "nothing stays stuck at the head");
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
  }
});
