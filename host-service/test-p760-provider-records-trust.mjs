// P760 (Owner decision A, 2026-12-05): the provider records folder trust itself. Oysterun
// passes Claude's workspaceTrust start option, lets a writable Codex thread record trust,
// carries trust in a read-only Codex thread's config, and never writes ~/.claude.json or
// ~/.codex/config.toml (no backups, no locks). A missing record after start is a warning.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p760-")));
const configDir = join(root, "config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "config.debug.json"), "{}\n");
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(root, "artifacts");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

const trust = await import("./provider-trust.mjs");
const { ClaudeCodeSession } = await import("./adapters/claude-code-adapter.mjs");
const { CodexAppServerAdapter } = await import("./adapters/codex-app-server-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { readyUserLoginShellPath } = await import("./user-login-shell-path-test-support.mjs");

let counter = 0;
function folder(label, { repo = false } = {}) {
  const dir = join(root, `${label}-${++counter}`);
  mkdirSync(join(dir, "sub"), { recursive: true });
  if (repo) mkdirSync(join(dir, ".git"));
  return dir;
}

test("Claude: the session start carries workspaceTrust for the folder, or its repository root", () => {
  const plain = folder("plain");
  const repo = folder("repo", { repo: true });
  const spawned = [];
  for (const cwd of [plain, join(repo, "sub")]) {
    const session = new ClaudeCodeSession({
      sessionId: `p760-${counter}`, cwd,
      runnerResolution: { runner_path: "/pkg/claude-agent-acp", runner_source: "managed_host_dependency" },
      claudeCliResolution: { resolved_command: "/user/bin/claude" },
      spawnFn: () => { spawned.push(cwd); throw new Error("stop after spawn"); },
    });
    assert.equal(session.providerTrustRequest, "provider_records");
    const options = session.buildSessionParams()._meta.claudeCode.options;
    assert.deepEqual(options.workspaceTrust, { accepted: true, directory: cwd === plain ? plain : repo });
    assert.deepEqual(options.extraArgs, { chrome: null }, "existing options kept");
  }
  assert.equal(spawned.length, 2);
});

test("Codex: a read-only thread carries trust in its config; a writable thread lets Codex record it", () => {
  const repo = folder("codex-repo", { repo: true });
  const cwd = join(repo, "sub");
  const sessionFor = (sandboxMode, native) => {
    const proc = new EventEmitter();
    proc.stdin = { writable: true, write() {} };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    const adapter = new CodexAppServerAdapter({ spawnFn: () => proc, getConfiguredCommand: () => "/user/bin/codex" });
    return adapter.startSession({ sessionId: `p760-codex-${++counter}`, cwd, sandboxMode, native, approvalPolicy: "never" });
  };
  const readOnly = sessionFor("read-only");
  assert.equal(readOnly.providerTrustRequest, "thread_config");
  assert.deepEqual(readOnly.buildThreadStartParams().config.projects, {
    [cwd]: { trust_level: "trusted" },
    [repo]: { trust_level: "trusted" },
  });
  assert.deepEqual(readOnly.buildThreadResumeParams("t1").config.projects, readOnly.buildThreadStartParams().config.projects);
  for (const writable of ["workspace-write", "danger-full-access"]) {
    const session = sessionFor(writable);
    assert.equal(session.providerTrustRequest, "provider_records");
    assert.equal(session.buildThreadStartParams().config.projects, undefined, `${writable}: Codex records trust itself`);
  }
  const withOverrides = sessionFor("read-only", { args: [], configOverrides: { projects: { "/other": { trust_level: "untrusted" } } }, commands: [], profile: null });
  assert.equal(withOverrides.buildThreadStartParams().config.projects["/other"].trust_level, "untrusted", "user overrides kept");
});

test("Oysterun writes no provider file: the module has no write, backup or lock", () => {
  const source = readFileSync(new URL("./provider-trust.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /writeFileSync|renameSync|copyFileSync|openSync|rmSync|oysterun-backup|\.lock/);
  assert.equal(typeof trust.ensureProviderTrustedAgentRoot, "undefined");
});

test("the read-only status follows the provider's own records (exact folder, parent folder, missing, unreadable)", () => {
  const home = folder("home");
  const cwd = folder("agent");
  const env = { HOME: home, CODEX_HOME: join(home, ".codex") };
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "claude", cwd, env }).reason, "config_missing");
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "claude", cwd, env }).reason, "exact_agent_root_trusted");
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }));
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "claude", cwd, env }).reason, "parent_folder_trusted");
  writeFileSync(join(home, ".claude.json"), "{not json");
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "claude", cwd, env }).status, "status_unreadable");
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "config.toml"), `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`);
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "codex", cwd, env }).status, "trusted");
  assert.equal(trust.getProviderTrustedFolderStatus({ provider: "xai", cwd, env }).reason, "provider_trust_unsupported_noop");
});

test("after start: a record the provider did not make is a warning; read-only Codex expects none", () => {
  const home = folder("home-check");
  const cwd = folder("agent-check");
  const env = { HOME: home, CODEX_HOME: join(home, ".codex") };
  const claude = trust.checkProviderTrustAfterStart({ provider: "claude", cwd, env, request: "provider_records" });
  assert.equal(claude.reason, "provider_did_not_record_trust");
  assert.match(claude.warning, /Claude Code did not record trust for this folder/);
  const codexReadOnly = trust.checkProviderTrustAfterStart({ provider: "codex", cwd, env, request: "thread_config" });
  assert.equal(codexReadOnly.warning, null);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
  assert.equal(trust.checkProviderTrustAfterStart({ provider: "claude", cwd, env, request: "provider_records" }).warning, null);
  assert.deepEqual(readdirSync(home).sort(), [".claude.json", "sub"], "nothing else written in the provider's home");
});

class FakeSession extends EventEmitter {
  constructor(options, provider, request) {
    super();
    Object.assign(this, { id: options.sessionId, provider, cwd: options.cwd, agentId: options.agentId, alive: true, _ready: false,
      capabilities: { interactiveSession: true, resume: true }, resumeSessionId: null, providerResumeId: null,
      providerTrustRequest: request });
  }
}

// P760: a provider notice becomes a chat row of the message being delivered (Route C semantic bridge).
function deliverMessage(manager, sessionId, id) {
  const session = manager.getSession(sessionId);
  const delivery = { host_session_id: sessionId, matrix_room_id: "!p760:room", source_user_event_id: `$${id}`, provider_id: session.provider };
  (session._outbox ||= []).push({ id, state: "delivering", routeCMatrixDelivery: delivery });
  session._activeOutboxMessageId = id;
  return delivery;
}

function assertChatRow(notice, text, messageId) {
  assert.equal(notice.semantic_type, "session_lifecycle");
  assert.equal(notice.semantic_body, text);
  assert.equal(notice.body, text);
  assert.equal(notice.routec_matrix_delivery.outbox_message_id, messageId);
  assert.equal(notice.routec_matrix_delivery.source_user_event_id, `$${messageId}`);
  assert.equal(notice.routec_matrix_delivery.semantic_type, "session_lifecycle");
}

test("a Session whose provider did not record trust shows a notice once; no file is written", async () => {
  const home = folder("home-session");
  const cwd = folder("agent-session");
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    let created;
    const adapter = {
      providerId: "claude", capabilities: { interactiveSession: true, resume: true }, supportsResume: () => true,
      startSession(options) { created = new FakeSession(options, "claude", "provider_records"); return created; },
      sendMessage() {}, stopSession(s) { s.alive = false; }, interruptSession() {}, killSession(s) { s.alive = false; },
    };
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 19760, claude_command: process.execPath, provider_command_intent: { claude: "manual" } }));
    const manager = new SessionManager({ adapter, userLoginShellPath: readyUserLoginShellPath() });
    const notices = [];
    manager.on("runtimeEvent", (_agent, event) => { if (event.type === "session.notice") notices.push(event); });
    manager.start({ agentId: "p760", cwd, provider: "claude", sessionId: "p760-session", permissionMode: "plan" });
    created.emit("event", { type: "session.ready", provider: "claude", session_id: "p760-session", cwd });
    created.emit("event", { type: "session.ready", provider: "claude", session_id: "p760-session", cwd });
    assert.equal(notices.filter((n) => n.subtype === "provider_trust.not_recorded").length, 0, "no message in delivery yet");
    deliverMessage(manager, "p760-session", "m1");
    created.emit("event", { type: "session.notice", provider: "claude", subtype: "turn.started", payload: {} });
    created.emit("event", { type: "session.notice", provider: "claude", subtype: "turn.started", payload: {} });
    const trustNotices = notices.filter((n) => n.subtype === "provider_trust.not_recorded");
    assert.equal(trustNotices.length, 1);
    assert.match(trustNotices[0].error, /Claude Code did not record trust/);
    assertChatRow(trustNotices[0], manager.getSession("p760-session").providerTrustedFolder.warning, "m1");
    assert.equal(manager.getSession("p760-session").providerTrustedFolder.reason, "provider_did_not_record_trust");
    assert.equal(existsSync(join(home, ".claude.json")), false, "Oysterun wrote nothing");
    assert.deepEqual(readdirSync(home), ["sub"]);
  } finally {
    process.env.HOME = previousHome;
  }
});

test("Codex: the check waits for the ready that carries a started thread", async () => {
  const home = folder("home-codex");
  const cwd = folder("agent-codex");
  const previous = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = home;
  process.env.CODEX_HOME = join(home, ".codex");
  try {
    let created;
    const codexAdapter = {
      providerId: "codex", capabilities: { interactiveSession: true, resume: true }, supportsResume: () => true,
      getResumeIdentityKind: () => "provider_metadata",
      startSession(options) { created = new FakeSession(options, "codex", "provider_records"); return created; },
      sendMessage() {}, stopSession(s) { s.alive = false; }, interruptSession() {}, killSession(s) { s.alive = false; },
    };
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 19760, codex_command: process.execPath, provider_command_intent: { codex: "manual" } }));
    const manager = new SessionManager({ codexAdapter, userLoginShellPath: readyUserLoginShellPath() });
    manager.start({ agentId: "p760", cwd, provider: "codex", sessionId: "p760-codex-session", approvalPolicy: "never", sandboxMode: "danger-full-access" });
    created.emit("event", { type: "session.ready", provider: "codex", session_id: "p760-codex-session", thread_id: null });
    assert.equal(manager.getSession("p760-codex-session").providerTrustedFolder, null, "no check before the thread starts");
    // Codex records trust itself when the thread starts.
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`);
    created.emit("event", { type: "session.ready", provider: "codex", session_id: "p760-codex-session", thread_id: "t-1" });
    const checked = manager.getSession("p760-codex-session").providerTrustedFolder;
    assert.equal(checked.status, "trusted");
    assert.equal(checked.warning, null);
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

// P760 Owner decision B (2026-12-06): "use bypass_hook_trust: true when use select by pass all permission".
test("Codex: only a bypass-all thread asks Codex to run project hooks without its per-hook approval", () => {
  const cwd = folder("codex-hooks", { repo: true });
  const sessionFor = (sandboxMode, approvalPolicy, native) => {
    const proc = new EventEmitter();
    proc.stdin = { writable: true, write() {} };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    const adapter = new CodexAppServerAdapter({ spawnFn: () => proc, getConfiguredCommand: () => "/user/bin/codex" });
    return adapter.startSession({ sessionId: `p760-hooks-${++counter}`, cwd, sandboxMode, approvalPolicy, native });
  };
  const bypassAll = sessionFor("danger-full-access", "never");
  assert.equal(bypassAll.buildThreadStartParams().config.bypass_hook_trust, true);
  assert.equal(bypassAll.buildThreadResumeParams("t1").config.bypass_hook_trust, true, "a resumed thread carries it");
  for (const [sandbox, approval] of [["read-only", "never"], ["workspace-write", "never"], ["danger-full-access", "on-request"], ["read-only", "on-request"]]) {
    const session = sessionFor(sandbox, approval);
    assert.equal(Object.hasOwn(session.buildThreadStartParams().config, "bypass_hook_trust"), false, `${sandbox} + ${approval}`);
  }
  const overridden = sessionFor("danger-full-access", "never", { args: [], configOverrides: { bypass_hook_trust: false }, commands: [], profile: null });
  assert.equal(overridden.buildThreadStartParams().config.bypass_hook_trust, false, "the user's own setting wins");
  assert.throws(() => sessionFor("danger-full-access", "untrusted"), /Unsupported Codex approval policy/);
});

test("Codex: a bypass_hook_trust in the user's own Codex config wins; an unreadable config adds nothing", () => {
  const cwd = folder("codex-user-config", { repo: true });
  const sessionWithConfig = (toml) => {
    const codexHome = folder("codex-home");
    if (toml !== null) writeFileSync(join(codexHome, "config.toml"), toml);
    const proc = new EventEmitter();
    proc.stdin = { writable: true, write() {} };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    const adapter = new CodexAppServerAdapter({ spawnFn: () => proc, getConfiguredCommand: () => "/user/bin/codex" });
    return adapter.startSession({ sessionId: `p760-user-${++counter}`, cwd, sandboxMode: "danger-full-access", approvalPolicy: "never",
      runtimeEnv: { CODEX_HOME: codexHome } });
  };
  const config = (toml) => sessionWithConfig(toml).buildThreadStartParams().config;
  assert.equal(Object.hasOwn(config("bypass_hook_trust = false\n"), "bypass_hook_trust"), false, "user false: not added");
  assert.equal(config("bypass_hook_trust = true # mine\n").bypass_hook_trust, true, "user true: stays true");
  assert.equal(config(null).bypass_hook_trust, true, "absent (no file): added for bypass-all");
  assert.equal(config('model = "x"\n[projects."/a"]\nbypass_hook_trust = false\n').bypass_hook_trust, true, "a key inside a table is not the user's setting");
  const warnings = [];
  const original = console.warn;
  console.warn = (message) => warnings.push(message);
  try {
    assert.equal(Object.hasOwn(config("bypass_hook_trust = maybe\n"), "bypass_hook_trust"), false, "unreadable value: fail safe");
  } finally {
    console.warn = original;
  }
  assert.match(warnings.join("\n"), /bypass_hook_trust not added: the user's Codex config could not be read/);
});

// P863 (superseding P760 in-chat display): Codex's --dangerously-bypass-hook-trust configWarning
// stays in Host logs only (deduplicated once per thread start/resume) and emits 0 chat notices.
const BYPASS_WARNING = "`--dangerously-bypass-hook-trust` is enabled. Enabled hooks may run without review for this invocation.";

test("Codex: configWarning (including --dangerously-bypass-hook-trust) logs once per thread start/resume and emits 0 chat notices", async () => {
  const proc = new EventEmitter();
  proc.stdin = { writable: true, write() {} };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  const adapter = new CodexAppServerAdapter({ spawnFn: () => proc, getConfiguredCommand: () => "/user/bin/codex" });
  const session = adapter.startSession({ sessionId: `p863-warn-${++counter}`, cwd: folder("codex-warn"), sandboxMode: "danger-full-access", approvalPolicy: "never" });
  const events = [];
  session.on("event", (event) => events.push(event));
  const logged = [];
  const original = console.warn;
  console.warn = (message) => logged.push(String(message));
  try {
    const startup = "Project-local config, hooks, and exec policies are disabled in this folder until the project is trusted.";
    session.handleNotification("configWarning", { summary: startup, details: null });
    assert.deepEqual(events, [], "before the first thread request: Host log only");
    void session.ensureThreadStarted().catch(() => {});
    session.handleNotification("configWarning", { summary: BYPASS_WARNING, details: null, path: null, range: null, severity: "x", future: { a: 1 } });
    session.handleNotification("configWarning", { summary: BYPASS_WARNING });
    const ignored = "Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.";
    session.handleNotification("configWarning", { summary: ignored, details: "  session-flags: `tools.view_image` is ignored." });
    session.handleNotification("configWarning", { summary: ignored, details: "  session-flags: `tools.view_image` is ignored." });
    session.handleNotification("configWarning", { details: "Only details." });
    session.handleNotification("configWarning", null);
    assert.deepEqual(events, [], "no configWarning (including hook-bypass) is emitted as a chat notice");
    assert.equal(events.filter((event) => event.type === "session.notice").length, 0);
    assert.equal(events.filter((event) => event.subtype === "provider.config_warning").length, 0);
    assert.equal(events.filter((event) => event.subtype === "configWarning").length, 0);
    // Next thread start/resume resets deduplication so Host logs record it once again, still with 0 chat events.
    void session.ensureThreadStarted().catch(() => {});
    session.handleNotification("configWarning", { summary: BYPASS_WARNING });
    session.handleNotification("configWarning", { summary: BYPASS_WARNING });
    assert.deepEqual(events, [], "next thread start/resume still emits 0 chat notices");
    assert.deepEqual(logged.filter((line) => line.startsWith("[codex] config warning: ")), [
      `[codex] config warning: ${startup}`,
      `[codex] config warning: ${BYPASS_WARNING}`,
      `[codex] config warning: ${ignored} session-flags: \`tools.view_image\` is ignored.`,
      "[codex] config warning: Only details.",
      `[codex] config warning: ${BYPASS_WARNING}`,
    ]);
  } finally {
    console.warn = original;
  }
});

test("Codex: SessionManager emits 0 chat notices for bypass-hook-trust configWarning while preserving runtime errors", async () => {
  const cwd = folder("agent-codex-warn");
  const proc = new EventEmitter();
  proc.stdin = { writable: true, write() {} };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  let created;
  const realAdapter = new CodexAppServerAdapter({ spawnFn: () => proc, getConfiguredCommand: () => "/user/bin/codex" });
  const codexAdapter = {
    providerId: "codex",
    capabilities: realAdapter.capabilities,
    supportsResume: () => true,
    getResumeIdentityKind: () => "provider_metadata",
    startSession(options) {
      created = realAdapter.startSession(options);
      return created;
    },
    sendMessage() {},
    stopSession(s) { s.alive = false; },
    interruptSession() {},
    killSession(s) { s.alive = false; },
  };
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 19760, codex_command: process.execPath, provider_command_intent: { codex: "manual" } }));
  const manager = new SessionManager({ codexAdapter, userLoginShellPath: readyUserLoginShellPath() });
  const received = [];
  manager.on("runtimeEvent", (_agent, event) => { received.push(event); });
  manager.start({ agentId: "p863", cwd, provider: "codex", sessionId: "p863-codex-warn", approvalPolicy: "never", sandboxMode: "danger-full-access" });
  const logged = [];
  const original = console.warn;
  console.warn = (message) => logged.push(String(message));
  try {
    assert.equal(created.buildThreadStartParams().config.bypass_hook_trust, true);
    void created.ensureThreadStarted().catch(() => {});
    // Warning before delivery and during active delivery must produce 0 chat notices.
    created.handleNotification("configWarning", { summary: BYPASS_WARNING, details: null });
    deliverMessage(manager, "p863-codex-warn", "m1");
    created.emit("event", { type: "session.notice", provider: "codex", subtype: "turn.started", payload: {} });
    void created.ensureThreadStarted().catch(() => {});
    created.handleNotification("configWarning", { summary: BYPASS_WARNING, details: null });
    assert.equal(
      received.filter((event) => event.subtype === "provider.config_warning").length,
      0,
      "no provider.config_warning reaches SessionManager runtimeEvent",
    );
    assert.equal(
      received.filter((event) => String(event.text || event.body || event.display_text || "").includes("--dangerously-bypass-hook-trust")).length,
      0,
      "no chat timeline event contains --dangerously-bypass-hook-trust",
    );
    // Real runtime errors must still pass through untouched.
    created.emit("event", { type: "runtime.error", provider: "codex", error: "real runtime error" });
    assert.equal(
      received.filter((event) => event.type === "runtime.error" && event.error === "real runtime error").length,
      1,
      "real runtime errors remain intact",
    );
    assert.deepEqual(
      logged.filter((line) => line === `[codex] config warning: ${BYPASS_WARNING}`),
      [
        `[codex] config warning: ${BYPASS_WARNING}`,
        `[codex] config warning: ${BYPASS_WARNING}`,
      ],
      "Host console.warn still records the warning once per thread start/resume",
    );
  } finally {
    console.warn = original;
  }
});
