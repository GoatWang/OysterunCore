// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p356-http-'));
const folder = join(root, 'agent'); mkdirSync(folder);
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
const { writeConfig, writeDebugConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
const port = await new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const password = 'p356-isolated-test';
writeConfig({ port, dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: false, default_browse_path: root, debug_fixture_provider_enabled: true });
const env = { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: '1', OYSTERUN_REPO_ROOT: join(here, '..') };
const child = spawn(process.execPath, ['server.mjs'], { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => logs += b); child.stderr.on('data', b => logs += b);
const base = `http://127.0.0.1:${port}`;
async function request(path, method = 'GET', body, token) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(base + '/health')).ok) { ready = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(ready, logs);
  assert.equal((await request('/dev/debug-options')).status, 401);
  const login = await request('/auth/login', 'POST', { username: 'admin', password });
  assert.equal(login.status, 200); const token = login.body.token;
  assert.deepEqual((await request('/dev/debug-options', 'GET', undefined, token)).body, { enabled: false, entries: [] });
  assert.equal((await request('/dev/debug-options', 'PUT', { debug_telegram_mock_enabled: true }, token)).status, 403);
  writeDebugConfig({ debug_preferences_panel_enabled: true });
  const enabled = await request('/dev/debug-options', 'GET', undefined, token);
  assert.equal(enabled.body.enabled, true);
  assert.ok(enabled.body.entries.some(row => row.key === 'debug_telegram_mock_enabled'));
  assert.ok(enabled.body.entries.some(row => row.restart_needed));
  assert.ok(enabled.body.entries.find(row => row.key === 'provider_permission').impact.includes('Permissions'));
  assert.equal((await request('/dev/debug-options', 'PUT', { debug_preferences_panel_enabled: false }, token)).status, 400);
  const start = await request('/session/start', 'POST', { agent_id: 'p356-fixture', agent_folder: folder,
    session_name: 'P356 fixture', provider: 'debug-fixture', model: '0.5s', notifications_enabled: false }, token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const id = start.body.session_id;
  for (const value of [true, false, true]) {
    const saved = await request('/dev/debug-options', 'PUT', { debug_routec_internal_connectivity_status_bar_enabled: value }, token);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const bootstrap = await request('/routec/matrix/host-scoped-cinny-session-bootstrap', 'POST', {
      session_id: id, agent_id: 'p356-fixture',
      route: 'oysterun_host_scoped_cinny_session_bootstrap', session_route_source: 'clean_session_path',
      completed_turn_projection: { schema: 'local_turn_completion.v1', transport: 'matrix_unsigned' },
    }, token);
    assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
    assert.equal(bootstrap.body.routec_internal_connectivity_status_bar.enabled, value);
  }
  writeDebugConfig({ debug_preferences_panel_enabled: false });
  assert.equal((await request('/dev/debug-options', 'PUT', { debug_routec_internal_connectivity_status_bar_enabled: false }, token)).status, 403);
  const preferences = await request('/dev/preferences', 'GET', undefined, token);
  assert.equal(preferences.body.debug_options.enabled, false);
  console.log('P356 HTTP PASS: authentication, master gate, registry, protected master, existing Chat bootstrap true/false/true, stale write denied');
} finally {
  child.kill('SIGTERM');
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  rmSync(root, { recursive: true, force: true });
}
