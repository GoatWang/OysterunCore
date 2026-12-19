// P467: the Session Setup provider check diagnostics flag, from the page document
// through the browser diagnostics endpoint into the Host log.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p467-http-'));
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
const { getDefaultConfig, readConfig, writeCloudIdentity, writeConfig, writeDebugConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
const { buildDebugOptionsPayload, updateDebugOptions } = await import('./debug-options.mjs');
const { BROWSER_DIAGNOSTIC_EVENT_TYPES, ManagedWebRtcSignalingService, hashBrowserClientReference, normalizeBrowserTransportDiagnostic } =
  await import('./connectivity/webrtc-signaling-service.mjs');

const FLAG = 'debug_session_setup_provider_check_diagnostics_enabled';
const port = await new Promise((resolve) => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port: free } = server.address();
    server.close(() => resolve(free));
  });
});
const password = 'p467-isolated-test';
writeConfig({
  port,
  dashboard_user: 'admin',
  dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: true,
  default_browse_path: root,
});
writeCloudIdentity({
  device_id: 'p467-host',
  host_id: 'p467-host',
  device_token: 'p467-isolated-token',
  host_credential: 'p467-isolated-token',
  backend_url: 'http://127.0.0.1:1',
  cloud_registration_state: 'registered',
});

// The flag defaults to off and has no Preferences control.
assert.equal(getDefaultConfig()[FLAG], false);
assert.equal(readConfig()[FLAG], false);
writeDebugConfig({ debug_preferences_panel_enabled: true });
assert.ok(!buildDebugOptionsPayload().entries.some((row) => row.key === FLAG));
assert.throws(() => updateDebugOptions({ [FLAG]: true }), /Unsupported debug option/);
writeDebugConfig({ debug_preferences_panel_enabled: false });

// Only bounded fields survive; request paths and error text are never kept.
const finished = {
  event_type: 'session_setup_provider_check_request',
  stage: 'finished',
  load_id: 'load-1',
  request_name: 'dev_preferences',
  started_at: '2026-11-05T01:02:03.004Z',
  finished_at: '2026-11-05T01:02:15.104Z',
  duration_ms: 12100,
  selected_path: 'webrtc',
  dispatched_paths: 'bootstrap-webrtc',
  result: 'failed',
  error_code: 'TypeError',
  app_entry: 'foregrounded',
  since_app_entry_ms: 900,
  page_visibility_state: 'visible',
};
const normalized = normalizeBrowserTransportDiagnostic({
  ...finished,
  request_path: '/session/status?session_id=secret',
  message: 'secret text',
  request_name: finished.request_name,
});
assert.deepEqual(normalized, { ...finished, source: 'browser' });
assert.equal(normalizeBrowserTransportDiagnostic({ ...finished, started_at: 'not a time' }).started_at, undefined);
assert.ok(!BROWSER_DIAGNOSTIC_EVENT_TYPES.has(finished.event_type), 'not a connection lifecycle event');

// The records stay on the Host: no lifecycle transition and no Cloud diagnostic.
const service = new ManagedWebRtcSignalingService({ cloudDiagnosticReportingEnabled: true });
const recorded = [];
service.diagnostic = (event) => recorded.push(event);
service.recordBrowserDiagnostic('hash', finished);
assert.equal(recorded.length, 1);
assert.equal(service.recentTransitions.length, 0);
assert.equal(service.cloudDiagnosticPayload(recorded[0]), null);

const env = { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: '1', OYSTERUN_REPO_ROOT: join(here, '..') };
const child = spawn(process.execPath, ['server.mjs'], { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk; });
child.stderr.on('data', (chunk) => { logs += chunk; });
const base = `http://127.0.0.1:${port}`;
const report = (token) =>
  fetch(`${base}/connectivity/webrtc/diagnostic`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, origin: base },
    body: JSON.stringify({ client_instance_id: 'p467-client', event: finished }),
  });
const pageFlag = async () => {
  const page = await (await fetch(`${base}/app/session-setup`)).text();
  return /id="host-session-setup-provider-check-diagnostics-json" type="application\/json">(true|false)</.exec(page)?.[1];
};
const logLines = () => logs.split('\n').filter((line) => line.includes('session_setup_provider_check_request'));

try {
  let ready = false;
  for (let attempt = 0; attempt < 150 && !ready; attempt += 1) {
    try { ready = (await fetch(`${base}/health`)).ok; } catch {}
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, logs);
  const login = await (await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  })).json();
  assert.ok(login.token, 'dashboard login');

  assert.equal(await pageFlag(), 'false');
  const ignored = await report(login.token);
  assert.equal(ignored.status, 202);
  assert.equal((await ignored.json()).status, 'session_setup_provider_check_diagnostics_disabled');
  assert.deepEqual(logLines(), []);

  writeDebugConfig({ [FLAG]: true });
  assert.equal(await pageFlag(), 'true', 'a reload picks the flag up without a Host restart');
  const accepted = await report(login.token);
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.json()).status, 'managed_webrtc_diagnostic_recorded');
  for (let attempt = 0; attempt < 50 && logLines().length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const line = logLines()[0];
  assert.ok(line?.startsWith('[managed-webrtc] '), logs);
  const record = JSON.parse(line.slice('[managed-webrtc] '.length));
  const { at, event_type: eventType, ...rest } = record;
  assert.ok(Number.isFinite(Date.parse(at)));
  assert.equal(eventType, finished.event_type);
  const { event_type: _expectedType, ...expected } = finished;
  // P453/P463: the log line also names the exact browser client, as a hash of its reference.
  assert.deepEqual(rest, {
    ...expected,
    source: 'browser',
    client_reference_hash: hashBrowserClientReference(login.token, 'p467-client'),
  });
  console.log('P467 Host diagnostics: PASS');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  rmSync(root, { recursive: true, force: true });
}
