// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const configDir = process.env.OYSTERUN_CONFIG_DIR;
const browseRoot = process.env.OYSTERUN_DEFAULT_BROWSE_PATH;
assert(configDir && browseRoot, "run through the production isolation runner");
mkdirSync(configDir, { recursive: true });
mkdirSync(browseRoot, { recursive: true });
const agentFolder = join(browseRoot, "p289a-agent");
mkdirSync(agentFolder, { recursive: true });
writeFileSync(join(agentFolder, "preview.txt"), "P289A preview fixture\n");

// P289-B made every /app/* path serve the built React document. This isolated
// integration test needs only that document, not a full asset build, so install
// the tracked entry document as a bounded dist fixture when no build exists.
const webChatRoot = join(repoRoot, "dev", "client", "web-chat");
const webChatDistRoot = join(webChatRoot, "dist");
const webChatDistIndex = join(webChatDistRoot, "index.html");
const createdWebChatDistRoot = !existsSync(webChatDistRoot);
const createdWebChatDistIndex = !existsSync(webChatDistIndex);
if (createdWebChatDistIndex) {
  mkdirSync(webChatDistRoot, { recursive: true });
  copyFileSync(join(webChatRoot, "index.html"), webChatDistIndex);
}

const password = "p289a-isolated-password";
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p289a=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p289a=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  device_id: "p289a-isolated-host",
  device_token: "p289a-isolated-device-credential",
  cloud_registration_state: "registered",
});

const port = await new Promise((resolvePort, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const selected = server.address().port;
    server.close((error) => (error ? reject(error) : resolvePort(selected)));
  });
});
const base = `http://127.0.0.1:${port}`;
const childHome = `/tmp/oysterun-p289a-${port}`;
mkdirSync(childHome, { recursive: true, mode: 0o700 });
const logs = [];
const host = spawn(process.execPath, ["server.mjs"], {
  cwd: here,
  env: {
    ...process.env,
    HOME: childHome,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: repoRoot,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout.on("data", (chunk) => logs.push(chunk.toString()));
host.stderr.on("data", (chunk) => logs.push(chunk.toString()));

async function waitFor(label, read, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
}

async function json(path, { method = "GET", token, cookie, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {}
  return { response, payload };
}

function websocket(path, { cookie, origin, protocols, stopOn } = {}) {
  return new Promise((resolveSocket, reject) => {
    const frames = [];
    const ws = new WebSocket(base.replace("http", "ws") + path, protocols || [], {
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
    });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WebSocket timeout for ${path}: ${JSON.stringify(frames)}`));
    }, 8_000);
    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      const frame = JSON.parse(String(raw));
      frames.push(frame);
      if (stopOn?.(frame, frames)) ws.close();
    });
    ws.on("close", (code) => {
      clearTimeout(timer);
      resolveSocket({ code, frames });
    });
    ws.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const checks = [];
const check = async (name, run) => {
  await run();
  checks.push(name);
  console.log(`ok - ${name}`);
};

let dashboardToken;
let dashboardCookie;
let sessionId;
let terminalId;
try {
  await waitFor("isolated Host health", async () => (await fetch(`${base}/health`)).ok);
  const login = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200);
  dashboardToken = (await login.json()).token;
  dashboardCookie = login.headers.get("set-cookie").split(";", 1)[0];

  await check("App handoff is short-lived, one-time, and exchanges only by POST for an HttpOnly cookie", async () => {
    const issued = await json("/auth/app-handoff", {
      method: "POST",
      token: dashboardToken,
      body: { target_path: "/app/sessions?token=must-not-survive" },
    });
    assert.equal(issued.response.status, 200);
    assert.equal(issued.payload.one_time, true);
    assert.equal(issued.payload.expires_in_ms, 60_000);
    assert.equal(issued.payload.target_path, "/app/sessions");
    assert.match(issued.payload.code, /^[0-9a-f-]{36}$/i);
    const exchange = await json("/auth/app-handoff/exchange", {
      method: "POST",
      body: { code: issued.payload.code },
    });
    assert.equal(exchange.response.status, 200);
    assert.match(exchange.response.headers.get("set-cookie") || "", /HttpOnly/);
    assert.equal(exchange.payload.token, dashboardToken);
    const replay = await json("/auth/app-handoff/exchange", {
      method: "POST",
      body: { code: issued.payload.code },
    });
    assert.equal(replay.response.status, 410);
  });

  await check("old query-token app URL gets the login document but cannot authenticate", async () => {
    const auth = await json(`/auth/me?token=${encodeURIComponent(dashboardToken)}`);
    assert.equal(auth.response.status, 401);
    const rootAlias = await fetch(
      `${base}/app?keep=1&token=${encodeURIComponent(dashboardToken)}`,
      { redirect: "manual" }
    );
    assert.equal(rootAlias.status, 302);
    assert.equal(rootAlias.headers.get("location"), "/app?keep=1");
    const app = await fetch(`${base}/app/sessions/missing/chat?token=${encodeURIComponent(dashboardToken)}`);
    const html = await app.text();
    assert.equal(app.status, 200);
    assert.match(html, /id="root"/);
    assert.match(html, /id="oysterun-web-chat-pre-react-loading"/);
    assert.doesNotMatch(html, /id="login-screen"/);
    assert.doesNotMatch(html, /Could not open Oysterun chat/);
  });

  await check("file preview content uses cookie auth and token path/query variants are absent", async () => {
    const cleanPath = `/dev/fs/${encodeURIComponent(agentFolder)}/preview.txt`;
    const clean = await fetch(`${base}${cleanPath}`, { headers: { Cookie: dashboardCookie } });
    assert.equal(clean.status, 200);
    assert.equal(await clean.text(), "P289A preview fixture\n");
    assert.equal((await fetch(`${base}${cleanPath}?token=${encodeURIComponent(dashboardToken)}`)).status, 401);
    const removedPathStatus = (
      await fetch(`${base}/dev/fs-auth/${encodeURIComponent(dashboardToken)}/${encodeURIComponent(agentFolder)}/preview.txt`)
    ).status;
    assert([401, 404].includes(removedPathStatus), `removed path returned ${removedPathStatus}`);
  });

  const started = await json("/session/start", {
    method: "POST",
    token: dashboardToken,
    body: {
      agent_id: "p289a-agent",
      agent_folder: agentFolder,
      session_name: "P289A isolated",
      provider: "debug-fixture",
      model: "0.5s",
    },
  });
  assert.equal(started.response.status, 200, JSON.stringify(started.payload));
  sessionId = started.payload.session_id;

  await check("all four notification feeds use clean cookie-authenticated WebSocket URLs and reject query auth", async () => {
    for (const path of [
      "/notifications/complete-message",
      "/notifications/mail",
      "/notifications/agent",
      "/sessions/collection/stream",
    ]) {
      const clean = await websocket(path, {
        cookie: dashboardCookie,
        stopOn: (frame) => frame.type === "status" || frame.type === "sessions.collection.status",
      });
      assert.equal(clean.code, 1005);
      assert(clean.frames.some((frame) => frame.type === "status" || frame.type === "sessions.collection.status"));
      const queryOnly = await websocket(`${path}?token=${encodeURIComponent(dashboardToken)}`);
      assert.equal(queryOnly.code, 4001);
    }
  });

  await check("session stream uses clean cookie auth and rejects a valid query token", async () => {
    const path = `/session/stream?session_id=${encodeURIComponent(sessionId)}&replay=off`;
    const clean = await websocket(path, {
      cookie: dashboardCookie,
      stopOn: (frame) => frame.type === "status",
    });
    assert(clean.frames.some((frame) => frame.type === "status"));
    const queryOnly = await websocket(`${path}&token=${encodeURIComponent(dashboardToken)}`);
    assert.equal(queryOnly.code, 4001);
  });

  await check("Matrix media rejects access_token in the query while header auth reaches the route", async () => {
    const bootstrap = await json("/routec/matrix/host-scoped-cinny-session-bootstrap", {
      method: "POST",
      token: dashboardToken,
      body: {
        route: "oysterun_host_scoped_cinny_session_bootstrap",
        session_id: sessionId,
        session_route_source: "clean_session_path",
        completed_turn_projection: { schema: "local_turn_completion.v1", transport: "matrix_unsigned" },
      },
    });
    assert.equal(bootstrap.response.status, 200, JSON.stringify(bootstrap.payload));
    const matrixToken = bootstrap.payload.session.accessToken;
    const mediaPath = "/_matrix/media/v3/download/oysterun.local/missing";
    const queryOnly = await fetch(`${base}${mediaPath}?access_token=${encodeURIComponent(matrixToken)}`);
    assert.equal(queryOnly.status, 401);
    const header = await fetch(`${base}${mediaPath}`, {
      headers: { Authorization: `Bearer ${matrixToken}` },
    });
    assert.equal(header.status, 404);
  });

  await check("terminal stream uses same-origin cookie auth and rejects query auth", async () => {
    const startedTerminal = await json("/terminal/start", {
      method: "POST",
      token: dashboardToken,
      body: { cwd: agentFolder },
    });
    assert.equal(startedTerminal.response.status, 200, JSON.stringify(startedTerminal.payload));
    terminalId = startedTerminal.payload.terminal.terminal_id;
    const path = `/terminal/stream?terminal_id=${encodeURIComponent(terminalId)}&cols=80&rows=24`;
    const clean = await websocket(path, {
      cookie: dashboardCookie,
      origin: base,
      stopOn: (frame) => frame.type === "state",
    });
    assert(clean.frames.some((frame) => frame.type === "state"));
    const bearerProtocol = await websocket(path, {
      origin: base,
      protocols: ["oysterun-terminal-v1", `oysterun-dashboard-token.${dashboardToken}`],
      stopOn: (frame) => frame.type === "state",
    });
    assert(bearerProtocol.frames.some((frame) => frame.type === "state"));
    const queryOnly = await websocket(`${path}&token=${encodeURIComponent(dashboardToken)}`, {
      origin: base,
    });
    assert.equal(queryOnly.code, 4001);
  });

  await check("all scoped producers and generated dashboard output omit credential query/path construction", () => {
    const sources = [
      "dev/client/web/src/host-notification-feed.mjs",
      "dev/client/web-chat/index.html",
      "dev/client/web-chat/src/oysterun/OysterunHostClient.ts",
      "dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx",
      "dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.tsx",
      "dev/client/web-chat/src/oysterun/surfaces/utilities/ToolDetailLiveAdapter.ts",
      "dev/client/web-chat/capacitor-bootstrap/index.html",
      "host-service/cli.mjs",
    ].map((path) => [path, readFileSync(join(repoRoot, path), "utf8")]);
    for (const [path, source] of sources) {
      assert.doesNotMatch(source, /searchParams\.set\(["']token["']/, path);
      assert.doesNotMatch(source, /\/dev\/fs-auth\//, path);
    }
    const appBootstrap = sources.find(([path]) => path.endsWith("capacitor-bootstrap/index.html"))[1];
    assert.match(appBootstrap, /oysterun_app_handoff/);
    assert.match(
      appBootstrap,
      /This App requires a newer Oysterun Host\. Update the Host and try again\./
    );
    assert.doesNotMatch(appBootstrap, /params\.set\(['"]oysterun_token['"]/);
    const webChatDocument = sources.find(([path]) => path.endsWith("web-chat/index.html"))[1];
    assert.match(webChatDocument, /fetch\("\/auth\/app-handoff\/exchange"/);
    assert.match(webChatDocument, /setItem\("oysterun_token", payload\.token\)/);
    assert.match(webChatDocument, /window\.__oysterunAppHandoffPromise/);
    assert.match(webChatDocument, /window\.__oysterunDashboardCookieRestorePromise/);
    assert.doesNotMatch(webChatDocument, /rawHash\.includes\("oysterun_token="\)/);
    assert.match(webChatDocument, /params\.get\("oysterun_app_handoff"\)/);
    assert.match(webChatDocument, /params\.delete\("oysterun_app_handoff"\)/);
    const cli = sources.find(([path]) => path.endsWith("host-service\/cli.mjs"))[1];
    assert.match(cli, /headers: \{ Authorization: `Bearer \$\{opts\.token\}` \}/);
    const matrixUtility = readFileSync(join(repoRoot, "dev/client/web-chat/src/app/utils/matrix.ts"), "utf8");
    assert.match(matrixUtility, /searchParams\.delete\('access_token'\)/);
    assert.doesNotMatch(matrixUtility, /searchParams\.set\('access_token'/);
    assert.match(matrixUtility, /headers\.set\('Authorization', `Bearer \$\{accessToken\}`\)/);
    // Media download: a GET of the unchanged src with the Bearer header. P711
    // added an abort signal and a photo-read option; the request carries the
    // token only in the Authorization header, never in the URL.
    const downloadMedia = matrixUtility.match(/export const downloadMedia = async \(src: string, accessToken[^]*?\n\};\n/)?.[0];
    assert.ok(downloadMedia, "downloadMedia source");
    assert.match(downloadMedia, /headers\.set\('Authorization', `Bearer \$\{accessToken\}`\)/);
    assert.match(downloadMedia, /managedBlobDownload\(src, \{ method: 'GET', headers[,} ]/);
    assert.doesNotMatch(downloadMedia, /access_token|searchParams|src\s*[+=]|`\$\{src\}/);
    const imageContent = readFileSync(
      join(repoRoot, "dev/client/web-chat/src/app/components/message/content/ImageContent.tsx"),
      "utf8"
    );
    // The image's Matrix access token goes to downloadMedia (Bearer header),
    // whatever P711 named it and whether a photo-read signal follows.
    assert.match(imageContent, /const (\w+) = mx\.getAccessToken\(\);[^]*?downloadMedia\(mediaUrl, \1\b/);
    assert.doesNotMatch(imageContent, /access_token/);
    const serviceWorker = readFileSync(join(repoRoot, "dev/client/web-chat/src/sw.ts"), "utf8");
    assert.match(serviceWorker, /Authorization: `Bearer \$\{token\}`/);
    const matrixEntry = readFileSync(join(repoRoot, "dev/client/web-chat/src/matrix-entry.tsx"), "utf8");
    assert.match(matrixEntry, /webChatServiceWorkerScope = '\/app\/'/);
    const hostClient = sources.find(([path]) => path.endsWith("OysterunHostClient.ts"))[1];
    assert.match(hostClient, /target\.protocol !== expectedWebSocketProtocol \|\| target\.host !== window\.location\.host/);
    assert.match(hostClient, /getOysterunDashboardTokenForHostRequest\(`\$\{target\.pathname\}\$\{target\.search\}`\)/);
    const server = readFileSync(join(repoRoot, "host-service/server.mjs"), "utf8");
    assert.match(server, /WEB_CHAT_SERVICE_WORKER_ALLOWED_PATH = "\/app\/"/);
  });
} catch (error) {
  error.message += `\nHost log tail:\n${logs.join("").slice(-8000)}`;
  throw error;
} finally {
  if (terminalId) {
    await json("/terminal/close", {
      method: "POST",
      token: dashboardToken,
      body: { terminal_id: terminalId },
    }).catch(() => {});
  }
  if (sessionId) {
    await json("/session/stop", {
      method: "POST",
      token: dashboardToken,
      body: { session_id: sessionId },
    }).catch(() => {});
  }
  host.kill("SIGTERM");
  await new Promise((resolveExit) => {
    if (host.exitCode !== null) resolveExit();
    else host.once("exit", resolveExit);
  });
  if (createdWebChatDistRoot) {
    rmSync(webChatDistRoot, { recursive: true, force: true });
  } else if (createdWebChatDistIndex) {
    rmSync(webChatDistIndex, { force: true });
  }
  rmSync(childHome, { recursive: true, force: true });
}

console.log(`# pass ${checks.length}`);
console.log("# fail 0");
