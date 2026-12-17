// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P774: Oysterun sends `model_supports_reasoning_summaries` and `tools.view_image` only to a
// Codex that still recognises them (before 0.145.0 and 0.131.0); newer Codex gets neither, so
// it no longer warns about unrecognized settings. Reasoning summaries stay requested.

const root = mkdtempSync(join(tmpdir(), "oysterun-p774-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
test.after(() => rmSync(root, { recursive: true, force: true }));

const {
  codexAcceptsReasoningSummariesSupport,
  codexAcceptsToolsViewImage,
  parseCodexCliVersion,
  parseCodexUserAgentVersion,
} = await import("./codex-legacy-config-keys.mjs");
const { writeConfig } = await import("./config.mjs");
const { CodexAppServerSession } = await import("./adapters/codex-app-server-adapter.mjs");
const {
  buildSchedulerDirectProviderCommandForTest,
  runSchedulerDirectProviderCommand,
} = await import("./scheduler-direct-provider-runner.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("versions are read from the app-server user agent and from codex --version", () => {
  assert.deepEqual(parseCodexUserAgentVersion("codex_cli_rs/0.174.0 (Mac OS 26.1.0; arm64) xterm-256color"), [0, 174, 0]);
  assert.deepEqual(parseCodexUserAgentVersion("oysterun/0.130.2 (Linux; x86_64)"), [0, 130, 2]);
  assert.equal(parseCodexUserAgentVersion(undefined), null);
  assert.equal(parseCodexUserAgentVersion("codex_cli_rs (dev)"), null);
  assert.deepEqual(parseCodexCliVersion("codex-cli 0.174.0"), [0, 174, 0]);
  assert.equal(parseCodexCliVersion(null), null);
});

test("each key goes only to the Codex versions that recognise it; unknown keeps today's keys", () => {
  assert.equal(codexAcceptsToolsViewImage([0, 130, 0]), true);
  assert.equal(codexAcceptsToolsViewImage([0, 131, 0]), false);
  assert.equal(codexAcceptsToolsViewImage([0, 174, 0]), false);
  assert.equal(codexAcceptsReasoningSummariesSupport([0, 144, 9]), true);
  assert.equal(codexAcceptsReasoningSummariesSupport([0, 145, 0]), false);
  assert.equal(codexAcceptsReasoningSummariesSupport([1, 0, 0]), false);
  assert.equal(codexAcceptsToolsViewImage(null), true);
  assert.equal(codexAcceptsReasoningSummariesSupport(null), true);
});

function codexSession({ userAgent, resumeSessionId = null, imageInputEnabled = true }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  const writes = [];
  const reply = (message) => proc.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
  proc.stdin = {
    writable: true,
    write(line) {
      for (const text of String(line).split("\n").filter(Boolean)) {
        const request = JSON.parse(text);
        writes.push(request);
        if (!("id" in request) || !request.method) continue;
        setTimeout(() => {
          if (request.method === "initialize") reply({ id: request.id, result: userAgent ? { userAgent } : {} });
          else if (request.method === "thread/resume" || request.method === "thread/start") {
            reply({ id: request.id, result: { thread: { id: "thread-1" }, initialTurnsPage: { data: [] } } });
          } else reply({ id: request.id, result: {} });
        }, 1);
      }
      return true;
    },
    end() { this.writable = false; },
  };
  proc.kill = () => queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  const session = new CodexAppServerSession("p774", proc, { cwd: root, resumeSessionId, imageInputEnabled });
  session.on("error", () => {});
  return { session, writes };
}

async function threadConfig(writes, method) {
  for (let i = 0; i < 400; i++) {
    const request = writes.find((entry) => entry.method === method);
    if (request) return request.params.config;
    await sleep(5);
  }
  assert.fail(`no ${method}`);
}

test("current Codex: thread/start and thread/resume carry no unrecognized key", async () => {
  const resumed = codexSession({ userAgent: "codex_cli_rs/0.174.0 (Mac OS 26.1.0; arm64)", resumeSessionId: "thread-1" });
  const resumeConfig = await threadConfig(resumed.writes, "thread/resume");
  const started = codexSession({ userAgent: "codex_cli_rs/0.174.0 (Mac OS 26.1.0; arm64)" });
  for (let i = 0; i < 400 && started.session._ready !== true; i++) await sleep(5);
  started.session.send("hello");
  const startConfig = await threadConfig(started.writes, "thread/start");
  for (const config of [resumeConfig, startConfig]) {
    assert.equal(Object.hasOwn(config, "model_supports_reasoning_summaries"), false);
    assert.equal(Object.hasOwn(config, "tools"), false);
    assert.equal(config.model_reasoning_summary, "detailed");
  }
  resumed.session.stop();
  started.session.stop();
});

test("older Codex keeps the keys it still needs", async () => {
  const cases = [
    ["codex_cli_rs/0.130.0 (Linux; x86_64)", true, true],
    ["codex_cli_rs/0.140.0 (Linux; x86_64)", true, false],
    [null, true, true],
  ];
  for (const [userAgent, summaries, viewImage] of cases) {
    const { session, writes } = codexSession({ userAgent, resumeSessionId: "thread-1", imageInputEnabled: false });
    const config = await threadConfig(writes, "thread/resume");
    assert.equal(config.model_supports_reasoning_summaries === true, summaries, String(userAgent));
    assert.equal(config.tools?.view_image === false, viewImage, String(userAgent));
    assert.equal(config.model_reasoning_summary, "detailed");
    session.stop();
  }
});

test("Scheduler direct codex exec passes tools.view_image only to Codex before 0.131.0", async () => {
  const runtime = { provider: "codex", model: "gpt-5-codex", imageInputEnabled: true };
  const build = (codexVersion) => buildSchedulerDirectProviderCommandForTest({
    provider: "codex", cwd: root, prompt: "run", runtime, codexVersion,
  }).args;
  assert.equal(build([0, 174, 0]).includes("tools.view_image=true"), false);
  assert.equal(build([0, 130, 0]).includes("tools.view_image=true"), true);
  assert.equal(build(null).includes("tools.view_image=true"), true);

  // The run reads the installed version first (the command itself is a placeholder file).
  const fakeCodex = join(root, "codex");
  writeFileSync(fakeCodex, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeConfig({ codex_command: fakeCodex });
  for (const [line, expected] of [["codex-cli 0.174.0", false], ["codex-cli 0.129.0", true]]) {
    let spawnedArgs = null;
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    const result = await runSchedulerDirectProviderCommand({
      runtime, cwd: root, prompt: "run", messageId: "p774",
      detectCodexInstallation: async (id) => { assert.equal(id, "codex"); return { version: line }; },
      spawnFn: (command, args) => {
        spawnedArgs = args;
        queueMicrotask(() => proc.emit("close", 0, null));
        return proc;
      },
    }).catch((error) => error);
    assert.ok(spawnedArgs, `spawned for ${line}: ${result?.message || ""}`);
    assert.equal(spawnedArgs.includes("tools.view_image=true"), expected, line);
  }
});
