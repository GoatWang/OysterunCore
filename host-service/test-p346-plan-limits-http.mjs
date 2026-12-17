// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p346-limits-http-'));
const folder = join(root, 'agent'); mkdirSync(join(folder,'.oysterun'),{recursive:true}); writeFileSync(join(folder,'.oysterun/config.json'),'{}');
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
const { writeConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
const port = await new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const password = 'p346-limits-isolated-test';
writeConfig({ port, dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: false, default_browse_path: root, debug_fixture_provider_enabled: true, provider_command_intent: {claude:'disabled',codex:'disabled',xai:'disabled'} });
const env = { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_DEFAULT_BROWSE_PATH: root, OYSTERUN_BOUNDARY_TEST: '1', OYSTERUN_REPO_ROOT: join(here, '..') };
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
  const login = await request('/auth/login', 'POST', { username: 'admin', password });
  assert.equal(login.status, 200); const token = login.body.token;
  assert.equal((await request('/usage/plan-limits')).status, 401);
  assert.equal((await request('/usage/plan-limits', 'GET', undefined, 'invalid')).status, 401);
  assert.equal((await request('/usage/statistics')).status, 401);
  for (const [range, interval] of [['today','hour'],['week','day'],['month','week'],['year','month']]) {
    const stats = await request(`/usage/statistics?range=${range}&interval=${interval}&group=folder`, 'GET', undefined, token);
    assert.equal(stats.status,200); assert.equal(stats.body.range,range); assert.equal(stats.body.interval,interval);
    assert.equal(stats.body.group,'folder'); assert.equal(stats.body.providers.length,5); assert.ok(stats.body.timezone);
    assert.equal(stats.body.totals.turns,0); assert.ok(stats.body.recorded_since);
  }
  assert.equal((await request('/usage/statistics?range=week&interval=hour','GET',undefined,token)).status,400);
  const first = await request('/usage/plan-limits', 'GET', undefined, token);
  assert.equal(first.status, 200);
  assert.equal(first.body.providers.length, 5);
  assert.ok(first.body.providers.every(row => row.status === 'no_data' && row.reason === 'provider_unavailable'));
  const cached = await request('/usage/plan-limits?force=true', 'GET', undefined, token);
  assert.deepEqual(cached.body, first.body, 'clients cannot bypass the shared cache');
  const { default: Database } = await import('better-sqlite3');
  const { getHostDbPath } = await import('./config.mjs');
  const db = new Database(getHostDbPath(), {readonly:true});
  assert.equal(db.prepare('SELECT count(*) n FROM usage_turn').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM limit_snapshot').get().n, 5);
  db.close();
  console.log('P346 dashboard API PASS: auth enforced, shared cache retained, snapshots saved, no usage turns');
} finally {
  child.kill('SIGTERM');
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  rmSync(root, { recursive: true, force: true });
}
