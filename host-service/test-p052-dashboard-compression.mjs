// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p052-"));
const configDir = join(tempHome, ".oysterun");
const logPath = join(tempHome, "host.log");

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function reservePort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port =
    address && typeof address === "object" ? Number(address.port) : 0;
  await new Promise((resolveClose) => server.close(resolveClose));
  assert(Number.isInteger(port) && port > 0, "expected an ephemeral test port");
  return port;
}

function buildTestEnv(port) {
  const env = {
    ...process.env,
    HOME: tempHome,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(tempHome, "matrix", "homeserver.sqlite"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(tempHome, "matrix", "media"),
    OYSTERUN_PORT: String(port),
    OYSTERUN_REPO_ROOT: repoRoot,
    OYSTERUN_BOUNDARY_TEST: "1",
  };
  for (const key of [
    "OYSTERUN_ROUTEC_STACK_NAME",
    "OYSTERUN_STACK_NAME",
    "OYSTERUN_STACK",
    "OYSTERUN_RELEASE_STACK",
    "OYSTERUN_ROUTEC_STACK_ROOT",
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_CAPABILITY_TOKEN",
    "OYSTERUN_MAIL_WRITE_TOKEN",
    "OYSTERUN_CLI_BIN",
  ]) {
    delete env[key];
  }
  return env;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Host exited before health check:\n${readFileSync(logPath, "utf8")}`
      );
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // The Host is still starting.
    }
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for Host health:\n${readFileSync(logPath, "utf8")}`
  );
}

async function stopHost(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await delay(50);
  }
  child.kill("SIGKILL");
}

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logHandle = openSync(logPath, "a");
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: hostServiceDir,
  env: buildTestEnv(port),
  stdio: ["ignore", logHandle, logHandle],
});
closeSync(logHandle);

try {
  await waitForHealth(baseUrl, child);

  // P289-F removed the rendered Dashboard document. /app/sessions is now the
  // web-chat shell, which takes the static encoding policy, so Brotli is safe
  // only while the per-request document stays far below the old 2 MB page.
  const dashboardResponse = await fetch(`${baseUrl}/app/sessions`, {
    headers: { "Accept-Encoding": "br, gzip" },
  });
  assert.equal(dashboardResponse.status, 200);
  assert.equal(dashboardResponse.headers.get("content-encoding"), "br");
  assert.match(
    dashboardResponse.headers.get("cache-control") || "",
    /no-store/
  );
  assert.match(
    dashboardResponse.headers.get("vary") || "",
    /accept-encoding/i
  );
  await dashboardResponse.arrayBuffer();

  const gzipResponse = await fetch(`${baseUrl}/app/sessions`, {
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(gzipResponse.status, 200);
  assert.equal(gzipResponse.headers.get("content-encoding"), "gzip");
  assert.match(gzipResponse.headers.get("cache-control") || "", /no-store/);
  await gzipResponse.arrayBuffer();

  const staticResponse = await fetch(`${baseUrl}/static/favicons/favilcon_lowpoly.svg`, {
    headers: { "Accept-Encoding": "br, gzip" },
  });
  assert.equal(staticResponse.status, 200);
  assert.equal(staticResponse.headers.get("content-encoding"), "br");
  assert.match(
    staticResponse.headers.get("vary") || "",
    /accept-encoding/i
  );
  await staticResponse.arrayBuffer();

  const identityResponse = await fetch(`${baseUrl}/app/sessions`, {
    headers: { "Accept-Encoding": "identity" },
  });
  assert.equal(identityResponse.status, 200);
  assert.equal(identityResponse.headers.get("content-encoding"), null);
  const documentBytes = (await identityResponse.arrayBuffer()).byteLength;
  console.log(`P052 /app/sessions document bytes: ${documentBytes}`);
  assert.ok(
    documentBytes < 256 * 1024,
    `/app/sessions document must stay small enough to compress per request: ${documentBytes}`
  );

  console.log(
    "PASS P052 small /app/sessions document negotiates br/gzip/identity, stays no-store, static assets retain Brotli"
  );
} finally {
  await stopHost(child);
  rmSync(tempHome, { recursive: true, force: true });
}
