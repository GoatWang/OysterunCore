import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  ERROR_CODE_MESSAGES,
  GENERIC_USER_ERROR_MESSAGE,
  OYSTERUN_TRAFFIC_LIMIT_CODE,
  OYSTERUN_TRAFFIC_LIMIT_MESSAGE,
  formatHostActionError,
  translateHostErrorToUserMessage,
} from "./user-error-translation.mjs";
import { readAgentConfigLayers } from "./agent-config.mjs";
import {
  SCHEDULER_FAILURE_ALLOWED_CODES,
  redactSchedulerFailureReason,
} from "./scheduler-failure-mail.mjs";

const root = resolve(import.meta.dirname, "..");
const readSrc = (rel) => readFileSync(resolve(root, rel), "utf8");

test("P821 H1 + H36: core translator covers network errors, HTTP 5xx, 413 upload vs GET, P781 429, Browser Root, and H36 rules", () => {
  // Network errors (Tweak 1 = A)
  assert.equal(
    translateHostErrorToUserMessage(new Error("Failed to fetch")),
    "Couldn't reach the Host (Failed to fetch). Check your connection and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("fetch failed: Failed to fetch")),
    "Couldn't reach the Host (Failed to fetch). Check your connection and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Load failed")),
    "Couldn't reach the Host (Load failed). Check your connection and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("NetworkError when attempting to fetch resource.")),
    "Couldn't reach the Host (NetworkError). Check your connection and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("TypeError: connect ECONNREFUSED 127.0.0.1:8802")),
    "Couldn't reach the Host (ECONNREFUSED). Check your connection and try again."
  );
  for (const code of ["ETIMEDOUT", "ENOTFOUND", "ECONNRESET", "ERR_NETWORK"]) {
    assert.equal(
      translateHostErrorToUserMessage({ code, message: `socket ${code} 10.0.0.1:443` }),
      `Couldn't reach the Host (${code}). Check your connection and try again.`
    );
  }

  // Auth & standard HTTP
  assert.equal(translateHostErrorToUserMessage({ status: 401 }), "Sign in to continue.");
  assert.equal(
    translateHostErrorToUserMessage({ status: 401, data: { code: "dashboard_session_inactivity_expired" } }),
    "You were signed out after 30 days of inactivity. Sign in again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 401, data: { code: "dashboard_restart_recovery_expired" } }),
    "Your sign-in session expired after the Host restarted. Sign in again."
  );
  assert.equal(translateHostErrorToUserMessage({ status: 403 }), "You don't have permission to do that.");
  assert.equal(translateHostErrorToUserMessage({ status: 404 }), "That item could not be found.");

  // HTTP 413 upload vs GET vs download limit
  assert.equal(
    translateHostErrorToUserMessage({ httpStatus: 413 }, { isUpload: true }),
    "This file is too large to send."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 413, method: "GET", path: "/sessions/messages/search" }),
    GENERIC_USER_ERROR_MESSAGE
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 413 }, { isUpload: false }),
    GENERIC_USER_ERROR_MESSAGE
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 413, data: { code: "file_download_size_limit" } }),
    "This file exceeds the 50 MiB download limit. Choose a smaller file."
  );

  // HTTP 429 general vs P781 Relay 429
  assert.equal(
    translateHostErrorToUserMessage({ status: 429 }),
    "Too many requests right now. Wait a moment and try again."
  );
  const relay429 = Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), {
    status: 429,
    code: OYSTERUN_TRAFFIC_LIMIT_CODE,
    data: { error: OYSTERUN_TRAFFIC_LIMIT_MESSAGE, code: OYSTERUN_TRAFFIC_LIMIT_CODE },
  });
  assert.equal(translateHostErrorToUserMessage(relay429), OYSTERUN_TRAFFIC_LIMIT_MESSAGE);
  assert.equal(
    formatHostActionError("Couldn't send the attachment", relay429, { isUpload: true }),
    OYSTERUN_TRAFFIC_LIMIT_MESSAGE
  );

  // HTTP 5xx generic vs business 5xx
  assert.equal(
    translateHostErrorToUserMessage({ status: 500, data: { error: "Oysterun Host request failed." } }),
    "Host returned an error (HTTP 500). Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, nonJsonResponse: true, message: "non-JSON response" }),
    "Host returned an error (HTTP 502). Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 200, nonJsonResponse: true }),
    "The Host returned an unexpected response. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 500, data: { code: "machine_stats_unavailable" } }),
    "Machine stats aren't available right now."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, data: { error: "cloud_unreachable" } }),
    "Can't reach Oysterun Cloud right now. Try again in a moment."
  );

  // Structured code priority: unknown top-level code must not mask known nested error_code/reason
  assert.equal(
    translateHostErrorToUserMessage({
      code: "unknown_outer_code",
      data: { error_code: "browser_root_project_id_collision", error: "Browser Root project id is ambiguous: /Users/demo/x" },
    }),
    ERROR_CODE_MESSAGES.browser_root_project_id_collision
  );
  assert.equal(
    translateHostErrorToUserMessage({ data: { reason: "browser_root_project_invalid" } }),
    ERROR_CODE_MESSAGES.browser_root_project_invalid
  );
  assert.equal(
    translateHostErrorToUserMessage({ data: { error_code: "browser_root_project_not_found" } }),
    ERROR_CODE_MESSAGES.browser_root_project_not_found
  );

  // H36: host_storage_path_rejected + narrowed Codex app-server crash + preserved Claude catalog parse
  assert.equal(
    translateHostErrorToUserMessage({ code: "host_storage_path_rejected" }),
    "Host storage folder isn't accessible. Check ~/.oysterun permissions on this machine."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Codex app-server exited unexpectedly (code 1)")),
    "Codex app-server stopped unexpectedly. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Claude JSON-RPC catalog parse failed")),
    "Couldn't load the Claude model list. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("app-server control frame invalid")),
    GENERIC_USER_ERROR_MESSAGE
  );

  // Leak shielding: broken regexes fixed + SyntaxError + API paths + HTML + POSIX + SQLITE + APNs + AbortError
  const leaks = [
    new SyntaxError("Unexpected token '<', \"<!doctype \" is not valid JSON"),
    new Error("SyntaxError: Unexpected end of JSON input"),
    new Error("TypeError: Cannot read properties of null"),
    new Error("Backend returned routec_internal_failure"),
    new Error("Backend returned p203_bad_state"),
    new Error("/telegram/test-send?debug=1"),
    new Error("Request failed at /sessions/collection?view=running"),
    new Error("<!doctype html><html><body>502 Bad Gateway</body></html>"),
    new Error("EACCES: permission denied, open '/Users/alice/.oysterun/config.json'"),
    new Error("SQLITE_BUSY: database is locked"),
    new Error("Native APNs registration failed"),
    Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
    new Error("Browser handoff response missing launch_url."),
    new Error("ACP handshake timeout"),
  ];
  for (const leak of leaks) {
    assert.equal(translateHostErrorToUserMessage(leak), GENERIC_USER_ERROR_MESSAGE, String(leak));
  }
});

test("P821 Owner Placeholder-Filled Output Message Review Gate: zero punctuation/nesting/leak defects across all templates x scenarios", () => {
  const scenarios = [
    { name: "Failed to fetch", err: new Error("Failed to fetch") },
    { name: "Firefox NetworkError", err: new Error("NetworkError when attempting to fetch resource.") },
    { name: "ECONNREFUSED", err: new Error("connect ECONNREFUSED 127.0.0.1:8802") },
    { name: "HTTP 401", err: { status: 401 } },
    { name: "30-day inactivity", err: { status: 401, data: { code: "dashboard_session_inactivity_expired" } } },
    { name: "Restart expired", err: { status: 401, data: { code: "dashboard_restart_recovery_expired" } } },
    { name: "HTTP 403", err: { status: 403 } },
    { name: "HTTP 404", err: { status: 404 } },
    { name: "HTTP 413 upload", err: { status: 413 }, isUpload: true },
    { name: "HTTP 413 GET", err: { status: 413, method: "GET" }, isUpload: false },
    { name: "HTTP 429", err: { status: 429 } },
    {
      name: "P781 Relay 429",
      err: Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), {
        status: 429,
        code: OYSTERUN_TRAFFIC_LIMIT_CODE,
        data: { error: OYSTERUN_TRAFFIC_LIMIT_MESSAGE, code: OYSTERUN_TRAFFIC_LIMIT_CODE },
      }),
    },
    { name: "HTTP 500", err: { status: 500, data: { error: "Oysterun Host request failed." } } },
    { name: "HTTP 502 HTML", err: { status: 502, nonJsonResponse: true, message: "<html>502</html>" } },
    { name: "Generic", err: new Error("routec_unknown_error") },
    { name: "Search storage tautology", err: new Error("Matrix search storage read failed") },
  ];

  const templates = [
    { label: "Standalone", fn: (s) => translateHostErrorToUserMessage(s.err, { isUpload: s.isUpload }) },
    { label: "Sidebar Activity", fn: (s) => formatHostActionError("Couldn't update Session status", s.err, { isUpload: false }) },
    { label: "Attachment Send", fn: (s) => formatHostActionError("Couldn't send the attachment", s.err, { isUpload: s.isUpload ?? true }) },
    { label: "Terminal !ls", fn: (s) => formatHostActionError('Couldn\'t run "ls"', s.err, { isUpload: false }) },
    { label: "Cancel Message", fn: (s) => formatHostActionError("Couldn't cancel that message", s.err, { isUpload: false }) },
    { label: "Message Search", fn: (s) => formatHostActionError("Couldn't search messages right now", s.err, { isUpload: false }) },
    { label: "Open Website", fn: (s) => formatHostActionError("Couldn't open this website", s.err, { isUpload: false }) },
    { label: "Explorer Folder Session", fn: (s) => formatHostActionError("Couldn't open this folder's Session", s.err, { isUpload: false }) },
  ];

  for (const tpl of templates) {
    for (const s of scenarios) {
      const out = tpl.fn(s);
      assert.ok(out && out.trim().length > 0, `${tpl.label} x ${s.name} empty`);
      assert.equal(out.includes("(("), false, `${tpl.label} x ${s.name}: double parens in "${out}"`);
      assert.equal(out.includes(".."), false, `${tpl.label} x ${s.name}: double dot in "${out}"`);
      assert.equal(out.includes(".)."), false, `${tpl.label} x ${s.name}: .). in "${out}"`);
      assert.equal(out.includes("()"), false, `${tpl.label} x ${s.name}: empty parens in "${out}"`);
      assert.equal((out.match(/Try again\./g) || []).length <= 1, true, `${tpl.label} x ${s.name}: duplicate Try again in "${out}"`);
      assert.doesNotMatch(out, /\b(?:Route C|Matrix|SQLite|launch_url|Browser handoff|Native APNs|SyntaxError)\b/i, `${tpl.label} x ${s.name}: leak in "${out}"`);
      assert.doesNotMatch(out, /<html|<!doctype/i, `${tpl.label} x ${s.name}: HTML leak in "${out}"`);
      if (s.name === "P781 Relay 429") {
        assert.equal(out, OYSTERUN_TRAFFIC_LIMIT_MESSAGE, `${tpl.label} must preserve P781 verbatim`);
      }
      if (s.name === "HTTP 413 GET") {
        assert.equal(out.includes("too large to send"), false, `${tpl.label} GET 413 must not claim file too large`);
      }
    }
  }
  // Tautology check on Search
  assert.equal(
    formatHostActionError("Couldn't search messages right now", new Error("Matrix search storage read failed"), { isUpload: false }),
    "Couldn't search messages right now. Try again."
  );
});

test("P821 H37: Telegram Test Send and Voice upstream status translations match Tweak 2 = A", () => {
  assert.equal(
    translateHostErrorToUserMessage({ status: 400, data: { code: "telegram_bot_token_invalid", telegram_status: 401 } }),
    "Telegram rejected the Bot Token. Check your Bot Token and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 400, data: { code: "telegram_chat_delivery_failed", telegram_status: 400 } }),
    "Telegram couldn't deliver to that User/Chat ID. Start a chat with your bot and check the ID."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 429, data: { code: "telegram_rate_limited", telegram_status: 429 } }),
    "Telegram rate-limited this bot. Wait a moment and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, data: { code: "telegram_upstream_error", telegram_status: 503 } }),
    "Telegram returned a server error (HTTP 503). Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, data: { code: "telegram_unreachable", telegram_status: null } }),
    "Couldn't reach Telegram right now. Try again."
  );
  // Voice upstream 429 & 5xx (direct + 409 nested receipt replay)
  assert.equal(
    translateHostErrorToUserMessage({ status: 429, data: { code: "voice_input_rate_limited", provider_status: 429 } }),
    "Too many requests right now. Wait a moment and try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, data: { code: "voice_input_upstream_error", provider_status: 503 } }),
    "Voice transcription service returned a server error (HTTP 503). Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 409, data: { result: { provider_status: 502, error: "upstream error" } } }),
    "Voice transcription service returned a server error (HTTP 502). Try again."
  );
});

test("P821 H38: agent-config.mjs classifies missing, non-directory, unreadable, and corrupt shared/local JSON without absolute path leaks", () => {
  const dir = mkdtempSync(join(tmpdir(), "p821-h38-"));
  const unreadableConfigDir = join(dir, "unreadable-cfg");
  const unreadableConfigFile = join(unreadableConfigDir, ".oysterun", "config.json");
  try {
    // 1. Missing folder -> agent_folder_missing (400)
    const missing = join(dir, "does-not-exist");
    assert.throws(
      () => readAgentConfigLayers(missing),
      (err) => err.code === "agent_folder_missing" && err.httpStatus === 400 && !err.message.includes(dir)
    );

    // 2. Regular file -> agent_folder_not_directory (400)
    const fileTarget = join(dir, "plain-file.txt");
    writeFileSync(fileTarget, "hello");
    assert.throws(
      () => readAgentConfigLayers(fileTarget),
      (err) => err.code === "agent_folder_not_directory" && err.httpStatus === 400 && !err.message.includes(dir)
    );

    // 3. Corrupt shared .oysterun/config.json -> agent_config_invalid (400, relative path only)
    const badSharedDir = join(dir, "bad-shared");
    mkdirSync(join(badSharedDir, ".oysterun"), { recursive: true });
    writeFileSync(join(badSharedDir, ".oysterun", "config.json"), "{ invalid json");
    assert.throws(
      () => readAgentConfigLayers(badSharedDir),
      (err) =>
        err.code === "agent_config_invalid" &&
        err.httpStatus === 400 &&
        err.relativePath === ".oysterun/config.json" &&
        err.message.includes(".oysterun/config.json") &&
        !err.message.includes(badSharedDir)
    );

    // 4. Corrupt local .oysterun/local.json -> agent_local_config_invalid (400, relative path only)
    const badLocalDir = join(dir, "bad-local");
    mkdirSync(join(badLocalDir, ".oysterun"), { recursive: true });
    writeFileSync(join(badLocalDir, ".oysterun", "config.json"), "{}");
    writeFileSync(join(badLocalDir, ".oysterun", "local.json"), "[]");
    assert.throws(
      () => readAgentConfigLayers(badLocalDir),
      (err) =>
        err.code === "agent_local_config_invalid" &&
        err.httpStatus === 400 &&
        err.relativePath === ".oysterun/local.json" &&
        err.message.includes(".oysterun/local.json") &&
        !err.message.includes(badLocalDir)
    );

    // 5. Unreadable .oysterun/config.json -> agent_config_unreadable (403, not swallowed by existsSync)
    mkdirSync(join(unreadableConfigDir, ".oysterun"), { recursive: true });
    writeFileSync(unreadableConfigFile, "{}");
    chmodSync(unreadableConfigFile, 0o000);
    if (process.getuid?.() !== 0) {
      assert.throws(
        () => readAgentConfigLayers(unreadableConfigDir),
        (err) =>
          err.code === "agent_config_unreadable" &&
          err.httpStatus === 403 &&
          !err.message.includes(unreadableConfigDir)
      );
    }
  } finally {
    try { chmodSync(unreadableConfigFile, 0o644); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P821 H39 (Owner Q3 = A): Scheduler failure mail redacts all secrets before path redaction and whitelists only known codes", () => {
  // Known Scheduler codes preserved
  assert.equal(SCHEDULER_FAILURE_ALLOWED_CODES.has("scheduler_provider_not_installed"), true);
  assert.equal(redactSchedulerFailureReason("scheduler_provider_not_installed"), "scheduler_provider_not_installed");
  assert.equal(redactSchedulerFailureReason("scheduler_provider_run_timed_out"), "scheduler_provider_run_timed_out");
  assert.equal(redactSchedulerFailureReason("scheduler_direct_provider_run_failed"), "scheduler_direct_provider_run_failed");
  assert.equal(redactSchedulerFailureReason("scheduler_acp_transient_run_failed"), "scheduler_acp_transient_run_failed");

  // Credential context ALWAYS beats whitelist
  assert.equal(redactSchedulerFailureReason("token=scheduler_provider_not_installed"), "token [redacted]");

  // Unlisted 32+ char snake_case is NOT whitelisted by shape (Q3 = A)
  assert.equal(redactSchedulerFailureReason("custom_unlisted_secret_identifier_value"), "[redacted]");

  // All 5 redaction gaps closed (URL creds, Auth Bearer/Basic, underscore/hyphen prefixes, padded/slash Base64)
  assert.equal(redactSchedulerFailureReason("Authorization: Bearer abc"), "Authorization: Bearer [redacted]");
  assert.equal(redactSchedulerFailureReason("Authorization: Basic xyz"), "Authorization: Basic [redacted]");
  assert.equal(redactSchedulerFailureReason('token: "abc def"'), "token [redacted]");
  assert.equal(redactSchedulerFailureReason("API Key: mysecret"), "API Key [redacted]");
  assert.doesNotMatch(redactSchedulerFailureReason("https://alice:superpass@host.example/x"), /alice|superpass/);
  assert.equal(redactSchedulerFailureReason("https://alice:superpass@host.example"), "https://[redacted]@host.example");
  for (const key of ["sk-12345678", "sk_live_abc", "rk_test_123", "pk_live_999", "github_pat_abc", "ghp_xyz123", "glpat-abc", "glpat_abc", "xoxb-123", "xoxp_456"]) {
    assert.equal(redactSchedulerFailureReason(`failed with ${key}`), "failed with [redacted]", key);
  }
  // Padded 32-char Base64 & Base64 containing '/' (must NOT be shredded by '/' path rule before secret redaction)
  assert.equal(redactSchedulerFailureReason("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="), "[redacted]");
  assert.equal(redactSchedulerFailureReason("AAAAAAAAAA/BBBBBBBBB/CCCCCCCCCC="), "[redacted]");
  // Real filesystem paths still redacted to [path]
  assert.equal(redactSchedulerFailureReason("read /Users/demo/project/config.json failed"), "read [path] failed");
});

test("P821 structural contracts: H12, H15, H17, H26, H37, and M1 strictly untouched", () => {
  // M1 MUST remain untouched
  const m1 = readSrc("dev/client/web-chat/src/oysterun/OysterunTelegramListenerReminder.tsx");
  assert.match(m1, /@\.agents\/skills\/Oysterun\/modules\/oysterun-sessions\/SKILL\.md/);

  // H12: Message.tsx removed scroll-remount useEffect; RoomTimeline separates accepted cancel from transcript commit
  const messageSrc = readSrc("dev/client/web-chat/src/app/features/room/message/Message.tsx");
  assert.doesNotMatch(messageSrc, /oysterunCancelControl\?\.status === 'error'/);
  const timelineSrc = readSrc("dev/client/web-chat/src/app/features/room/RoomTimeline.tsx");
  assert.match(timelineSrc, /isOysterunCancelExplicitlyUncancelable\(err\)/);
  assert.match(timelineSrc, /showOysterunShellNotice\(userMessage, \{ error: true \}\)/);

  // H15: zero "Waiting for Matrix outcome." and zero raw <strong>{semanticType}</strong>
  const semanticSrc = readSrc("dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx");
  assert.doesNotMatch(semanticSrc, /Waiting for Matrix outcome\./);
  assert.match(semanticSrc, /Waiting for confirmation\.\.\./);
  assert.doesNotMatch(semanticSrc, /<strong>\{semanticType\}<\/strong>/);

  // H17: both loops stopped with isError + Q5=A conditional bottom Retry button
  const searchSrc = readSrc("dev/client/web-chat/src/oysterun/surfaces/search/OysterunMessageSearch.tsx");
  assert.match(searchSrc, /active\.hasNextPage && active\.isError && !active\.isFetchingNextPage/);
  assert.match(searchSrc, /data-oysterun-search-load-more-retry="true"/);

  // H26: zero user-facing /sites/<agent_id>/, Browser handoff, or launch_url leaks
  const browserSrc = readSrc("dev/client/web-chat/src/oysterun/surfaces/standalone/BrowserSurface.tsx");
  const popupSrc = readSrc("dev/client/web-chat/src/app/features/room/routeCWebsitePopup.ts");
  assert.doesNotMatch(browserSrc, /Only \/sites\/<agent_id>\/|available \/sites website/);
  assert.doesNotMatch(popupSrc, /Browser handoff/);

  // H37: ProfileSurface uses oysterunHostPageErrorText
  const profileSrc = readSrc("dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx");
  assert.match(profileSrc, /setError\(oysterunHostPageErrorText\(cause\)\)/);
});

test("P821 Owner Mandatory Placeholder-Filled Output Message Review Gate (15 scenarios x all P821 templates)", () => {
  const scenarios = [
    { id: "disconnect_fetch", err: new TypeError("Failed to fetch") },
    { id: "disconnect_firefox", err: new TypeError("NetworkError when attempting to fetch resource.") },
    { id: "disconnect_econnrefused", err: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8802"), { code: "ECONNREFUSED" }) },
    { id: "http_401", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error: "Authentication required" } }) },
    { id: "inactivity_30d", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error_code: "dashboard_session_inactivity_expired" } }) },
    { id: "restart_expired", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error_code: "dashboard_restart_recovery_expired" } }) },
    { id: "http_403", err: Object.assign(new Error("Route C Host request failed 403"), { status: 403, data: { error_code: "M_FORBIDDEN" } }) },
    { id: "http_404", err: Object.assign(new Error("Route C Host request failed 404"), { status: 404, data: { error: "Not found" } }) },
    { id: "http_413_upload", err: Object.assign(new Error("Route C Host request failed 413"), { status: 413, method: "POST", path: "/session/voice-input/transcribe", data: {} }) },
    { id: "http_413_get", err: Object.assign(new Error("Route C Host request failed 413"), { status: 413, method: "GET", path: "/sessions/decoration", data: {} }) },
    { id: "http_429", err: Object.assign(new Error("Route C Host request failed 429"), { status: 429, data: {} }) },
    { id: "p781_relay_429", err: Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), { status: 429, data: { error_code: OYSTERUN_TRAFFIC_LIMIT_CODE } }) },
    { id: "http_500", err: Object.assign(new Error("Route C Host request failed 500"), { status: 500, data: { error: "Oysterun Host request failed." } }) },
    { id: "http_502_html", err: Object.assign(new Error("<html><body>502 Bad Gateway</body></html>"), { status: 502, nonJsonResponse: true, data: {} }) },
    { id: "generic_error", err: new Error("some_internal_unmapped_code") },
  ];

  const templates = [
    { name: "standalone", render: (err) => translateHostErrorToUserMessage(err) },
    { name: "sidebar_activity", render: (err) => formatHostActionError("Couldn't update Session status", err, { isUpload: false }) },
    { name: "mark_unread", render: (err) => formatHostActionError("Couldn't mark Session as unread", err, { isUpload: false }) },
    { name: "attachment_send", render: (err) => formatHostActionError("Couldn't send the attachment", err, { isUpload: true }) },
    { name: "terminal_cmd", render: (err) => formatHostActionError('Couldn\'t run "!ls"', err, { isUpload: false }) },
    { name: "cancel_msg_retryable", render: (err) => formatHostActionError("Couldn't cancel that message", err, { isUpload: false, retryable: true }) },
    { name: "cancel_msg_nonretryable", render: (err) => formatHostActionError("Couldn't cancel that message", err, { isUpload: false, retryable: false }) },
    { name: "search_msgs", render: (err) => formatHostActionError("Couldn't search messages right now", err, { isUpload: false }) },
    { name: "open_website", render: (err) => formatHostActionError("Couldn't open this website", err, { isUpload: false }) },
    { name: "folder_session", render: (err) => formatHostActionError("Couldn't open this folder's Session", err, { isUpload: false }) },
    { name: "recent_tags", render: (err) => formatHostActionError("Couldn't load recent tags", err, { isUpload: false }) },
    {
      name: "mail_bulk",
      render: (err) => {
        const first = translateHostErrorToUserMessage(err, { fallback: "Could not update Mail item." });
        return first === OYSTERUN_TRAFFIC_LIMIT_MESSAGE ? first : `Could not update 1 of 3 Mail items: ${first}`;
      },
    },
  ];

  for (const scenario of scenarios) {
    for (const tpl of templates) {
      // Skip nonsensical pairing of GET 413 into explicitly upload-flagged template (always POST upload)
      const isExplicitUploadTpl = tpl.name === "attachment_send";
      const out = tpl.render(scenario.err);
      assert.ok(out.length > 0, `${tpl.name}/${scenario.id} non-empty`);
      assert.doesNotMatch(out, /\(\(|\)\)|\.\.|\.\)\.|\(\)/, `${tpl.name}/${scenario.id} bad punctuation: ${out}`);
      assert.doesNotMatch(out, /\b(?:and|or|to|with)\.?$/i, `${tpl.name}/${scenario.id} dangling trailing word: ${out}`);
      assert.ok((out.match(/try again\./gi) || []).length <= 1, `${tpl.name}/${scenario.id} duplicate Try again.: ${out}`);
      assert.doesNotMatch(
        out,
        /Route C|Matrix|SQLite|<html>|TypeError:|SyntaxError:|some_internal_unmapped_code|\/sessions\/|127\.0\.0\.1/,
        `${tpl.name}/${scenario.id} leaked internal detail: ${out}`
      );
      if (scenario.id === "p781_relay_429") {
        assert.equal(out, OYSTERUN_TRAFFIC_LIMIT_MESSAGE, `${tpl.name}/${scenario.id} must stay verbatim`);
      }
      if (scenario.id === "http_413_get" && !isExplicitUploadTpl) {
        assert.doesNotMatch(out, /too large to send/i, `${tpl.name}/${scenario.id} GET 413 mislabeled as upload: ${out}`);
      }
      if (scenario.id === "http_413_upload" && (tpl.name === "standalone" || isExplicitUploadTpl)) {
        assert.match(out, /too large to send/i, `${tpl.name}/${scenario.id} upload 413 should explain file size: ${out}`);
      }
    }
  }
});
