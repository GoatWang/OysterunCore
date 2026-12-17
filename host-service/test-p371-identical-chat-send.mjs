// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Database from 'better-sqlite3';

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p371-'));
const config = join(root, 'host');
const agents = join(root, 'agents');
mkdirSync(agents);
process.env.OYSTERUN_CONFIG_DIR = config;
const { writeConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
writeConfig({ dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword('p371-fixture'),
  default_browse_path: agents, debug_fixture_provider_enabled: true,
  device_id: 'p371-boundary', device_token: 'p371-boundary-credential', cloud_registration_state: 'registered' });
const port = await new Promise(resolve => {
  const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, OYSTERUN_CONFIG_DIR: config, OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(config, 'matrix/homeserver.db'),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(config, 'matrix/media'), OYSTERUN_BOUNDARY_TEST: '1',
  OYSTERUN_REPO_ROOT: join(here, '..') };
let logs = '';
const host = spawn(process.execPath, ['server.mjs'], { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
host.stdout.on('data', b => logs += b); host.stderr.on('data', b => logs += b);
async function wait(label, fn) {
  const end = Date.now() + 20000;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await new Promise(r => setTimeout(r, 40)); }
  throw Error(`Timed out: ${label}\n${logs.slice(-4000)}`);
}
let token;
async function request(path, body) {
  const r = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data;
}
async function cliSend(sid, text) {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, '../bin/oysterun.mjs'), 'chat', 'send',
      '--host', origin, '--token', token, '--session-id', sid, '--text', text, '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; child.stdout.on('data', b => out += b); child.stderr.on('data', b => err += b);
    child.on('error', reject); child.on('exit', code => { try { assert.equal(code, 0, err); resolve(JSON.parse(out).result); } catch(e) { reject(e); } });
  });
}
function rows(sid) {
  const db = new Database(join(config, 'matrix/homeserver.sqlite'), { readonly: true });
  try { return db.prepare(`SELECT event_id, content_json FROM matrix_events WHERE json_extract(content_json, '$."org.oysterun.semantic.v1".host_session_id') = ? ORDER BY stream_seq`).all(sid)
    .map(r => ({ id: r.event_id, ...JSON.parse(r.content_json) })); } finally { db.close(); }
}
const sem = r => r['org.oysterun.semantic.v1'] || {};
async function completed(sid, count) {
  return wait(`${count} completed turns`, () => {
    const all = rows(sid); const done = all.filter(r => sem(r).provider_completion_state === 'turn_completed');
    return new Set(done.map(r => sem(r).provider_turn_id)).size === count ? all : null;
  });
}
await test('P371: real CLI -> Host -> Matrix -> fixture provider, identity and retry transitions', async () => {
  try {
    await wait('health', async () => (await fetch(origin + '/health')).ok);
    token = (await request('/auth/login', { username: 'admin', password: 'p371-fixture' })).token;
    const start = async name => (await request('/session/start', { agent_id: name, agent_folder: agents,
      session_name: name, provider: 'debug-fixture', model: '0.5s' })).session_id;
    const sid = await start('p371');
    const text = 'P371 identical message';
    const first = await cliSend(sid, text);
    await completed(sid, 1);
    const second = await cliSend(sid, text);
    const all = await completed(sid, 2);
    assert.equal(first.status, 'queued'); assert.equal(second.status, 'queued');
    assert.notEqual(first.message_id, second.message_id);
    assert.notEqual(first.routec_matrix_user_event.txn_id, second.routec_matrix_user_event.txn_id);
    assert.equal(all.filter(r => sem(r).semantic_type === 'message.user' && r.body === text).length, 2);
    // Legacy callers without an ID, including concurrent sends, are distinct.
    const send = extra => request('/session/send', { session_id: sid, text, nickname: 'Owner', ...extra });
    const missing = await Promise.all([send({}), send({})]);
    assert.notEqual(missing[0].message_id, missing[1].message_id);
    await completed(sid, 4);
    // Concurrent explicit-ID retransmission and a completed retransmission execute once.
    const same = await Promise.all([send({ client_message_id: 'p371-retry' }), send({ client_message_id: 'p371-retry' })]);
    assert.deepEqual(same.map(r => r.status).sort(), ['duplicate', 'queued']);
    assert.equal(same[0].message_id, same[1].message_id);
    await completed(sid, 5);
    const retry = await send({ client_message_id: 'p371-retry' });
    assert.equal(retry.status, 'duplicate'); assert.equal(retry.message_id, same[0].message_id);
    assert.equal(rows(sid).filter(r => sem(r).semantic_type === 'message.user' && r.body === text).length, 5);
    // Reusing the same caller ID in another Session is independent.
    const other = await start('p371-other');
    const otherSend = await request('/session/send', { session_id: other, text, client_message_id: 'p371-retry' });
    assert.equal(otherSend.status, 'queued'); assert.notEqual(otherSend.message_id, retry.message_id);
    await completed(other, 1);
    console.log('Two CLI sends: two Matrix user messages and two completed provider turns; no-ID concurrent sends distinct; explicit-ID concurrent/completed retry duplicate; Session isolation PASS');
  } finally {
    const exit = new Promise(r => host.once('exit', r)); host.kill('SIGTERM'); await exit;
    rmSync(root, { recursive: true, force: true });
  }
});
