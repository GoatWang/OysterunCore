// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P707: the Setup QR, the show-qr QR and the Host Preferences QR decode to the same fields. Real Setup
// and show-qr run against a synthetic Cloud and a synthetic running Host; their printed QR blocks are decoded.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { writeFakeCodexProvider } from "./test-fixtures/fake-codex-provider.mjs";
import { buildCompactDirectHostLoginQrPayload } from "./host-login-bootstrap-tokens.mjs";

const jsQR = createRequire(import.meta.url)("../dev/client/web-chat/node_modules/jsqr");
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OYSTERUN_|MATRIX_|SYNAPSE_|P262_)/.test(k) && !["NODE_OPTIONS", "NODE_ENV"].includes(k)));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
const execFileAsync = promisify(execFile);
const permanent = "https://h-p707qrname.tunnel.oysterun.com";
const custom = "https://demo-p707.tunnel.oysterun.com";

const json = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
const readJson = request => new Promise((resolve, reject) => {
  const chunks = [];
  request.on("data", chunk => chunks.push(chunk));
  request.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (error) { reject(error); } });
  request.on("error", reject);
});

// The printed terminal QR (qrcode-terminal small: two module rows per text row) back to its JSON payload.
function decodeTerminalQr(stdout) {
  const rows = stdout.split("\n").filter(row => /^[█▀▄ ]+$/.test(row) && row.includes("█"));
  assert.ok(rows.length > 10, "a printed QR");
  const size = rows[0].length - 2, scale = 6, width = (size + 8) * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = rows[y >> 1][x + 1];
    const dark = y % 2 ? (c === "▀" || c === " ") : (c === "▄" || c === " ");
    if (!dark) continue;
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) {
      const p = (((y + 4) * scale + j) * width + (x + 4) * scale + i) * 4;
      pixels[p] = pixels[p + 1] = pixels[p + 2] = 0;
    }
  }
  const decoded = jsQR(pixels, width, width);
  assert.ok(decoded, "the printed QR decodes");
  return JSON.parse(decoded.data);
}

let hostId = null;
const backend = createServer(async (request, response) => {
  const url = new URL(request.url, "http://x");
  if (request.method === "POST" && url.pathname === "/api/device/register") {
    const body = await readJson(request);
    return json(response, 200, { device_id: body.registration_request_id, device_token: body.registration_request_credential,
      onboarding_token: "p707-onboarding", onboarding_url: "https://api.oysterun.com/onboard/p707", device_signing_public_key: "p707-key", device_signing_kid: "p707-kid" });
  }
  if (url.pathname === "/api/connectivity/host/route") {
    return json(response, 200, { host_id: hostId || "p707-device", route_id: "p707-route", route_token: "p707-route-token", managed_endpoint: permanent,
      route_epoch: 1, status: "healthy", healthy: true, connector_last_seen_at: new Date().toISOString(), stale_after_seconds: 90,
      transport_policy: { schema_version: "oysterun.connectivity.transport_policy.v1", rollout_mode: "public", rollout_cohort: "public",
        bootstrap_enabled: true, webrtc_enabled: true, turn_enabled: true, protocol_min_version: 1, protocol_max_version: 1 } });
  }
  return json(response, 404, { detail: "not_found" });
});
// The running Host's /health: its active address is the custom name once one is set.
let activeAddress = permanent;
const host = createServer((request, response) => json(response, 200, { status: "ok", device_id: hostId, host_address: activeAddress }));
await new Promise(resolve => backend.listen(0, "127.0.0.1", resolve));
await new Promise(resolve => host.listen(0, "127.0.0.1", resolve));
const backendUrl = `http://127.0.0.1:${backend.address().port}`;
const hostPort = host.address().port;
const configDir = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p707-qr-")));
const browseRoot = join(configDir, "projects");
const env = extra => ({ ...cleanEnv, HOME: configDir, NODE_ENV: "test", OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix/db"), ...extra });
const setup = () => execFileAsync(process.execPath, [cliPath, "setup", "--enable-cloud", "--non-interactive", "--release-setup",
  "--setup-input-file", join(configDir, "setup-input"), "--backend-url", backendUrl, "--port", String(hostPort), "--default-browse-root", browseRoot],
{ cwd: repoRoot, encoding: "utf8", maxBuffer: 4 << 20, env: env({
  PATH: `${writeFakeCodexProvider(configDir)}:/usr/bin:/bin:/usr/sbin:/sbin`, NODE_OPTIONS: `--import=${join(configDir, "boundary.mjs")}`,
  OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS: "", OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT: join(configDir, "service.sh"),
  OYSTERUN_SETUP_SERVICE_CALLS: join(configDir, "service-calls.log"), OYSTERUN_SETUP_CLOUD_REQUEST_TIMEOUT_MS: "2000",
  OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS: "0", OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS: "2000", OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS: "10" }) });
const showQr = () => execFileAsync(process.execPath, [cliPath, "show-qr"],
  { cwd: repoRoot, encoding: "utf8", maxBuffer: 4 << 20, env: env({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }) });

try {
  mkdirSync(browseRoot);
  // Only the synthetic Cloud and the synthetic running Host are reachable; no listener is opened by Setup.
  const allowed = JSON.stringify([backendUrl, `http://127.0.0.1:${hostPort}`]);
  writeFileSync(join(configDir, "boundary.mjs"), `import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const s=new EventEmitter();s.listen=()=>queueMicrotask(()=>s.emit('listening'));s.close=cb=>cb();return s;};syncBuiltinESMExports();const real=global.fetch;global.fetch=(url,opt)=>{if(!${allowed}.includes(new URL(url).origin))throw Error('external network forbidden');return real(url,opt);};`);
  writeFileSync(join(configDir, "setup-input"), `display_name=P707 fixture\ndefault_browse_root=${browseRoot}\ndashboard_password=p707-setup-password\ndaily_telemetry_enabled=false\n`, { mode: 0o600 });
  writeFileSync(join(configDir, "service.sh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"\n[ "\${1:-}" = status ] && printf '%s\\n' loaded=no pid=- health=no url=http://localhost:${hostPort}\nexit 0\n`);
  chmodSync(join(configDir, "service.sh"), 0o755);

  // First Setup: non-interactive fresh setup skips printing a terminal QR (P848/P850); show-qr prints it with no n yet.
  const first = await setup();
  assert.match(first.stdout, /Skipped phone QR output/);
  const firstQr = decodeTerminalQr((await showQr()).stdout);
  hostId = firstQr.h;
  assert.deepEqual(Object.keys(firstQr), ["t", "h", "u", "b", "e"]);
  assert.equal(firstQr.u, permanent);

  // The Host gets an active custom name; Setup runs again on the same registered Host.
  activeAddress = custom;
  const again = await setup();
  assert.match(again.stdout, /Reusing existing Host identity/);
  const setupQr = decodeTerminalQr(again.stdout);
  const reprintQr = decodeTerminalQr((await showQr()).stdout);
  // Host Preferences builds its QR with this payload builder from the same Host ID, permanent address and active name.
  const preferencesQr = buildCompactDirectHostLoginQrPayload({ hostId, directHostUrl: permanent, bootstrapToken: "preferences-code",
    expiresAt: new Date(Date.now() + 600000).toISOString(), customHostUrl: custom });
  for (const [label, qr] of Object.entries({ setup: setupQr, reprint: reprintQr, preferences: preferencesQr })) {
    assert.deepEqual(Object.keys(qr), ["t", "h", "u", "n", "b", "e"], label);
    assert.deepEqual({ t: qr.t, h: qr.h, u: qr.u, n: qr.n }, { t: preferencesQr.t, h: hostId, u: permanent, n: custom }, label);
    assert.ok(typeof qr.b === "string" && qr.b.length > 0 && Number.isInteger(qr.e), label);
  }
  assert.notEqual(setupQr.b, reprintQr.b, "each QR issues its own one-time code");

  // A stopped Host cannot report its name: the reprint keeps only the permanent address.
  await new Promise(resolve => host.close(resolve));
  const stoppedQr = decodeTerminalQr((await showQr()).stdout);
  assert.deepEqual(Object.keys(stoppedQr), ["t", "h", "u", "b", "e"]);
  assert.equal(stoppedQr.h, hostId);
  console.log("P707 terminal and Preferences QR fields: PASS");
} finally {
  await new Promise(resolve => backend.close(resolve));
  if (host.listening) await new Promise(resolve => host.close(resolve));
  rmSync(configDir, { recursive: true, force: true });
}
