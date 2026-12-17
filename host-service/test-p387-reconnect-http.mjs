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
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p387-'));
const config = join(root, 'host');
const agents = join(root, 'agents');
mkdirSync(agents);
process.env.OYSTERUN_CONFIG_DIR = config;
const { writeConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
writeConfig({ dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword('p387-fixture'),
  default_browse_path: agents, debug_fixture_provider_enabled: true,
  device_id: 'p387-boundary', device_token: 'p387-boundary-credential', cloud_registration_state: 'registered' });
const port = await new Promise(resolve => {
  const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, OYSTERUN_CONFIG_DIR: config, OYSTERUN_PORT: String(port), OYSTERUN_DEFAULT_BROWSE_PATH: agents,
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(config, 'matrix/homeserver.db'),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(config, 'matrix/media'), OYSTERUN_BOUNDARY_TEST: '1',
  OYSTERUN_REPO_ROOT: join(here, '..') };
let logs = '';
let host = spawn(process.execPath, ['server.mjs'], { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

const sockets=[];
async function connect(sid,mode) {
 const frames=[];
 const ws=new WebSocket(origin.replace('http','ws')+'/session/stream?session_id='+sid+(mode===null?'':'&replay='+mode),{
  headers:{Cookie:'oysterun_dashboard_token='+encodeURIComponent(token)}
 });
 sockets.push(ws);ws.on('message',raw=>frames.push(JSON.parse(raw.toString())));
 await wait('WebSocket handshake',()=>frames.some(f=>f.type==='status'));
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('pong timeout')),3000);ws.once('pong',()=>{clearTimeout(timer);resolve();});ws.ping();});
 return {ws,frames};
}
await test('P387 live events, no buffered replay, Matrix reconnect and Host restart',async()=>{
 try {
  await wait('health',async()=>(await fetch(origin+'/health')).ok);
  token=(await request('/auth/login',{username:'admin',password:'p387-fixture'})).token;
  const start=await request('/session/start',{agent_id:'p387',agent_folder:agents,session_name:'P387',provider:'debug-fixture',model:'0.5s'});
  const sid=start.session_id;
  const live=await connect(sid,'off');
  await cliSend(sid,'P387_FIRST');await completed(sid,1);
  await wait('live user event',()=>JSON.stringify(live.frames).includes('P387_FIRST'));
  live.ws.close();
  const before=await request('/session/messages?session_id='+sid+'&limit=100');
  assert.ok(before.messages.some(m=>(m.content||m.text)==='P387_FIRST'));
  for(const mode of [null,'all','off']) {
   const reconnected=await connect(sid,mode);
   assert.ok(!JSON.stringify(reconnected.frames).includes('P387_FIRST'),'no transcript replay for '+mode);
   const after=await request('/session/messages?session_id='+sid+'&limit=100');
   assert.deepEqual(after.messages,before.messages,'Matrix supplies identical transcript after reconnect');
   reconnected.ws.close();
  }
  const second=await connect(sid,'off');await cliSend(sid,'P387_SECOND');await completed(sid,2);
  await wait('new live event after reconnect',()=>JSON.stringify(second.frames).includes('P387_SECOND'));second.ws.close();
  const missing=await fetch(origin+'/session/history?session_id='+sid,{headers:{Authorization:'Bearer '+token}});assert.equal(missing.status,404);
  await request('/session/stop',{session_id:sid});
  const final=await request('/session/messages?session_id='+sid+'&limit=100');
  const exited=new Promise(r=>host.once('exit',r));host.kill('SIGTERM');await exited;
  host=spawn(process.execPath,['server.mjs'],{cwd:here,env,stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>logs+=b);host.stderr.on('data',b=>logs+=b);
  await wait('restarted health',async()=>(await fetch(origin+'/health')).ok);
  token=(await request('/auth/login',{username:'admin',password:'p387-fixture'})).token;
  const restored=await request('/session/messages?session_id='+sid+'&limit=100');
  assert.deepEqual(restored.messages,final.messages,'all transcript events survive Host restart without buffers');
 } finally {
  for(const ws of sockets)ws.terminate();
  if(host.exitCode===null){const exited=new Promise(r=>host.once('exit',r));host.kill('SIGTERM');await exited;}
  rmSync(root,{recursive:true,force:true});
 }
});
