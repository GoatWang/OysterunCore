// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
const setupPath = fileURLToPath(new URL("./setup.mjs", import.meta.url));

function createFixture(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const homeDir = join(root, "home");
  const configDir = join(root, "config");
  const serviceScript = join(root, "reject-service.sh");
  const serviceCallsPath = join(root, "service-calls.log");
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(
    serviceScript,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"
exit 97
`,
    "utf8"
  );
  chmodSync(serviceScript, 0o755);
  return { root, homeDir, configDir, serviceScript, serviceCallsPath };
}

function createInstallOnlyServiceScript(root) {
  const serviceScript = join(root, "install-only-service.sh");
  const serviceCallsPath = join(root, "service-calls.log");
  writeFileSync(
    serviceScript,
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"
case "\${1:-}" in
  status)
    printf '%s\\n' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:49126'
    ;;
  install)
    exit 0
    ;;
  *)
    exit 98
    ;;
esac
`,
    "utf8"
  );
  chmodSync(serviceScript, 0o755);
  return { serviceScript, serviceCallsPath };
}

function baseEnv(fixture) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_") && !key.startsWith("P262_"))),
    HOME: fixture.homeDir,
    NODE_ENV: "test",
    OYSTERUN_CONFIG_DIR: fixture.configDir,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(fixture.configDir, "matrix", "homeserver.db"),
    OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS: "",
    OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT: fixture.serviceScript,
    OYSTERUN_SETUP_SERVICE_CALLS: fixture.serviceCallsPath,
    OYSTERUN_SETUP_CLOUD_REQUEST_TIMEOUT_MS: "100",
    OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS: "0",
    OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS: "100",
    OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS: "10",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  };
}

const pythonPtyRunner =
  process.env.OYSTERUN_TEST_PYTHON || process.env.PYTHON || "/usr/bin/python3";

const pythonPtyScript = String.raw`
import errno
import json
import os
import pty
import select
import sys
import time

input_data = os.environ.pop("OYSTERUN_PTY_INPUT", "").encode("utf-8")
input_start_delay_ms = int(os.environ.pop("OYSTERUN_PTY_INPUT_START_DELAY_MS", "0") or "0")
input_delay_ms = int(os.environ.pop("OYSTERUN_PTY_INPUT_DELAY_MS", "0") or "0")
expect_steps = json.loads(os.environ.pop("OYSTERUN_PTY_EXPECT_STEPS", "[]") or "[]")
argv = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(argv[0], argv, os.environ)

if input_data and not expect_steps:
    if input_start_delay_ms > 0:
        time.sleep(input_start_delay_ms / 1000)
    if input_delay_ms > 0:
        for byte in input_data:
            os.write(fd, bytes([byte]))
            time.sleep(input_delay_ms / 1000)
    else:
        os.write(fd, input_data)

exit_code = 1
buffer = ""
expect_index = 0
while True:
    readable, _, _ = select.select([fd], [], [], 0.05)
    if readable:
        try:
            data = os.read(fd, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            data = b""
        if data:
            os.write(1, data)
            buffer += data.decode("utf-8", errors="replace")
            if expect_index < len(expect_steps):
                step = expect_steps[expect_index]
                if step.get("expect", "") in buffer:
                    os.write(fd, step.get("send", "").encode("utf-8"))
                    expect_index += 1
    waited_pid, status = os.waitpid(pid, os.WNOHANG)
    if waited_pid == pid:
        exit_code = os.waitstatus_to_exitcode(status)
        while True:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            os.write(1, data)
        break

os.close(fd)
sys.exit(exit_code)
`;

function runOysterunSetupInPty({
  args,
  env,
  input = "\n",
  inputStartDelayMs = 0,
  inputDelayMs = 0,
  expectSteps = [],
  timeoutMs = 15_000,
}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      pythonPtyRunner,
      ["-c", pythonPtyScript, process.execPath, cliPath, ...args],
      {
        cwd: repoRoot,
        env: {
          ...env,
          OYSTERUN_PTY_INPUT: input,
          OYSTERUN_PTY_INPUT_START_DELAY_MS: String(inputStartDelayMs),
          OYSTERUN_PTY_INPUT_DELAY_MS: String(inputDelayMs),
          OYSTERUN_PTY_EXPECT_STEPS: JSON.stringify(expectSteps),
        },
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(
          `PTY setup timed out after ${timeoutMs}ms\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
        )
      );
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
    child.stdin.end();
  });
}

test("P262 setup treats provider availability as non-blocking before config defaults", () => {
  const source = readFileSync(setupPath, "utf8");
  const mainStart = source.indexOf("async function main()");
  assert.ok(mainStart >= 0, "missing setup main");
  const mainBody = source.slice(mainStart);
  const normalSetupStart = mainBody.indexOf("const preconfirmationConfig");
  assert.ok(normalSetupStart >= 0, "missing normal setup preconfirmation branch");
  const normalSetupBody = mainBody.slice(normalSetupStart);
  const rawRead = normalSetupBody.indexOf("readRawConfigSource()");
  const providerCheck = normalSetupBody.indexOf("confirmProviderPreflight(detectedCommands)");
  const defaultRead = normalSetupBody.indexOf("getDefaultConfig()");
  const configRead = normalSetupBody.indexOf("readConfig()");
  assert.ok(rawRead >= 0, "missing raw preconfirmation config read");
  assert.ok(providerCheck > rawRead, "provider discovery must follow raw read");
  assert.ok(defaultRead > providerCheck, "getDefaultConfig must follow provider discovery");
  assert.ok(configRead > providerCheck, "readConfig must follow provider discovery");
  assert.doesNotMatch(source, /Continue setup without an agent provider\?/);
  assert.match(source, /Host setup will continue/);
});

test("P262 true-PTY setup without a provider writes cloud config without a provider confirmation", async (t) => {
  const fixture = createFixture("oysterun-p125-yes-");
  const installService = createInstallOnlyServiceScript(fixture.root);
  fixture.serviceScript = installService.serviceScript;
  fixture.serviceCallsPath = installService.serviceCallsPath;
  const browseRoot = join(fixture.root, "projects");
  mkdirSync(browseRoot, { recursive: true });
  const requests = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    await new Promise((resolve) => request.on("end", resolve));
    requests.push({ method: request.method, path: url.pathname });
    response.writeHead(200, { "Content-Type": "application/json" });
    if (request.method === "POST" && url.pathname === "/api/device/register") {
      response.end(
        JSON.stringify({
          device_id: "p125-yes-device",
          device_token: "p125-yes-token",
          onboarding_token: "p125-yes-onboarding",
          onboarding_url: "https://api.oysterun.com/onboard/p125-yes",
          device_signing_public_key: "p125-yes-public-key",
          device_signing_kid: "p125-yes-key-id",
        })
      );
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/connectivity/host/route"
    ) {
      response.end(
        JSON.stringify({
          route_id: "p125-yes-route",
          route_token: "p125-yes-route-token",
          managed_endpoint: "https://h-p125-yes.tunnel.oysterun.com",
        })
      );
      return;
    }
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const backendUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(fixture.root, { recursive: true, force: true });
  });

  const result = await runOysterunSetupInPty({
    args: [
      "setup",
      "--backend-url",
      backendUrl,
      "--port",
      "49126",
      "--host-password",
      "p125-yes-password",
      "--default-browse-root",
      browseRoot,
      "--no-start-service",
    ],
    env: baseEnv(fixture),
    input: "",
    expectSteps: [
      {
        expect: "Name this Host",
        send: "\n",
      },
      {
        expect: "Enable daily telemetry?",
        send: "n\n",
      },
      {
        expect: "Show phone app download link and QR code?",
        send: "\n",
      },
    ],
    timeoutMs: 20_000,
  });

  assert.equal(result.code, 1, result.stderr || result.stdout);
  assert.match(result.stdout, /Cloud registration complete/);
  assert.match(result.stdout, /No agent provider was detected/);
  assert.doesNotMatch(result.stdout, /Continue setup without an agent provider\?/);
  assert.match(result.stdout, /Host identity and endpoint were preserved/);
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    ["POST /api/device/register", "POST /api/connectivity/host/route"]
  );
  // The Host storage layout keeps config and credentials in separate folders.
  const config = JSON.parse(readFileSync(join(fixture.configDir, "config", "host.json"), "utf8"));
  const cloudIdentity = JSON.parse(
    readFileSync(join(fixture.configDir, "credentials", "cloud_identity.json"), "utf8")
  );
  assert.equal(cloudIdentity.device_id, "p125-yes-device");
  assert.equal(cloudIdentity.device_token, "p125-yes-token");
  assert.equal(config.managed_endpoint, "https://h-p125-yes.tunnel.oysterun.com");
  assert.equal(config.default_browse_path, realpathSync(browseRoot));
  const serviceCalls = readFileSync(fixture.serviceCallsPath, "utf8");
  assert.match(serviceCalls, /^status$/m);
  assert.match(serviceCalls, /^install --no-start$/m);
});
