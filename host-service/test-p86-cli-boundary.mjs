// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRODUCT_CLI_MODULES,
  P86_CLI_CONTRACT,
  dispatchProductCommand,
  parseCliArgv,
  redact,
  requireConfirm,
  runProductCli,
} from "./cli/product-cli.mjs";
import {
  npmDocsToInclude,
  npmRequiredToolScripts,
} from "../tool_scripts/oysterun_npm_package_manifest.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

function source(path) {
  return readFileSync(join(repoRoot, path), "utf-8");
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function assertIncludesAll(value, snippets, message) {
  for (const snippet of snippets) {
    assert.ok(value.includes(snippet), `${message}: missing ${snippet}`);
  }
}

function functionBody(sourceText, functionName) {
  const marker = `function ${functionName}`;
  const start = sourceText.indexOf(marker);
  assert.ok(start >= 0, `missing function ${functionName}`);
  const open = sourceText.indexOf("{", start);
  assert.ok(open >= 0, `missing body for ${functionName}`);
  let depth = 0;
  for (let index = open; index < sourceText.length; index += 1) {
    const char = sourceText[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return sourceText.slice(open + 1, index);
    }
  }
  throw new Error(`unterminated function ${functionName}`);
}

function routeBlock(sourceText, routeSnippet) {
  const start = sourceText.indexOf(routeSnippet);
  assert.ok(start >= 0, `missing route ${routeSnippet}`);
  const nextRoute = sourceText.indexOf("\n    if (req.method", start + routeSnippet.length);
  return sourceText.slice(start, nextRoute >= 0 ? nextRoute : sourceText.length);
}

async function testParserAndApiDispatch() {
  const parsed = parseCliArgv([
    "chat",
    "loop",
    "delete",
    "--session-id",
    "s1",
    "--loop-id=l1",
    "--dry-run",
    "--json",
  ]);
  assert.deepEqual(parsed.positionals, ["chat", "loop", "delete"]);
  assert.equal(parsed.options.sessionId, "s1");
  assert.equal(parsed.options.loopId, "l1");
  assert.equal(parsed.options.dryRun, true);
  assert.equal(parsed.options.json, true);

  const parsedSessionRef = parseCliArgv([
    "sessions",
    "status",
    "--session-ref",
    "p304-alpha",
    "--session",
    "p304-beta",
  ]);
  assert.equal(parsedSessionRef.options.sessionRef, "p304-alpha");
  assert.equal(parsedSessionRef.options.session, "p304-beta");

  const calls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    calls.push({ url, init });
    return response(200, { status: "sessions_listed", sessions: [] });
  };
  const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "list",
    rest: [],
    options: { host: "http://127.0.0.1:2322", token: "dashboard-token" },
    env: {},
    fetchFn,
  });
  assert.equal(result.status, "sessions_listed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:2322/sessions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer dashboard-token");

  const start = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "start",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      agentId: "cli-agent",
      provider: "codex",
      approvalPolicy: "on-request",
      // P300: an old caller may still pass the retired confirmation flag; the
      // CLI no longer forwards it (the Debug switch alone enables the value).
      confirmBetaProviderPermissionMode: true,
    },
    env: {},
    fetchFn,
  });
  assert.equal(start.status, "sessions_listed");
  const startCall = calls[1];
  const startBody = JSON.parse(startCall.init.body);
  assert.equal(startCall.url, "http://127.0.0.1:2322/session/start");
  assert.equal(startBody.approval_policy, "on-request");
  assert.equal(
    Object.prototype.hasOwnProperty.call(startBody, "confirm_beta_provider_permission_mode"),
    false
  );

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "status",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionRef: "p304-alpha",
    },
    env: {},
    fetchFn,
  });
  assert.equal(
    calls[2].url,
    "http://127.0.0.1:2322/session/status?session_ref=p304-alpha"
  );

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "send",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      session: "p304-alpha",
      text: "hello by display name",
    },
    env: {},
    fetchFn,
  });
  assert.equal(calls[3].url, "http://127.0.0.1:2322/session/send");
  const { client_message_id, ...sendBody } = JSON.parse(calls[3].init.body);
  assert.match(client_message_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(sendBody, {
    session_ref: "p304-alpha",
    text: "hello by display name",
    nickname: "Owner",
  });
}

async function testConfirmDryRunAndRedaction() {
  assert.throws(
    () => requireConfirm("scheduler delete", {}),
    /requires --confirm/
  );
  requireConfirm("scheduler delete", { confirm: true });
  requireConfirm("scheduler delete", { dryRun: true });

  const dryRun = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler",
    action: "delete",
    rest: [],
    options: { scheduleId: "s1", dryRun: true },
    env: {},
    fetchFn: async () => {
      throw new Error("dry-run must not call fetch");
    },
  });
  assert.equal(dryRun.dry_run, true);
  assert.equal(dryRun.command, "scheduler delete");
  assert.equal(dryRun.request.path, "/scheduler/schedules/s1");

  const schedulerCalls = [];
  const schedulerUpdate = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler",
    action: "update",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      scheduleId: "s1",
      text: "scheduler text-only update",
    },
    env: {},
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      schedulerCalls.push({
        url,
        init,
        body: init.body ? JSON.parse(init.body) : null,
      });
      return response(200, { status: "updated" });
    },
  });
  assert.equal(schedulerUpdate.status, "updated");
  assert.equal(
    schedulerCalls[0].url,
    "http://127.0.0.1:2322/scheduler/schedules/s1"
  );
  assert.equal(schedulerCalls[0].init.method, "PATCH");
  assert.deepEqual(schedulerCalls[0].body, {
    prompt: "scheduler text-only update",
  });

  const redacted = redact({
    token: "abc",
    nested: { password: "secret", header: "Bearer abc.def" },
    visible: "ok",
  });
  assert.equal(redacted.token, "[REDACTED]");
  assert.equal(redacted.nested.password, "[REDACTED]");
  assert.equal(redacted.nested.header, "Bearer [REDACTED]");
  assert.equal(redacted.visible, "ok");
}

async function testP107CurrentStatusAndRecentTailCliContract() {
  const statusCalls = [];
  const statusResult = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "status",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionRef: "P107 target",
    },
    env: {},
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      statusCalls.push({ url, init });
      return response(200, {
        session_id: "p107-session",
        active: true,
        alive: true,
        ready: true,
        provider_lifecycle: {
          schema_version: "routec.provider_lifecycle.v1",
          state: "idle",
          active: false,
          raw_payload_exposed: false,
        },
        status_observed_at: "2026-08-12T00:00:00.000Z",
      });
    },
  });
  assert.equal(statusCalls.length, 1);
  assert.equal(
    statusCalls[0].url,
    "http://127.0.0.1:2322/session/status?session_ref=P107+target"
  );
  assert.equal(
    statusResult.provider_lifecycle.schema_version,
    "routec.provider_lifecycle.v1"
  );
  assert.equal(statusResult.provider_lifecycle.active, false);
  assert.equal(statusResult.status_observed_at, "2026-08-12T00:00:00.000Z");

  const recentCalls = [];
  const recentResult = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "recent",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionRef: "P107 target",
      limit: "3",
    },
    env: {},
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      recentCalls.push({ url, init });
      return response(200, {
        session_id: "p107-session",
        messages: [
          { seq: 8, content: "eight" },
          { seq: 9, content: "nine" },
          { seq: 10, content: "ten" },
        ],
        committed_transcript_truth: "matrix_room_timeline",
        oldest_returned_seq: 8,
        newest_returned_seq: 10,
        latest_committed_seq: 10,
        older_rows_exist: true,
        bounded_committed_tail: true,
        one_bounded_matrix_tail_read: true,
        legacy_session_history_used: false,
      });
    },
  });
  assert.equal(recentCalls.length, 1, "recent must make one Host request");
  assert.equal(
    recentCalls[0].url,
    "http://127.0.0.1:2322/session/messages?session_ref=P107+target&limit=3&recent_tail=true"
  );
  assert.deepEqual(
    recentResult.messages.map((message) => message.seq),
    [8, 9, 10]
  );
  assert.equal(recentResult.committed_transcript_truth, "matrix_room_timeline");
  assert.equal(recentResult.legacy_session_history_used, false);

  const runtimeCalls = [];
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "recent",
    rest: [],
    options: {},
    env: {
      OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
      OYSTERUN_CAPABILITY_TOKEN: "runtime-token",
      OYSTERUN_SESSION_ID: "runtime-session",
      OYSTERUN_AGENT_ID: "runtime-agent",
    },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      runtimeCalls.push({ url, init });
      return response(200, { messages: [] });
    },
  });
  assert.equal(runtimeCalls.length, 1);
  assert.equal(
    runtimeCalls[0].url,
    "http://127.0.0.1:2322/session/messages?session_id=runtime-session&agent_id=runtime-agent&limit=10&recent_tail=true"
  );
  assert.equal(
    runtimeCalls[0].init.headers["X-Oysterun-Capability-Auth"],
    "runtime"
  );

  for (const invalidLimit of ["0", "-1", "101", "1.5", "all"]) {
    let called = false;
    await assert.rejects(
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "chat",
        action: "recent",
        rest: [],
        options: {
          host: "http://127.0.0.1:2322",
          token: "dashboard-token",
          sessionRef: "P107 target",
          limit: invalidLimit,
        },
        env: {},
        fetchFn: async () => {
          called = true;
          return response(200, {});
        },
      }),
      /chat recent --limit/
    );
    assert.equal(called, false, `invalid limit ${invalidLimit} must not fetch`);
  }

  const cliCalls = [];
  let stdout = "";
  const exitCode = await runProductCli({ transport: FETCH_ROUTE,
    argv: [
      "sessions",
      "status",
      "--host",
      "http://127.0.0.1:2322",
      "--token",
      "dashboard-token",
      "--session-id",
      "p107-session",
      "--json",
    ],
    env: {},
    stdout: { write: (value) => { stdout += value; } },
    stderr: { write: () => {} },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      cliCalls.push({ url, init });
      return response(200, {
        provider_lifecycle: {
          schema_version: "routec.provider_lifecycle.v1",
          active: false,
          state: "idle",
        },
        status_observed_at: "2026-08-12T00:00:00.000Z",
      });
    },
  });
  assert.equal(exitCode, 0);
  const envelope = JSON.parse(stdout);
  assert.equal(envelope.contract, P86_CLI_CONTRACT);
  assert.equal(
    envelope.result.provider_lifecycle.schema_version,
    "routec.provider_lifecycle.v1"
  );
  assert.equal(envelope.result.status_observed_at, "2026-08-12T00:00:00.000Z");
  assert.equal(cliCalls.length, 1);
}

async function testRunProductCliStatusBackedUrlSmoke() {
  let stdout = "";
  let stderr = "";
  const calls = [];
  const exitCode = await runProductCli({ transport: FETCH_ROUTE,
    argv: [
      "sessions",
      "url",
      "--session-id",
      "smoke-session",
      "--host",
      "http://localhost:2322",
      "--token",
      "dashboard-token",
      "--json",
    ],
    env: {},
    stdout: { write: (value) => (stdout += value) },
    stderr: { write: (value) => (stderr += value) },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      calls.push({ url, init });
      assert.equal(
        url,
        "http://localhost:2322/session/status?session_id=smoke-session"
      );
      assert.equal(init.headers.Authorization, "Bearer dashboard-token");
      return response(200, {
        session_id: "smoke-session",
        agent_id: "smoke-agent",
        status_observed_at: "2026-08-22T00:00:00.000Z",
      });
    },
  });
  assert.equal(exitCode, 0, stderr);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.contract, P86_CLI_CONTRACT);
  assert.equal(parsed.result.product_path, "/session/status");
  // P702: a route-less Host has no shareable address; the CLI connection
  // address is never offered as a user link.
  assert.equal(parsed.result.target_url, null);
  assert.equal(parsed.result.message, "This Host has no shareable address.");
  assert.equal(calls.length, 1);
}

async function testChatSearchUsesMatrixBackedCurrentSessionMessages() {
  const calls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    calls.push({ url, init });
    assert.ok(
      url.startsWith("http://127.0.0.1:2322/session/messages/search?"),
      `chat search must use Host-owned Matrix search, got ${url}`
    );
    assert.ok(
      !url.includes("/session/transcript/search") &&
        !url.includes("/sessions/search"),
      `chat search must not call a removed legacy search route: ${url}`
    );
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("session_id"), "search-session");
    assert.equal(parsed.searchParams.get("agent_id"), "search-agent");
    assert.equal(parsed.searchParams.get("q"), "green paper notebook");
    assert.equal(parsed.searchParams.get("limit"), "2");
    assert.equal(
      parsed.searchParams.get("sender"),
      "@search-agent:oysterun.local"
    );
    assert.equal(parsed.searchParams.get("next_batch"), "routec_s43");
    return response(200, {
      status: "chat_search_results",
      contract: "p133_matrix_search_parity_v1",
      session_id: "search-session",
      agent_id: "search-agent",
      results: [
        {
          event_id: "$route-assistant-target-2",
          room_id: "!search-room:oysterun.local",
          sender: "@search-agent:oysterun.local",
          origin_server_ts: 1788110776679,
          category: "message.assistant",
          preview: "second green paper notebook match",
          open_path:
            "/app/sessions/search-session/chat?focus_event_id=%24route-assistant-target-2",
        },
        {
          event_id: "$route-user-target-1",
          room_id: "!search-room:oysterun.local",
          sender: "@search-user:oysterun.local",
          origin_server_ts: 1788110776000,
          category: "message.user",
          preview: "green paper notebook first match",
          open_path:
            "/app/sessions/search-session/chat?focus_event_id=%24route-user-target-1",
        },
      ],
      next_batch: "routec_s31",
      page: {
        limit: 2,
        returned: 2,
        next_batch: "routec_s31",
        has_more: true,
      },
      committed_transcript_truth: "matrix_room_timeline",
      matrix_product_transcript_truth: true,
      host_db_transcript_product_truth: false,
      legacy_transcript_search_used: false,
      legacy_transcript_search_endpoint_used: false,
      cross_session_search: false,
      search_surface: "session_messages_matrix_current_session",
      product_endpoint: "/session/messages/search",
      shared_gui_cli_matrix_search_backend: true,
      pagination_contract: "opaque_next_batch_v1",
    });
  };

  const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "search",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionId: "search-session",
      agentId: "search-agent",
      query: "green paper notebook",
      sender: "@search-agent:oysterun.local",
      topN: "2",
      nextBatch: "routec_s43",
    },
    env: {},
    fetchFn,
  });

  assert.equal(calls.length, 1);
  assert.equal(result.status, "chat_search_results");
  assert.equal(result.contract, "p133_matrix_search_parity_v1");
  assert.equal(result.search_surface, "session_messages_matrix_current_session");
  assert.equal(result.committed_transcript_truth, "matrix_room_timeline");
  assert.equal(result.matrix_product_transcript_truth, true);
  assert.equal(result.host_db_transcript_product_truth, false);
  assert.equal(result.legacy_transcript_search_used, false);
  assert.equal(result.legacy_transcript_search_endpoint_used, false);
  assert.equal(result.cross_session_search, false);
  assert.equal(result.count, 2);
  assert.deepEqual(
    result.messages.map((message) => message.event_id),
    ["$route-assistant-target-2", "$route-user-target-1"]
  );
  // P702: a route-less Host has no shareable address; no link is built from
  // the CLI connection address.
  assert.equal(result.results[0].open_url, null);
  assert.equal(result.results[0].open_path, "/app/sessions/search-session/chat?focus_event_id=%24route-assistant-target-2");
  assert.equal(result.message, "This Host has no shareable address.");
  assert.equal(result.next_batch, "routec_s31");
  assert.equal(result.page.has_more, true);
  assert.equal(result.product_endpoint, "/session/messages/search");
  assert.equal(result.shared_gui_cli_matrix_search_backend, true);
  assert.equal(result.pagination_contract, "opaque_next_batch_v1");
}

async function testChatMessagesAroundUsesExactMatrixContext() {
  const calls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    calls.push({ url, init });
    assert.ok(
      url.startsWith("http://127.0.0.1:2322/session/messages-around?"),
      `messages-around must use exact Matrix context product route, got ${url}`
    );
    assert.ok(
      !url.includes("/session/transcript/search") &&
        !url.includes("/sessions/search"),
      `messages-around must not call a removed legacy search route: ${url}`
    );
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("session_id"), "around-session");
    assert.equal(parsed.searchParams.get("agent_id"), "around-agent");
    assert.equal(parsed.searchParams.get("event_id"), "$around-target");
    assert.equal(parsed.searchParams.get("before"), "1");
    assert.equal(parsed.searchParams.get("after"), "2");
    assert.equal(parsed.searchParams.has("limit"), false);
    assert.equal(parsed.searchParams.has("after_seq"), false);
    return response(200, {
      status: "chat_messages_around",
      session_id: "around-session",
      agent_id: "around-agent",
      target_event_id: "$around-target",
      target_found: true,
      before: 1,
      after: 2,
      target_message: {
        id: "route-around-target",
        seq: 2,
        matrix_event_id: "$around-target",
        role: "assistant",
        content: "target context message",
        text: "target context message",
      },
      messages_before: [
        {
          id: "route-around-user-1",
          seq: 1,
          matrix_event_id: "$around-user-1",
          role: "user",
          content: "before target",
          text: "before target",
        },
      ],
      messages_after: [
        {
          id: "route-around-assistant-2",
          seq: 3,
          matrix_event_id: "$around-after-1",
          role: "assistant",
          content: "after target one",
          text: "after target one",
        },
        {
          id: "route-around-tool-3",
          seq: 4,
          matrix_event_id: "$around-after-2",
          role: "tool",
          content: "after target two",
          text: "after target two",
        },
      ],
      messages: [
        {
          id: "route-around-user-1",
          seq: 1,
          matrix_event_id: "$around-user-1",
        },
        {
          id: "route-around-target",
          seq: 2,
          matrix_event_id: "$around-target",
        },
        { id: "route-around-assistant-2", seq: 3, matrix_event_id: "$around-after-1" },
        { id: "route-around-tool-3", seq: 4, matrix_event_id: "$around-after-2" },
      ],
      committed_transcript_truth: "matrix_room_timeline",
      matrix_product_transcript_truth: true,
      host_db_transcript_product_truth: false,
      legacy_transcript_search_used: false,
      legacy_transcript_search_endpoint_used: false,
      lookup_strategy: "matrix_event_context",
      direct_event_lookup: true,
      product_endpoint: "/session/messages-around",
      matrix_context_authority: "host_owned",
      context_scan: {
        endpoint: "/session/messages-around",
        page_limit: null,
        max_pages: 0,
        scanned_pages: 0,
        scanned_messages: 0,
        bounded_scan_exhausted: false,
        window_complete_after: true,
      },
    });
  };

  const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "messages-around",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionId: "around-session",
      agentId: "around-agent",
      eventId: "$around-target",
      before: "1",
      after: "2",
    },
    env: {},
    fetchFn,
  });

  assert.equal(calls.length, 1);
  assert.equal(result.status, "chat_messages_around");
  assert.equal(result.context_surface, "session_messages_matrix_current_session");
  assert.equal(result.committed_transcript_truth, "matrix_room_timeline");
  assert.equal(result.matrix_product_transcript_truth, true);
  assert.equal(result.host_db_transcript_product_truth, false);
  assert.equal(result.legacy_transcript_search_used, false);
  assert.equal(result.legacy_transcript_search_endpoint_used, false);
  assert.equal(result.cross_session_search, false);
  assert.equal(result.target_message.matrix_event_id, "$around-target");
  assert.deepEqual(
    result.messages.map((message) => message.matrix_event_id),
    ["$around-user-1", "$around-target", "$around-after-1", "$around-after-2"]
  );
  assert.equal(result.messages_before.length, 1);
  assert.equal(result.messages_after.length, 2);
  assert.equal(result.lookup_strategy, "matrix_event_context");
  assert.equal(result.direct_event_lookup, true);
  assert.equal(result.product_endpoint, "/session/messages-around");
  assert.equal(result.context_scan.endpoint, "/session/messages-around");
  assert.equal(result.context_scan.page_limit, null);
  assert.equal(result.context_scan.scanned_pages, 0);
  assert.equal(result.context_scan.scanned_messages, 0);
  assert.equal(result.context_scan.bounded_scan_exhausted, false);
  assert.equal(result.context_scan.window_complete_after, true);

  const explicitCalls = [];
  const explicitResult = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "messages-around",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionRef: "Visible Target",
      eventId: "$around-target",
      before: "1",
      after: "2",
    },
    env: {
      OYSTERUN_SESSION_ID: "current-other-session",
      OYSTERUN_AGENT_ID: "current-other-agent",
    },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      explicitCalls.push({ url, init });
      const parsed = new URL(url);
      assert.equal(parsed.pathname, "/session/messages-around");
      assert.equal(parsed.searchParams.get("session_ref"), "Visible Target");
      assert.equal(parsed.searchParams.get("agent_id"), null);
      return response(200, {
        ...result,
        session_id: "around-session",
        session_ref: "Visible Target",
        cross_session_search: true,
        context_surface: "session_messages_matrix_target_session",
        agent_id: "around-agent",
      });
    },
  });
  assert.equal(explicitCalls.length, 1);
  assert.equal(explicitResult.session_id, "around-session");
  assert.equal(explicitResult.session_ref, "Visible Target");
  assert.equal(explicitResult.agent_id, "around-agent");
  assert.equal(explicitResult.cross_session_search, true);
  assert.equal(
    explicitResult.context_surface,
    "session_messages_matrix_target_session"
  );
}

async function testMailCommandRoutingAndCleanup() {
  const calls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ url, init, body });
    if (init.method === "POST" && url.endsWith("/mail/send")) {
      return response(201, {
        status: "mail_sent",
        mail_id: "mail-route-owned",
        mail: {
          id: "mail-route-owned",
          recipient_user_id: "host_owner",
        },
        storage_owner: "host_config_oysterun_sqlite",
      });
    }
    if (init.method === "POST" && url.endsWith("/mail/items")) {
      return response(201, {
        ok: true,
        status: "mail_item_created",
        mail_id: "mail-scheduler-run-owned",
        created: true,
        capability_scope: "mail:create",
        token_redacted: true,
      });
    }
    if (init.method === "PATCH" && url.endsWith("/mail/items/mail-route-owned")) {
      return response(200, { status: "mail_item_updated" });
    }
    if (init.method === "GET" && url.endsWith("/mail/items/mail-route-owned")) {
      return response(200, {
        status: "mail_item",
        mail: {
          id: "mail-route-owned",
          recipient_user_id: "host_owner",
        },
        storage_owner: "host_config_oysterun_sqlite",
      });
    }
    if (
      init.method === "DELETE" &&
      url.endsWith("/mail/items/mail-route-owned")
    ) {
      return response(200, {
        status: "mail_item_deleted",
        mail_id: "mail-route-owned",
        storage_owner: "host_config_oysterun_sqlite",
      });
    }
    return response(404, { error: "unexpected request" });
  };
  const common = {
    host: "http://127.0.0.1:2322",
    token: "dashboard-token",
  };
  const htmlFixtureDir = mkdtempSync(join(tmpdir(), "oysterun-mail-cli-"));
  const htmlFixturePath = join(htmlFixtureDir, "route-mail.html");
  writeFileSync(
    htmlFixturePath,
    "<!doctype html><html><body>Route-owned body</body></html>\n"
  );
  const created = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "mail",
    action: "send",
    rest: [],
    options: {
      ...common,
      title: "Route Mail",
      htmlFile: htmlFixturePath,
      sourceRef: "route-mail-ref",
    },
    env: {},
    fetchFn,
  });
  assert.equal(created.status, "mail_sent");
  assert.equal(calls[0].url, "http://127.0.0.1:2322/mail/send");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].body.title, "Route Mail");
  assert.equal(calls[0].body.body_format, "html");
  assert.equal(
    calls[0].body.body_html,
    "<!doctype html><html><body>Route-owned body</body></html>\n"
  );
  assert.ok(
    !Object.prototype.hasOwnProperty.call(calls[0].body, "body_markdown"),
    "CLI mail send must not send body_markdown"
  );
  assert.ok(
    !Object.prototype.hasOwnProperty.call(calls[0].body, "recipient_user_id"),
    "CLI mail send must let Host choose the available default recipient"
  );

  const item = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "mail",
    action: "get",
    rest: [],
    options: { ...common, mailId: "mail-route-owned" },
    env: {},
    fetchFn,
  });
  assert.equal(item.status, "mail_item");
  assert.equal(calls[1].url, "http://127.0.0.1:2322/mail/items/mail-route-owned");
  assert.equal(calls[1].init.method, "GET");

  const deleted = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "mail",
    action: "delete",
    rest: [],
    options: { ...common, mailId: "mail-route-owned", confirm: true },
    env: {},
    fetchFn,
  });
  assert.equal(deleted.status, "mail_item_deleted");
  assert.equal(calls[2].url, "http://127.0.0.1:2322/mail/items/mail-route-owned");
  assert.equal(calls[2].init.method, "DELETE");
  for (const [options, expected] of [
    [{ title: "Title", summary: "" }, { title: "Title" }],
    [{ summary: "Summary" }, { summary: "Summary" }],
    [{ htmlFile: htmlFixturePath }, { body_format: "html", body_html: calls[0].body.body_html }],
    [{ agent: "agent", url: "/sites/a", sourceRef: "ref", severity: "warning" },
      { agent_id: "agent", site_url: "/sites/a", source_ref: "ref", severity: "warning" }],
  ]) {
    await dispatchProductCommand({ transport: FETCH_ROUTE, module: "mail", action: "update",
      rest: [], options: { ...common, mailId: "mail-route-owned", ...options }, env: {}, fetchFn });
    assert.deepEqual(calls.at(-1).body, expected);
  }
  rmSync(htmlFixtureDir, { recursive: true, force: true });
}

async function testScopedRuntimeCapabilityAuthRouting() {
  const calls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    const targetDisplay = url.includes("session_ref=target+display");
    calls.push({
      url,
      init,
      body: init.body ? JSON.parse(init.body) : null,
    });
    return response(200, {
      status: url.includes("/sessions/history")
        ? "sessions_history"
        : url.includes("/website/")
        ? "website_status"
        : url.includes("/session/profile-config")
        ? "session_profile_config_updated"
        : "session_status",
      sessions: [
        {
          session_id: "history-session",
          session_name: "history display",
          agent_id: "history-agent",
          agent_folder: "/tmp/history-agent",
          runtime: "claude",
          model: "sonnet",
        },
        {
          session_id: "runtime-session",
          session_name: "Runtime Session",
          agent_id: "runtime-agent",
          agent_folder: "/tmp/runtime-agent",
          runtime: "claude",
          model: "opus",
        },
      ],
      session_id: targetDisplay ? "target-session" : "runtime-session",
      agent_id: targetDisplay ? "target-agent" : "runtime-agent",
      session_name: targetDisplay ? "Target Session" : "Runtime Session",
      profile_config: {
        notifications: { notifications_enabled: true },
      },
      telegram: {
        enabled: true,
        send_tool_messages: true,
        bot_username_configured: true,
      },
      telegram_runtime: {
        listener_active: true,
        auth_blocked: false,
      },
    });
  };
  const runtimeProfileDir = mkdtempSync(
    join(tmpdir(), "oysterun-runtime-empty-profile-")
  );
  const runtimeEnv = {
    OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
    OYSTERUN_CAPABILITY_TOKEN: "runtime-capability-token",
    OYSTERUN_SESSION_ID: "runtime-session",
    OYSTERUN_AGENT_ID: "runtime-agent",
    OYSTERUN_CLI_PROFILE_PATH: join(runtimeProfileDir, "cli-profiles.json"),
  };
  const assertRuntimeCall = (call, expectedUrl, method = null) => {
    assert.equal(call.url, `http://127.0.0.1:2322${expectedUrl}`);
    if (method) assert.equal(call.init.method, method);
    assert.equal(
      call.init.headers.Authorization,
      "Bearer runtime-capability-token"
    );
    assert.equal(call.init.headers["X-Oysterun-Capability-Auth"], "runtime");
  };
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "status",
    rest: [],
    options: {},
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(
    calls[0].url,
    "http://127.0.0.1:2322/session/status?session_id=runtime-session"
  );
  assert.equal(calls[0].init.headers.Authorization, "Bearer runtime-capability-token");
  assert.equal(calls[0].init.headers["X-Oysterun-Capability-Auth"], "runtime");

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "website",
    action: "status",
    rest: [],
    options: {},
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(
    calls[1].url,
    "http://127.0.0.1:2322/website/status?agent_id=runtime-agent"
  );
  assert.equal(calls[1].init.headers["X-Oysterun-Capability-Auth"], "runtime");

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "website",
    action: "init",
    rest: [],
    options: { access: "owner_only" },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(calls[2].url, "http://127.0.0.1:2322/website/init");
  assert.equal(calls[2].body.agent_id, "runtime-agent");
  assert.equal(calls[2].body.agent_folder, "");

  const telegramStatus = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "telegram",
    action: "status",
    rest: [],
    options: {},
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(telegramStatus.status, "session_telegram");
  assert.equal(
    calls[3].url,
    "http://127.0.0.1:2322/session/status?session_id=runtime-session"
  );
  assert.equal(calls[3].init.headers.Authorization, "Bearer runtime-capability-token");
  assert.equal(calls[3].init.headers["X-Oysterun-Capability-Auth"], "runtime");
  assert.equal(telegramStatus.telegram.enabled, true);

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "telegram",
    rest: ["get"],
    options: {},
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(
    calls[4].url,
    "http://127.0.0.1:2322/session/status?session_id=runtime-session"
  );
  assert.equal(calls[4].init.headers["X-Oysterun-Capability-Auth"], "runtime");

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "telegram",
    rest: ["update"],
    options: {
      telegramEnabled: true,
      telegramSendToolMessages: true,
      telegramBotToken: "test-bot-token",
      telegramAllowedUsers: "123,456",
    },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(calls[5].url, "http://127.0.0.1:2322/session/profile-config");
  assert.equal(calls[5].init.method, "PATCH");
  assert.equal(calls[5].init.headers["X-Oysterun-Capability-Auth"], "runtime");
  assert.deepEqual(calls[5].body, {
    session_id: "runtime-session",
    telegram_enabled: true,
    telegram_send_tool_messages: true,
    telegram_bot_token: "test-bot-token",
    telegram_allowed_users: ["123", "456"],
  });

  const profileGet = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "profile",
    rest: ["get"],
    options: {},
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(profileGet.status, "session_profile");
  assert.equal(
    calls[6].url,
    "http://127.0.0.1:2322/session/status?session_id=runtime-session"
  );
  assert.equal(calls[6].init.headers["X-Oysterun-Capability-Auth"], "runtime");

  const profileUpdate = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "profile",
    rest: ["update"],
    options: {
      sessionRef: "target display",
      sessionName: "renamed target",
      notificationsEnabled: false,
      webEnabled: true,
      webAccess: "owner_only",
      allowedPaths: "src,docs",
      updateConfig: true,
    },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(profileUpdate.status, "session_profile_updated");
  assert.equal(calls[7].url, "http://127.0.0.1:2322/session/rename");
  assert.deepEqual(calls[7].body, {
    session_ref: "target display",
    session_name: "renamed target",
    update_config: true,
  });
  assert.equal(calls[8].url, "http://127.0.0.1:2322/session/profile-config");
  assert.deepEqual(calls[8].body, {
    session_ref: "target display",
    notifications_enabled: false,
    web_enabled: true,
    web_access: "owner_only",
    allowed_paths: ["src", "docs"],
    update_config: true,
  });

  const urlResult = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "url",
    rest: [],
    options: { sessionRef: "target display" },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(urlResult.session_id, "target-session");
  assert.equal(
    calls[9].url,
    "http://127.0.0.1:2322/session/status?session_ref=target+display"
  );

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "messages",
    rest: [],
    options: { sessionRef: "target display", limit: "3" },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(
    calls[10].url,
    "http://127.0.0.1:2322/session/messages?session_ref=target+display&limit=3"
  );

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "resume",
    rest: [],
    options: { sessionRef: "history display" },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(calls[11].url, "http://127.0.0.1:2322/sessions/history");
  assert.equal(calls[12].url, "http://127.0.0.1:2322/session/resume");
  assert.deepEqual(calls[12].body, {
    session_id: "history-session",
    source_session_id: "history-session",
    agent_id: "history-agent",
    agent_folder: "/tmp/history-agent",
    provider: "claude",
    model: "sonnet",
    permission_mode: "bypassPermissions",
    install_oysterun_skills: true,
  });

  const runtimeWithDashboardEnv = {
    ...runtimeEnv,
    OYSTERUN_DASHBOARD_TOKEN: "dashboard-env-token",
  };
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "status",
    rest: [],
    options: {},
    env: runtimeWithDashboardEnv,
    fetchFn,
  });
  assert.equal(
    calls[13].init.headers.Authorization,
    "Bearer runtime-capability-token"
  );
  assert.equal(calls[13].init.headers["X-Oysterun-Capability-Auth"], "runtime");

  const runtimeMailFixtureDir = mkdtempSync(join(tmpdir(), "oysterun-runtime-mail-"));
  const runtimeMailFixturePath = join(runtimeMailFixtureDir, "runtime-mail.html");
  const runtimeMailUpdateFixturePath = join(runtimeMailFixtureDir, "runtime-mail-update.html");
  writeFileSync(
    runtimeMailFixturePath,
    "<!doctype html><html><body>mail body</body></html>"
  );
  writeFileSync(
    runtimeMailUpdateFixturePath,
    "<!doctype html><html><body>updated mail body</body></html>"
  );

  const runtimeCommandCases = [
    {
      module: "sessions",
      action: "list",
      rest: [],
      options: {},
      expectedUrl: "/sessions",
      method: "GET",
    },
    {
      module: "sessions",
      action: "start",
      rest: [],
      options: { sessionName: "runtime-start" },
      expectedUrl: "/session/start",
      method: "POST",
      body: { agent_id: "runtime-agent" },
    },
    {
      module: "sessions",
      action: "rename",
      rest: [],
      options: { sessionName: "runtime-renamed" },
      expectedUrl: "/session/rename",
      method: "POST",
      body: { session_id: "runtime-session" },
    },
    {
      module: "sessions",
      action: "stop",
      rest: [],
      options: { confirm: true },
      expectedUrl: "/session/stop",
      method: "POST",
      body: { session_id: "runtime-session" },
    },
    {
      module: "sessions",
      action: "interrupt",
      rest: [],
      options: { confirm: true },
      expectedUrl: "/session/interrupt",
      method: "POST",
      body: { session_id: "runtime-session" },
    },
    {
      module: "sessions",
      action: "restart",
      rest: [],
      options: { confirm: true },
      expectedUrl: "/session/restart",
      method: "POST",
      body: { session_id: "runtime-session" },
    },
    {
      module: "sessions",
      action: "resume",
      rest: [],
      options: {},
      expectedUrl: "/session/resume",
      method: "POST",
      body: {
        session_id: "runtime-session",
        source_session_id: "runtime-session",
        agent_id: "runtime-agent",
      },
    },
    {
      module: "chat",
      action: "send",
      rest: [],
      options: { text: "hello runtime" },
      expectedUrl: "/session/send",
      method: "POST",
      body: { session_id: "runtime-session", text: "hello runtime" },
    },
    {
      module: "chat",
      action: "messages-around",
      rest: [],
      options: { eventId: "$event", before: 1, after: 1 },
      expectedUrl:
        "/session/messages-around?session_id=runtime-session&agent_id=runtime-agent&event_id=%24event&before=1&after=1",
      method: "GET",
    },
    {
      module: "chat",
      action: "loop",
      rest: ["create"],
      options: { interval: "5m", text: "check status" },
      expectedUrl: "/session/loops",
      method: "POST",
      body: { session_id: "runtime-session" },
    },
    {
      module: "chat",
      action: "loop",
      rest: ["update"],
      options: { loopId: "loop-1", interval: "10m" },
      expectedUrl: "/session/loops/loop-1",
      method: "PATCH",
      body: { session_id: "runtime-session" },
    },
    {
      module: "chat",
      action: "loop",
      rest: ["delete"],
      options: { loopId: "loop-1", confirm: true },
      expectedUrl: "/session/loops/loop-1",
      method: "DELETE",
      body: { session_id: "runtime-session" },
    },
    {
      module: "scheduler",
      action: "list",
      rest: [],
      options: {},
      expectedUrl: "/scheduler/schedules",
      method: "GET",
    },
    {
      module: "scheduler",
      action: "create",
      rest: [],
      options: { title: "Status", prompt: "status", frequency: "daily", time: "23:59" },
      expectedUrl: "/scheduler/schedules",
      method: "POST",
      body: {
        agent_id: "runtime-agent",
        title: "Status",
        prompt: "status",
        target_kind: "saved_session",
        saved_session_id: "runtime-session",
        frequency: "daily",
        time: "23:59",
      },
    },
    {
      module: "scheduler",
      action: "get",
      rest: [],
      options: { scheduleId: "sched-1" },
      expectedUrl: "/scheduler/schedules/sched-1",
      method: "GET",
    },
    {
      module: "scheduler",
      action: "update",
      rest: [],
      options: { scheduleId: "sched-1", prompt: "new status" },
      expectedUrl: "/scheduler/schedules/sched-1",
      method: "PATCH",
      body: { prompt: "new status" },
    },
    {
      module: "scheduler",
      action: "test-run",
      rest: [],
      options: { scheduleId: "sched-1" },
      expectedUrl: "/scheduler/schedules/sched-1/test-run",
      method: "POST",
    },
    {
      module: "scheduler",
      action: "runs",
      rest: [],
      options: { scheduleId: "sched-1", limit: "3" },
      expectedUrl: "/scheduler/schedules/sched-1/runs?limit=3",
      method: "GET",
    },
    {
      module: "scheduler",
      action: "run-log",
      rest: [],
      options: { scheduleId: "sched-1", runId: "run-1" },
      expectedUrl: "/scheduler/schedules/sched-1/runs/run-1/log",
      method: "GET",
    },
    {
      module: "scheduler",
      action: "delete",
      rest: [],
      options: { scheduleId: "sched-1", confirm: true },
      expectedUrl: "/scheduler/schedules/sched-1",
      method: "DELETE",
    },
    {
      module: "mail",
      action: "send",
      rest: [],
      options: { title: "Runtime", htmlFile: runtimeMailFixturePath },
      expectedUrl: "/mail/send",
      method: "POST",
      body: {
        title: "Runtime",
        body_format: "html",
        body_html: "<!doctype html><html><body>mail body</body></html>",
      },
    },
    {
      module: "mail",
      action: "unread-count",
      rest: [],
      options: {},
      expectedUrl: "/mail/unread-count",
      method: "GET",
    },
    {
      module: "mail",
      action: "list",
      rest: [],
      options: { filter: "inbox", limit: "5" },
      expectedUrl: "/mail/items?filter=inbox&limit=5",
      method: "GET",
    },
    {
      module: "mail",
      action: "get",
      rest: [],
      options: { mailId: "mail-1" },
      expectedUrl: "/mail/items/mail-1",
      method: "GET",
    },
    {
      module: "mail",
      action: "read",
      rest: [],
      options: { mailId: "mail-1" },
      expectedUrl: "/mail/items/mail-1/read",
      method: "POST",
    },
    {
      module: "mail",
      action: "update",
      rest: [],
      options: {
        mailId: "mail-1",
        title: "Updated",
        htmlFile: runtimeMailUpdateFixturePath,
      },
      expectedUrl: "/mail/items/mail-1",
      method: "PATCH",
      body: {
        title: "Updated",
        body_format: "html",
        body_html: "<!doctype html><html><body>updated mail body</body></html>",
      },
    },
    {
      module: "mail",
      action: "delete",
      rest: [],
      options: { mailId: "mail-1", confirm: true },
      expectedUrl: "/mail/items/mail-1",
      method: "DELETE",
    },
    {
      module: "notifications",
      action: "status",
      rest: [],
      options: {},
      expectedUrl: "/notifications/status",
      method: "GET",
    },
    {
      module: "notifications",
      action: "send",
      rest: [],
      options: { text: "runtime notice", dryRun: true },
      expectedUrl: "/notifications/send",
      method: "POST",
      body: { body: "runtime notice", dry_run: true },
    },
  ];
  for (const commandCase of runtimeCommandCases) {
    const before = calls.length;
    await dispatchProductCommand({ transport: FETCH_ROUTE,
      module: commandCase.module,
      action: commandCase.action,
      rest: commandCase.rest,
      options: commandCase.options,
      env: runtimeEnv,
      fetchFn,
    });
    const commandCalls = calls.slice(before);
    const call = commandCalls.at(-1);
    assertRuntimeCall(call, commandCase.expectedUrl, commandCase.method);
    if (commandCase.body) {
      for (const [key, value] of Object.entries(commandCase.body)) {
        assert.deepEqual(call.body?.[key], value);
      }
    }
    if (
      commandCase.module === "sessions" &&
      commandCase.action === "resume"
    ) {
      assertRuntimeCall(commandCalls[0], "/sessions/history", "GET");
      assert.equal(call.body.provider, "claude");
      assert.equal(call.body.model, "opus");
      assert.equal(call.body.permission_mode, "bypassPermissions");
      assert.equal(call.body.agent_folder, "/tmp/runtime-agent");
    }
  }

  const schedulerProfileDir = mkdtempSync(
    join(tmpdir(), "oysterun-scheduler-runtime-profile-")
  );
  const schedulerProfilePath = join(schedulerProfileDir, "cli-profiles.json");
  writeFileSync(
    schedulerProfilePath,
    JSON.stringify(
      {
        version: 1,
        default_profile: "default",
        profiles: {
          default: {
            origin: "http://127.0.0.1:2322",
            token: "stale-dashboard-profile-token",
          },
        },
      },
      null,
      2
    )
  );
  const schedulerRuntimeCalls = [];
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "mail",
    action: "unread-count",
    rest: [],
    options: {},
    env: {
      OYSTERUN_CLI_PROFILE_PATH: schedulerProfilePath,
      OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
      OYSTERUN_MAIL_WRITE_TOKEN: "scheduler-run-capability-token",
      OYSTERUN_SCHEDULE_RUN_ID: "scheduler-run-1",
      OYSTERUN_AGENT_ID: "scheduler-agent",
    },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      schedulerRuntimeCalls.push({ url, init });
      return response(200, { status: "mail_unread_count", unread_count: 0 });
    },
  });
  assert.equal(
    schedulerRuntimeCalls[0].init.headers.Authorization,
    "Bearer scheduler-run-capability-token"
  );
  assert.equal(
    schedulerRuntimeCalls[0].init.headers["X-Oysterun-Capability-Auth"],
    "runtime"
  );
  rmSync(schedulerProfileDir, { recursive: true, force: true });

  let textMailError = null;
  try {
    await dispatchProductCommand({ transport: FETCH_ROUTE,
      module: "mail",
      action: "send",
      rest: [],
      options: { title: "Rejected", text: "plain text mail" },
      env: runtimeEnv,
      fetchFn,
    });
  } catch (err) {
    textMailError = err;
  }
  assert(
    /\.html file deliverable/.test(textMailError?.message || ""),
    `expected text Mail rejection, got ${textMailError?.message}`
  );
  rmSync(runtimeMailFixtureDir, { recursive: true, force: true });

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "telegram",
    action: "status",
    rest: [],
    options: { token: "dashboard-token" },
    env: runtimeEnv,
    fetchFn,
  });
  const dashboardTelegramCall = calls[calls.length - 1];
  assert.equal(
    dashboardTelegramCall.url,
    "http://127.0.0.1:2322/telegram/status"
  );
  assert.equal(
    dashboardTelegramCall.init.headers.Authorization,
    "Bearer dashboard-token"
  );
  assert.equal(
    dashboardTelegramCall.init.headers["X-Oysterun-Capability-Auth"],
    undefined
  );

  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "status",
    rest: [],
    options: { token: "dashboard-token" },
    env: runtimeEnv,
    fetchFn,
  });
  const dashboardSessionCall = calls[calls.length - 1];
  assert.equal(
    dashboardSessionCall.init.headers.Authorization,
    "Bearer dashboard-token"
  );
  assert.equal(
    dashboardSessionCall.init.headers["X-Oysterun-Capability-Auth"],
    undefined
  );

  const beforeSchedulerTarget = calls.length;
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "scheduler",
    action: "create",
    rest: [],
    options: {
      sessionRef: "target display",
      name: "Target schedule",
      prompt: "target schedule",
      frequency: "daily",
      time: "23:59",
    },
    env: runtimeEnv,
    fetchFn,
  });
  assert.equal(
    calls[beforeSchedulerTarget].url,
    "http://127.0.0.1:2322/session/status?session_ref=target+display"
  );
  assert.equal(
    calls[beforeSchedulerTarget + 1].url,
    "http://127.0.0.1:2322/scheduler/schedules"
  );
  assert.deepEqual(calls[beforeSchedulerTarget + 1].body, {
    title: "Target schedule",
    prompt: "target schedule",
    frequency: "daily",
    time: "23:59",
    target_kind: "saved_session",
    saved_session_id: "target-session",
    agent_id: "target-agent",
  });

  await assert.rejects(
    () =>
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "scheduler",
        action: "create",
        rest: [],
        options: { prompt: "bad interval", interval: "1h" },
        env: runtimeEnv,
        fetchFn,
      }),
    /scheduler create\/update does not support --interval/
  );

  // P607: create requires --title (--name is its alias); update does not.
  const beforeUntitledCreate = calls.length;
  await assert.rejects(
    () =>
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "scheduler",
        action: "create",
        rest: [],
        options: { prompt: "untitled", frequency: "daily", time: "23:59" },
        env: runtimeEnv,
        fetchFn,
      }),
    /scheduler create requires --title/
  );
  assert.equal(calls.length, beforeUntitledCreate, "an untitled create sends no request");

  await assert.rejects(
    () =>
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "auth",
        action: "status",
        rest: [],
        options: {},
        env: runtimeEnv,
        fetchFn,
      }),
    // P702: a Session's grant never manages dashboard logins.
    /A separate terminal login is required to manage dashboard logins/
  );
  rmSync(runtimeProfileDir, { recursive: true, force: true });
}

async function testP003SkillConfigRefreshContracts() {
  const telegramCalls = [];
  const fetchFn = async (url, init) => {
    // P671: links use the Host address from /health; a route-less test Host reports none.
    if (new URL(url).pathname === "/health") return response(200, {});
    telegramCalls.push({
      url,
      method: init.method,
      body: init.body ? JSON.parse(init.body) : null,
    });
    return response(200, { status: "session_profile_config_updated" });
  };
  await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "telegram",
    rest: ["update"],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      sessionId: "s1",
      telegramEnabled: true,
      telegramBotToken: "bot-token",
      telegramAllowedUsers: ".",
      updateConfig: true,
    },
    env: {},
    fetchFn,
  });
  assert.equal(telegramCalls[0].url, "http://127.0.0.1:2322/session/profile-config");
  assert.equal(telegramCalls[0].method, "PATCH");
  assert.deepEqual(telegramCalls[0].body, {
    session_id: "s1",
    update_config: true,
    telegram_enabled: true,
    telegram_bot_token: "bot-token",
    telegram_allowed_users: ["."],
  });

  const websiteEnableDryRun = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "website",
    action: "enable",
    rest: [],
    options: {
      agentId: "agent-a",
      agentFolder: "/tmp/agent-a",
      dryRun: true,
    },
    env: {},
    fetchFn,
  });
  assert.deepEqual(websiteEnableDryRun.request, {
    method: "POST",
    path: "/website/enable",
    body: {
      agent_id: "agent-a",
      agent_folder: "/tmp/agent-a",
      dry_run: true,
    },
  });

  await assert.rejects(
    () =>
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "website",
        action: "disable",
        rest: [],
        options: {
          agentId: "agent-a",
          agentFolder: "/tmp/agent-a",
        },
        env: {},
        fetchFn,
      }),
    /website disable requires --confirm/
  );
  const websiteDisableDryRun = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "website",
    action: "disable",
    rest: [],
    options: {
      agentId: "agent-a",
      agentFolder: "/tmp/agent-a",
      dryRun: true,
    },
    env: {},
    fetchFn,
  });
  assert.equal(websiteDisableDryRun.request.path, "/website/disable");
}

function testSourceContracts() {
  assert.deepEqual([...PRODUCT_CLI_MODULES].sort(), [
    "auth",
    "chat",
    "mail",
    "notifications",
    "scheduler",
    "sessions",
    "skills",
    "telegram",
    "usage",
    "website",
  ]);

  const binSource = source("bin/oysterun.mjs");
  assertIncludesAll(
    binSource,
    [
      "runSetup(rest)",
      'case "show-qr"',
      "serviceCommands.has(command)",
      "PRODUCT_CLI_MODULES.has(command)",
      "runProductCli({",
    ],
    "bin/oysterun.mjs P86 preservation"
  );

  const serverSource = source("host-service/server.mjs");
  const cliSource = source("host-service/cli/product-cli.mjs");
  const schedulerSource = source("dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx");
  const profileSource = source("dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx");
  const loopSource = source("dev/client/web-chat/src/oysterun/surfaces/loop/LoopSurface.tsx");
  const chatHeaderSource = source(
    "dev/client/web-chat/src/app/features/room/RoomViewHeader.tsx"
  );
  const mailStoreSource = source("host-service/mail-store.mjs");
  const chatSearchStart = cliSource.indexOf(
    "async function searchCurrentSessionChatMessages"
  );
  assert.ok(chatSearchStart >= 0, "missing P146 chat search helper");
  const chatSearchEnd = cliSource.indexOf("function readTextInput", chatSearchStart);
  assert.ok(chatSearchEnd > chatSearchStart, "missing P146 chat search helper end");
  const chatSearchSource = cliSource.slice(chatSearchStart, chatSearchEnd);
  assertIncludesAll(
    cliSource,
    [
      "function resolveRuntimeCapabilityToken",
      "X-Oysterun-Capability-Auth",
      "OYSTERUN_CAPABILITY_TOKEN",
      "OYSTERUN_SESSION_ID",
      "OYSTERUN_SCHEDULE_RUN_ID",
      "OYSTERUN_AGENT_ID",
      "allowRuntimeCapability",
    ],
    "P125 product CLI runtime capability auth contract"
  );
  assertIncludesAll(
    chatSearchSource,
    [
      "/session/messages/search",
      "sender: sender || undefined",
      "next_batch: nextBatch || undefined",
      "topN",
      "open_url",
    ],
    "P133 chat search shared Matrix backend and opaque pagination contract"
  );
  assertIncludesAll(
    cliSource,
    [
      'boolPayload(options, "updateConfig", "update_config", body);',
      'path: `/website/${action}`',
      '"website disable"',
    ],
    "P003 Telegram persist flags and website enable/disable CLI contract"
  );
  assertIncludesAll(
    serverSource,
    [
      'path === "/website/enable"',
      'path === "/website/disable"',
      "resolveInitializedWebsiteForToggle",
      'path === "/scheduler/schedules/refresh-browser-root"',
      "browserRootProjectIndex.refresh",
      'status: "scheduler_browser_root_refreshed"',
    ],
    "P026 Host website and scheduler Browser Root refresh endpoints"
  );
  assertIncludesAll(
    serverSource,
    [
      "function serializeAgentTelegramConfigForClaims",
      "function buildLiveSessionProfileConfigPayloadForClaims",
      "raw_token_returned: true",
      "raw_allowed_users_returned: true",
      "telegram: serializeAgentTelegramConfigForClaims(\n              liveSession.telegramConfig",
      "? buildLiveSessionProfileConfigPayloadForClaims(\n                  liveSession",
      "delete telegram.bot_token",
      "delete telegram.allowed_users",
      "buildEffectiveTelegramRuntimeConfig(\n              session.telegramConfig || {},\n              telegramConfigRequest",
    ],
    "P003 dashboard live-session Telegram raw hydration contract"
  );
  assertIncludesAll(schedulerSource, ['aria-label="Refresh schedules"'], "P003 Part-1 Scheduler refresh control");
  assertIncludesAll(loopSource, ['aria-label="Refresh loops"', "<OysterunRefreshIcon />"], "P003 React Loop refresh control");
  assertIncludesAll(
    profileSource,
    [
      "refresh_config=telegram",
      "telegram_bot_token: telegramBotToken.trim()",
      "telegram_allowed_users: parseTelegramAllowedUsers(telegramAllowedUsers)",
      "Disable Telegram before clearing the token.",
      "Telegram is active in another live session. Refresh or stop that session before",
      "update_config: true",
      "<OysterunSwitch checked disabled readOnly />",
    ],
    "P003 React Profile refresh controls and persisted website save"
  );
  assert.ok(
    !profileSource.includes(
      "draft.passwordDraft.length > 0 ||\n          draft.updateConfig === true"
    ),
    "P003 forced-on website update_config checkbox must not mark Agent Profile dirty"
  );
  assertIncludesAll(
    chatHeaderSource,
    [
      "failed to refresh website header target",
      // P682: the menu refreshes the shared per-Session target (one /session/status).
      "refreshOysterunRouteCWebsiteTarget(websiteTargetSessionId)",
    ],
    "P003 Route C chat header website target refresh on menu open"
  );
  const messagesAroundStart = cliSource.indexOf(
    "async function readCurrentSessionMessagesAround"
  );
  assert.ok(messagesAroundStart >= 0, "missing P148 messages-around helper");
  const messagesAroundEnd = cliSource.indexOf(
    "function readTextInput",
    messagesAroundStart
  );
  assert.ok(
    messagesAroundEnd > messagesAroundStart,
    "missing P148 messages-around helper end"
  );
  const messagesAroundSource = cliSource.slice(
    messagesAroundStart,
    messagesAroundEnd
  );
  assertIncludesAll(
    messagesAroundSource,
    [
      "/session/messages-around",
      "session_messages_matrix_current_session",
      "session_messages_matrix_target_session",
      "cross_session_search: body?.cross_session_search ?? crossSessionContext",
      "event_id: targetId",
    ],
    "P148/P307 messages-around target-session context boundary"
  );
  assert.ok(
    !messagesAroundSource.includes("/session/transcript/search") &&
      !messagesAroundSource.includes("/sessions/search"),
    "P148 messages-around must not call removed legacy search endpoints"
  );
  assert.ok(
    !chatSearchSource.includes("/session/transcript/search") &&
      !chatSearchSource.includes("/sessions/search"),
    "P146 chat search must not call removed legacy search endpoints"
  );
  assertIncludesAll(
    serverSource,
    [
      "P86_PRODUCT_CLI_ENDPOINT_CONTRACT",
      "function persistBrowserRootWebsiteSettings",
      'path === "/auth/status"',
      'path === "/mail/send"',
      'path === "/notifications/status"',
      'path === "/notifications/send"',
      'path === "/website/status"',
      'path === "/website/validate"',
      'path === "/website/init"',
      'path === "/website/access"',
      'path === "/website/password"',
      'path === "/telegram/status"',
      "setup_owner: \"per_session\"",
      "telegram_enabled_default: false",
    ],
    "server P86 endpoint contract"
  );
  const mailPayloadBuilder = functionBody(
    serverSource,
    "buildDashboardMailCreateInputFromBody"
  );
  assert.ok(
    mailPayloadBuilder.includes("DEFAULT_HOST_APP_USER_ID") &&
      !mailPayloadBuilder.includes('"dashboard-admin"'),
    "P86 CLI Mail send must default to the available Host owner recipient, not the dashboard claim id"
  );
  assert.ok(
    mailPayloadBuilder.includes(
      'pickMailBodyString(body, "recipient_user_id", "recipientUserId")'
    ),
    "P86 CLI Mail send must preserve explicit recipient override for fail-closed validation"
  );
  assert.ok(
    mailStoreSource.includes("this.requireHostAppUser(recipientUserId);"),
    "P86 CLI Mail explicit invalid recipients must fail closed through MailStore recipient validation"
  );
  assert.ok(
    serverSource.includes("const actor = buildRuntimeCapabilityAuditActor(auth, claims)") &&
      serverSource.includes("buildDashboardMailCreateInputFromBody(") &&
      serverSource.includes("actor.actorId") &&
      serverSource.includes("actor.actorType"),
    "P86 CLI Mail send must preserve runtime/dashboard actor audit id separately from recipient default"
  );
  assert.ok(
    !serverSource.includes('path === "/telegram/feature"'),
    "normal CLI must not expose telegram feature-flag endpoint"
  );
  const resolverBody = functionBody(serverSource, "resolveP86WebsiteAgentFolder");
  assert.ok(
    resolverBody.includes("browserRootProjectIndex.resolveProjectFolder"),
    "P86 website project resolution must use the Browser Root project index"
  );
  const validateRoute = routeBlock(serverSource, 'path === "/website/validate"');
  const initRoute = routeBlock(serverSource, 'path === "/website/init"');
  const accessRoute = routeBlock(
    serverSource,
    'if (req.method === "PATCH" && path === "/website/access")'
  );
  const passwordRoute = routeBlock(
    serverSource,
    'if (req.method === "POST" && path === "/website/password")'
  );
  assert.ok(
    validateRoute.includes("resolveP86WebsiteAgentFolder"),
    "POST /website/validate must use project/session folder authority"
  );
  assert.ok(
    initRoute.includes("persistBrowserRootWebsiteSettings"),
    "POST /website/init must use the Browser Root Website owner"
  );
  assert.ok(
    accessRoute.includes("persistBrowserRootWebsiteSettings"),
    "PATCH /website/access must use Browser Root Website authority"
  );
  assert.ok(
    passwordRoute.includes("persistBrowserRootWebsiteSettings"),
    "POST /website/password must use Browser Root Website authority"
  );

  const packageSource = source("tool_scripts/package_oysterun_npm.mjs");
  assertIncludesAll(
    packageSource,
    [
      'copyDirRelative("host-service", "host-service", hostServiceFilter)',
      'if (/^test-.*\\.mjs$/.test(name)) return false;',
    ],
    "package inclusion contract"
  );
  assert.ok(
    npmDocsToInclude.includes("docs/routec/oysterun_operation_interface_spec.md"),
    "canonical npm manifest must include the P86 operation interface spec"
  );
  assert.ok(
    !packageSource.includes('relativePath.includes("/cli")'),
    "package filter must not exclude host-service/cli"
  );

  const specPath = join(
    repoRoot,
    "docs/routec/oysterun_operation_interface_spec.md"
  );
  assert.ok(existsSync(specPath), "P86 operation interface spec must exist");
  assert.ok(statSync(specPath).isFile(), "P86 operation spec must be a file");
  const spec = readFileSync(specPath, "utf-8");
  assertIncludesAll(
    spec,
    [
      "oysterun <module> <action>",
      "Existing setup, `show-qr`, and `service:*` commands remain supported",
      "Dangerous mutations require `--confirm`; `--dry-run`",
      "Telegram setup is per-session and defaults off.",
      "Critical Host/admin operations remain dashboard/admin APIs",
      "Mail send defaults to the Host owner recipient",
      "## P87 Product Skill Modules",
      "`oysterun-sessions` wraps `oysterun sessions ...`",
      "`oysterun-session-chat` wraps `oysterun chat ...`",
      "`oysterun-website` wraps `oysterun website ...`",
      "OysterunAgentStore references are external to this source tree",
      "oysterun telegram feature enable",
    ],
    "P86/P87 operation interface spec"
  );
}

function testP198UninstallCliSourceContract() {
  const cliSource = source("bin/oysterun.mjs");
  assertIncludesAll(
    cliSource,
    [
      '["service:uninstall", "uninstall"]',
      "function parseUninstallArgs",
      "case \"uninstall\":",
      "runUninstall(rest);",
      "--confirm DELETE",
      "config deletion requires --confirm DELETE exactly",
      "preflightCompleteUninstall",
      "executeCompleteUninstall",
      "Default Browse Root and agent folders are never deleted by this command",
      "oysterun uninstall --confirm DELETE",
    ],
    "P198 top-level oysterun uninstall CLI contract"
  );

  const serviceSource = source("tool_scripts/oysterun_release_service.sh");
  assertIncludesAll(
    serviceSource,
    [
      "tool_scripts/oysterun_release_service.sh uninstall",
      "uninstall)",
      "uninstall_oysterun_launch_agents.sh",
    ],
    "P198 release service uninstall dispatch"
  );

  assertIncludesAll(
    source("tool_scripts/package_oysterun_npm.mjs"),
    [
      '"service:uninstall": "tool_scripts/oysterun_release_service.sh uninstall"',
      'copyFileRelative("bin/oysterun.mjs")',
    ],
    "P198 generated npm package uninstall script contract"
  );
  assert.ok(
    npmRequiredToolScripts.includes("uninstall_oysterun_launch_agents.sh"),
    "canonical npm manifest must include the P198 uninstall helper"
  );

  const uninstallSource = source("tool_scripts/uninstall_oysterun_launch_agents.sh");
  assertIncludesAll(
    uninstallSource,
    [
      "Linux stack ${STACK_NAME} has no launchd LaunchAgent to uninstall.",
      "stop_stale_stack_host_state_holders \"during service uninstall\"",
      "rm -f \"${HOST_PID_FILE}\"",
      "clear_host_origin_file",
      "LaunchAgent already absent",
      "rm -f \"${local_plist_path}\" \"${HOST_PID_FILE}\"",
    ],
    "P198 idempotent macOS/Linux service cleanup contract"
  );

  const rootPackage = JSON.parse(source("package.json"));
  const hostPackage = JSON.parse(source("host-service/package.json"));
  assert.equal(
    rootPackage.scripts["service:uninstall"],
    "tool_scripts/oysterun_release_service.sh uninstall",
    "root package must expose service:uninstall"
  );
  assert.equal(
    hostPackage.scripts["service:uninstall"],
    "../tool_scripts/oysterun_release_service.sh uninstall",
    "host-service package must expose service:uninstall"
  );

  assertIncludesAll(
    source("docs/routec/host_setup.md"),
    [
      "oysterun uninstall --confirm DELETE",
      "must not delete the configured Default Browse Root or",
      "oysterun uninstall --confirm DELETE",
      "Linux has no launchd LaunchAgent",
    ],
    "P198 Host setup uninstall documentation"
  );
  assertIncludesAll(
    source("docs/routec/oysterun_operation_interface_spec.md"),
    [
      "oysterun uninstall [--confirm DELETE]",
      "preserves Host config unless the exact",
      "never deletes the Default Browse Root",
      "macOS removes launchd state; Linux reports",
    ],
    "P198 operation interface uninstall documentation"
  );
}

async function main() {
  const tempProfileDir = mkdtempSync(join(tmpdir(), "p86-cli-test-"));
  try {
    process.env.OYSTERUN_CLI_PROFILE_PATH = join(
      tempProfileDir,
      "profiles.json"
    );
    await testParserAndApiDispatch();
    await testConfirmDryRunAndRedaction();
    await testP107CurrentStatusAndRecentTailCliContract();
    await testRunProductCliStatusBackedUrlSmoke();
    await testChatSearchUsesMatrixBackedCurrentSessionMessages();
    await testChatMessagesAroundUsesExactMatrixContext();
    await testMailCommandRoutingAndCleanup();
    await testScopedRuntimeCapabilityAuthRouting();
    await testP003SkillConfigRefreshContracts();
    testSourceContracts();
    testP198UninstallCliSourceContract();
    console.log("P86 CLI boundary focused assertions PASS");
  } finally {
    delete process.env.OYSTERUN_CLI_PROFILE_PATH;
    rmSync(tempProfileDir, { recursive: true, force: true });
  }
}

await main();
