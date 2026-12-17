// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P541: an Antigravity CLI older than Oysterun's minimum (1.5.1) is reported as
// "update required" with a plain reason instead of a raw ACP exit; a model
// refresh reason never carries the internal process-cleanup diagnostic.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MINIMUM_SUPPORTED_AGY_VERSION, inspectAgyCommandVersion, parseAgyVersionOutput, agyVersionIsTooOld } from "./agy-version.mjs";
import { detectProviderInstallation } from "./provider-command-detection.mjs";
import { discoverAgyProviderModels } from "./agy-acp-model-discovery.mjs";
import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { loadProviderModelCatalogState } from "./provider-model-params.mjs";

// A stand-in agy: prints its version for --version; `agy acp` (the ACP server)
// exits with code 2 the way agy 1.3.3 does, recording that it was started.
function fakeAgy(root, name, versionLine) {
  const path = join(root, "bin", name);
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(path, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${versionLine}"; exit 0; fi
echo "$*" >> "${join(root, `${name}.acp-started`)}"
echo "unknown command: $1" >&2
exit 2
`);
  chmodSync(path, 0o755);
  return path;
}

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "p541-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const agyConfig = (command) => ({ agy_command: command, provider_command_intent: { agy: "manual" } });

test("P541 the minimum agy version offers every model over ACP (1.5.1)", () => {
  assert.equal(MINIMUM_SUPPORTED_AGY_VERSION, "1.5.1");
  const tooOld = (output) => agyVersionIsTooOld(parseAgyVersionOutput(output).versionParts);
  assert.equal(tooOld("1.3.3"), true);
  assert.equal(tooOld("agy 1.4.8"), true);
  assert.equal(tooOld("1.5.0"), true, "1.5.0 has ACP but not every model");
  assert.equal(tooOld("1.5.1"), false, "exactly the minimum is supported");
  assert.equal(tooOld("Antigravity CLI 1.5.3 (build 5f2c)"), false);
  assert.equal(tooOld("2.0.0"), false);
  assert.equal(parseAgyVersionOutput("agy (development build)"), null);
});

test("P541 detection: too old, exactly the minimum and newer agy", async (t) => {
  const root = tempRoot(t);
  const detect = (command) => detectProviderInstallation("agy", {
    config: agyConfig(command), env: { HOME: root, PATH: join(root, "bin") }, fallbackDirectories: [],
  });
  const old = await detect(fakeAgy(root, "agy-old", "1.3.3"));
  assert.equal(old.state, "update_required");
  assert.equal(old.reason, "version_too_old");
  assert.equal(old.version, "1.3.3");
  assert.equal(old.minimum_version, "1.5.1");
  for (const version of ["1.5.1", "1.5.3"]) {
    const current = await detect(fakeAgy(root, `agy-${version}`, version));
    assert.equal(current.state, "installed", version);
    assert.equal(current.reason, null);
    assert.equal(current.version, version);
  }
});

test("P541 model discovery stops at a too-old agy with a plain reason, before starting agy acp", async (t) => {
  const root = tempRoot(t);
  const command = fakeAgy(root, "agy-old", "1.3.3");
  await assert.rejects(
    discoverAgyProviderModels({ config: agyConfig(command), configDir: root }),
    (error) => {
      assert.equal(error.code, "agy_update_required");
      assert.equal(error.message, "The Antigravity CLI (agy) 1.3.3 is too old for Oysterun. Update it to 1.5.1 or newer, then retry.");
      return true;
    },
  );
  assert.throws(() => readStarted(root, "agy-old"), /ENOENT/, "agy acp must not be started");

  // A supported agy goes on to the ACP server (this stand-in then exits).
  const current = fakeAgy(root, "agy-new", "1.5.3");
  await assert.rejects(discoverAgyProviderModels({ config: agyConfig(current), configDir: root, timeoutMs: 5_000 }));
  assert.match(readStarted(root, "agy-new"), /^acp/);
});

function readStarted(root, name) {
  return readFileSync(join(root, `${name}.acp-started`), "utf8");
}

test("P541 the refresh status shows the plain reason, never the cleanup diagnostic", async (t) => {
  const root = tempRoot(t);
  const command = fakeAgy(root, "agy-old", "1.3.3");
  const warnings = [];
  const runner = new ProviderModelRefreshRunner({
    configDir: root,
    readConfigFn: () => agyConfig(command),
    isProviderCommandAvailableFn: () => true,
    discoverAgyProviderModelsFn: (options) => discoverAgyProviderModels(options),
    logger: { warn: (line) => warnings.push(line) },
  });
  t.after(() => runner.stop());
  const result = await runner.refreshProvider("agy", { source: "manual" });
  assert.equal(result.providers[0].status, "error");
  const status = loadProviderModelCatalogState("agy", { configDir: root }).status;
  assert.equal(status.last_attempt_status, "error");
  assert.match(status.last_attempt_reason, /The Antigravity CLI \(agy\) 1\.3\.3 is too old for Oysterun\. Update it to 1\.5\.1 or newer/);
  assert.doesNotMatch(status.last_attempt_reason, /ACP exited|Process cleanup|owned descendant/);
});

test("P541 a slow agy --version does not block the Host process", async (t) => {
  const root = tempRoot(t);
  const path = join(root, "bin", "agy-slow");
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nsleep 1\necho 1.3.3\n");
  chmodSync(path, 0o755);
  let ticks = 0;
  const ticker = setInterval(() => { ticks += 1; }, 20);
  t.after(() => clearInterval(ticker));
  const started = Date.now();
  const pending = inspectAgyCommandVersion(path);
  assert.ok(pending instanceof Promise, "the version check is asynchronous");
  const ticksAfter300ms = await new Promise((resolve) => setTimeout(() => resolve(ticks), 300));
  assert.ok(ticksAfter300ms >= 5, `other work kept running during the check (ticks=${ticksAfter300ms})`);
  assert.deepEqual(await pending, { version: "1.3.3", update_required: true });
  assert.ok(Date.now() - started >= 900, "the check really waited for the slow agy");
});
