// Regression test for Host-side iOS Capacitor / Ionic origin handling:
// In WHATWG URL (Node.js), non-special schemes like `capacitor:` and `ionic:`
// yield `new URL("capacitor://localhost").origin === "null"`.
// Boots a real isolated Host and verifies HTTP CORS (`OPTIONS`, `GET`, `POST`)
// and real WebSocket upgrade + notification stream authentication accept exact
// `capacitor://localhost`, `ionic://localhost`, and `https://localhost` while
// rejecting spoofed/hostile/Websites origins.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function reservePort() {
  const srv = createServer();
  await new Promise((ok, fail) => srv.listen(0, "127.0.0.1", ok).once("error", fail));
  const { port } = srv.address();
  await new Promise((ok) => srv.close(ok));
  return port;
}

const tempHome = mkdtempSync(join(tmpdir(), "oysterun-ios-capacitor-cors-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const DASHBOARD_PASSWORD = "ios-capacitor-cors-test-pass";

mkdirSync(configDir, { recursive: true });
mkdirSync(browseRoot, { recursive: true });

async function writeHostConfig() {
  const original = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import("./config.mjs?ios-cors");
  const { hashDashboardPassword } = await import("./dashboard-password.mjs?ios-cors");
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
    default_browse_path: browseRoot,
  });
  if (original === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = original;
}
await writeHostConfig();

const children = [];
async function startHost({ port, sitePort }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("OYSTERUN_")) env[key] = value;
  }
  Object.assign(env, {
    HOME: tempHome,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_REPO_ROOT: repoRoot,
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  });
  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: hostServiceDir,
    env,
    stdio: ["ignore", logHandle, logHandle],
  });
  closeSync(logHandle);
  children.push(child);
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {}
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`Host did not start:\n${readFileSync(logPath, "utf8")}`);
    }
    await delay(100);
  }
}

test.after(async () => {
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
  rmSync(tempHome, { recursive: true, force: true });
});

const port = await reservePort();
const sitePort = await reservePort();
await startHost({ port, sitePort });
const dash = `http://127.0.0.1:${port}`;

// Obtain a valid dashboard token + cookie for authenticated WS notification stream tests.
const loginRes = await fetch(`${dash}/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
});
assert.equal(loginRes.status, 200, await loginRes.clone().text());
const { token: dashboardToken } = await loginRes.json();
const dashboardCookie = (loginRes.headers.get("set-cookie") || "").split(";")[0];
assert.ok(dashboardToken && dashboardCookie, "expected dashboard token and cookie");

function rawWsUpgrade({ path, origin, headers = {} }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const key = randomBytes(16).toString("base64");
    const req = httpRequest({
      hostname: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        ...(origin !== undefined ? { Origin: origin } : {}),
        ...headers,
      },
    });
    const timer = setTimeout(() => {
      req.destroy();
      rejectPromise(new Error(`WebSocket upgrade timed out for origin=${origin}`));
    }, 5_000);

    req.on("upgrade", (res, socket, head) => {
      const chunks = [];
      if (head && head.length > 0) chunks.push(head);
      const done = () => {
        clearTimeout(timer);
        socket.destroy();
        resolvePromise({
          statusCode: res.statusCode,
          headers: res.headers,
          firstFrameText: Buffer.concat(chunks).toString("utf8"),
        });
      };
      // Wait briefly for the first server frame (status payload vs 4001 error).
      const frameTimer = setTimeout(done, 400);
      socket.on("data", (chunk) => {
        chunks.push(chunk);
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.includes('"type":"status"') || text.includes("Authentication failed")) {
          clearTimeout(frameTimer);
          done();
        }
      });
      socket.on("close", () => {
        clearTimeout(frameTimer);
        done();
      });
    });

    req.on("response", (res) => {
      clearTimeout(timer);
      res.resume();
      res.on("end", () => {
        resolvePromise({ statusCode: res.statusCode, headers: res.headers, firstFrameText: "" });
      });
    });

    req.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });

    req.end();
  });
}

const ALLOWED_APP_ORIGINS = [
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
];

const HOSTILE_ORIGINS = [
  "capacitor://evil.com",
  "capacitor://localhost:8080",
  "capacitor://localhost:9999",
  "capacitor://localhost.evil.com",
  "capacitor://user@localhost",
  "capacitor://localhost/path",
  "capacitor://localhost?x=1",
  "ionic://evil.com",
  "ionic://localhost:8080",
  "null",
  "https://evil.com",
  "https://h-example--sites.tunnel.oysterun.com",
  `http://127.0.0.1:${sitePort}`,
];

test("HTTP OPTIONS, GET, and POST emit exact Access-Control-Allow-Origin + Vary for iOS/Android Capacitor origins", async () => {
  for (const origin of ALLOWED_APP_ORIGINS) {
    // 1. Preflight OPTIONS /auth/devices/enroll
    const optRes = await fetch(`${dash}/auth/devices/enroll`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(optRes.status, 204, `OPTIONS ${origin}`);
    assert.equal(optRes.headers.get("access-control-allow-origin"), origin, `OPTIONS ACAO ${origin}`);
    assert.equal(optRes.headers.get("vary"), "Origin", `OPTIONS Vary ${origin}`);

    // 2. GET /health
    const healthRes = await fetch(`${dash}/health`, { headers: { Origin: origin } });
    assert.equal(healthRes.status, 200, `GET /health ${origin}`);
    assert.equal(healthRes.headers.get("access-control-allow-origin"), origin, `GET /health ACAO ${origin}`);
    assert.equal(healthRes.headers.get("vary"), "Origin", `GET /health Vary ${origin}`);

    // 3. GET /auth/login-options
    const optsRes = await fetch(`${dash}/auth/login-options`, { headers: { Origin: origin } });
    assert.equal(optsRes.status, 200, `GET /auth/login-options ${origin}`);
    assert.equal(optsRes.headers.get("access-control-allow-origin"), origin, `GET /auth/login-options ACAO ${origin}`);
    assert.equal(optsRes.headers.get("vary"), "Origin", `GET /auth/login-options Vary ${origin}`);

    // 4. POST /auth/devices/enroll (invalid payload still returns exact CORS headers so iOS WKWebView reads JSON instead of Load failed)
    const enrollRes = await fetch(`${dash}/auth/devices/enroll`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(enrollRes.headers.get("access-control-allow-origin"), origin, `POST /auth/devices/enroll ACAO ${origin}`);
    assert.equal(enrollRes.headers.get("vary"), "Origin", `POST /auth/devices/enroll Vary ${origin}`);
  }
});

test("Hostile, look-alike, null, and Websites origins NEVER receive Access-Control-Allow-Origin", async () => {
  for (const origin of HOSTILE_ORIGINS) {
    const optRes = await fetch(`${dash}/auth/devices/enroll`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(
      optRes.headers.get("access-control-allow-origin"),
      null,
      `OPTIONS must omit ACAO for hostile origin ${origin}`
    );

    const postRes = await fetch(`${dash}/auth/devices/enroll`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(
      postRes.headers.get("access-control-allow-origin"),
      null,
      `POST must omit ACAO for hostile origin ${origin}`
    );

    const getRes = await fetch(`${dash}/auth/login-options`, {
      headers: { Origin: origin },
    });
    assert.equal(
      getRes.headers.get("access-control-allow-origin"),
      null,
      `GET must omit ACAO for hostile origin ${origin}`
    );
  }
});

test("Real WebSocket upgrade & notification stream auth accept capacitor://localhost, ionic://localhost, and https://localhost", async () => {
  for (const origin of ["capacitor://localhost", "ionic://localhost", "https://localhost"]) {
    const result = await rawWsUpgrade({
      path: "/notifications/complete-message",
      origin,
      headers: {
        Authorization: `Bearer ${dashboardToken}`,
        Cookie: dashboardCookie,
      },
    });
    assert.equal(result.statusCode, 101, `WS upgrade should succeed (101) for ${origin}, got ${result.statusCode}`);
    assert.ok(
      !result.firstFrameText.includes("Authentication failed"),
      `WS notification auth must accept ${origin}, got: ${result.firstFrameText}`
    );
    assert.ok(
      result.firstFrameText.includes('"type":"status"'),
      `WS notification stream should send authenticated status frame for ${origin}, got: ${result.firstFrameText}`
    );
  }
});

test("Real WebSocket upgrade rejects hostile, null, look-alike, and Websites origins with HTTP 403", async () => {
  for (const origin of HOSTILE_ORIGINS) {
    const result = await rawWsUpgrade({
      path: "/notifications/complete-message",
      origin,
      headers: {
        Authorization: `Bearer ${dashboardToken}`,
        Cookie: dashboardCookie,
      },
    });
    assert.equal(
      result.statusCode,
      403,
      `WS upgrade must reject hostile origin ${origin} with 403, got ${result.statusCode}`
    );
  }
});
