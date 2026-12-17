// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p394-http-'));
const folder = join(root, 'agent'); mkdirSync(join(folder,'.oysterun'),{recursive:true}); writeFileSync(join(folder,'.oysterun/config.json'),'{}');
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
const { writeConfig, writeDebugConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
const port = await new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const password = 'p394-isolated-test';
writeConfig({ port, dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: false, default_browse_path: root, debug_fixture_provider_enabled: true });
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
  const { writeProviderModelParams } = await import('./provider-model-params.mjs');
  writeProviderModelParams({provider_models:{codex:{models:[{id:'gpt-5.5',reasoningEffortOptions:['low'],defaultReasoningEffort:'low'}]}}});
  const { dispatchProductCommand } = await import('./cli/product-cli.mjs');
  const options = { host: base, token };
  const setup = {provider:'codex',model:'gpt-5.5',reasoning_effort:'low',approval_policy:'never',agent_folder:folder,cwd:folder};
  const tomorrow = new Date(Date.now()+86400000).toISOString();
  const end = new Date(Date.now()+172800000).toISOString();
  const created = await dispatchProductCommand({module:'scheduler',action:'create',rest:[],options:{...options,title:'P394 HTTP',prompt:'P394 HTTP',agentId:'agent',targetKind:'setup_snapshot',frequency:'daily',time:'09:00',timezone:'UTC',enabled:true,startAt:tomorrow,endAt:end,setupSnapshot:JSON.stringify(setup)},env:{}});
  const id = created.schedule.id; assert.equal(created.schedule.start_at,tomorrow);assert.equal(created.schedule.end_at,end);
  const get = await request('/scheduler/schedules/'+id,'GET',undefined,token);assert.equal(get.body.schedule.end_at,end);
  const list=await request('/scheduler/schedules','GET',undefined,token);assert.ok(list.body.schedules.some(row=>row.id===id && row.end_at===end));
  for (const payload of [{end_at:'invalid'},{end_at:'2000-01-01T00:00:00Z'},{start_at:'invalid'}]) {
    const invalid=await request('/scheduler/schedules/'+id,'PATCH',payload,token);assert.equal(invalid.status,400,JSON.stringify(invalid.body));
  }
  const cleared=await request('/scheduler/schedules/'+id,'PATCH',{end_at:null},token);assert.equal(cleared.status,200);assert.equal(cleared.body.schedule.end_at,null);assert.equal(cleared.body.schedule.start_at,tomorrow);
  console.log('P394 HTTP/CLI PASS: bounds create/get/list, shared validation and web/API clear preserves start');

} finally {
  child.kill('SIGTERM');
  await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  rmSync(root, { recursive: true, force: true });
}
