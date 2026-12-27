// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Database from 'better-sqlite3';

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'p370-'));
const config = join(root, 'host');
const agents = join(root, 'agents');
mkdirSync(agents);
const binDir=join(root,'bin');mkdirSync(binDir);const providerLog=join(root,'provider-requests.jsonl');
function writeExecutable(name, body) {
  const path = join(binDir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

// Shared JSON-RPC line loop for the fakes; every request is appended to the log.
const rpcLoop = `
const { appendFileSync } = require("fs");
const log = (entry) => appendFileSync(${JSON.stringify(providerLog)}, JSON.stringify(entry) + "\\n");
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
let buffer = "";
function serve(provider, handle) {
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (!message.method) continue;
      log({ provider, pid: process.pid, argv: process.argv.slice(2), method: message.method, params: message.params ?? null });
      handle(message);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
`;

const fakeCodex = writeExecutable(
  "codex",
  `${rpcLoop}
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\\n"); process.exit(0); }
let threadSeq = 0, turnSeq = 0;
serve("codex", (message) => {
  const { id, method, params } = message;
  if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
  if (method === "thread/start") return respond(id, { thread: { id: "p370-thread-" + (++threadSeq) } });
  if (method === "thread/resume") return respond(id, { thread: { id: params.threadId }, initialTurnsPage: { data: [] } });
  if (method === "turn/start") {
    const threadId = params.threadId, turnId = "p370-turn-" + (++turnSeq);
    respond(id, { turn: { id: turnId, status: "inProgress" } });
    setTimeout(() => write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } }), 5);
    setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error: {message:"P370 provider failure visible in Chat"} } } }), 15);
    return;
  }
  respond(id, method === "model/list" ? { data: [] } : {});
});
`
);


const fakeGrok = writeExecutable(
  "grok",
  `${rpcLoop}
if (process.argv.includes("--version")) { process.stdout.write("grok 1.0.50\\n"); process.exit(0); }
let providerSessionId = "p333-grok-session";
serve("xai", (message) => {
  const { id, method, params } = message;
  if (!Object.prototype.hasOwnProperty.call(message, "id")) return;
  if (method === "initialize") return respond(id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: "cached_token", name: "Cached token" }] });
  if (method === "session/new" || method === "session/load") {
    providerSessionId = params?.sessionId || providerSessionId;
    return respond(id, method === "session/new" ? { sessionId: providerSessionId } : {});
  }
  if (method === "session/set_config_option") return respond(id, { configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: params?.value, options: [{ value: params?.value, name: params?.value }] }] });
  if (method === "session/prompt") {
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: providerSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" } } } });
    return setTimeout(() => respond(id, { stopReason: "end_turn" }), 5);
  }
  respond(id, {});
});
`
);

process.env.OYSTERUN_CONFIG_DIR = config;
const { writeConfig } = await import('./config.mjs');
const { hashDashboardPassword } = await import('./dashboard-password.mjs');
writeConfig({ dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword('p370-fixture'),
  default_browse_path: agents, debug_fixture_provider_enabled: true, grok_command: fakeGrok, codex_command: fakeCodex,
  device_id: 'p370-boundary', device_token: 'p370-boundary-credential', cloud_registration_state: 'registered' });
const { writeProviderModelParams } = await import('./provider-model-params.mjs');
writeProviderModelParams({provider_models:{codex:{models:[{id:'p370-codex',reasoningEffortOptions:[],isDefault:true}]},xai:{source:'p370_fixture',models:[{id:'grok-code-fast-1',label:'Grok fixture',reasoningEffortOptions:[],defaultReasoningEffort:null,hidden:false,isDefault:true}]}}},{configDir:config});
const port = await new Promise(resolve => {
  const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, OYSTERUN_CONFIG_DIR: config, OYSTERUN_PORT: String(port), OYSTERUN_DEFAULT_BROWSE_PATH: agents,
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
async function cli(args, success = true) {
  return await new Promise((resolve,reject) => {
    const child=spawn(process.execPath,[join(here,'../bin/oysterun.mjs'),...args,'--host',origin,'--token',token,'--json'],{env,stdio:['ignore','pipe','pipe']});
    let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
    child.on('error',reject);child.on('exit',code=>{try{assert.equal(code,success?0:2,err);resolve(JSON.parse(success?out:err));}catch(e){reject(e);}});
  });
}
await test('P370 CLI and web folder paths, initialization and Telegram persistence', async () => {
  try {
    await wait('health',async()=>(await fetch(origin+'/health')).ok);
    token=(await request('/auth/login',{username:'admin',password:'p370-fixture'})).token;
    const cliFolder=join(agents,'Fresh CLI');mkdirSync(cliFolder);
    assert.equal(existsSync(join(cliFolder,'.oysterun')),false);
    const started=(await cli(['sessions','start','--agent-id','fresh-cli','--provider','debug-fixture','--model','0.5s','--session-name','P370 CLI','--clear-tags'])).result;
    assert.equal(started.agent_folder,cliFolder);
    assert.ok(existsSync(join(cliFolder,'.oysterun/config.json')));
    const sid=started.session_id;
    // Existing save semantics: runtime-only change leaves disk alone, save writes the field.
    const configPath=join(cliFolder,'.oysterun/config.json');const before=readFileSync(configPath,'utf8');
    await cli(['sessions','telegram','update','--session-id',sid,'--telegram-enabled','false','--telegram-send-tool-messages','false','--persist-config','false']);
    assert.equal(readFileSync(configPath,'utf8'),before);
    await cli(['sessions','telegram','update','--session-id',sid,'--telegram-enabled','false','--telegram-send-tool-messages','false','--persist-config','true']);
    const saved=JSON.parse(readFileSync(configPath,'utf8'));assert.equal(saved.telegram.enabled,false);assert.equal(saved.telegram.send_tool_messages,false);
    const savedBytes=readFileSync(configPath,'utf8');await cli(['sessions','telegram','disable','--session-id',sid,'--persist-config','false']);assert.equal(readFileSync(configPath,'utf8'),savedBytes);
    const webFolder=join(agents,'Fresh Web');mkdirSync(webFolder);
    const payload={agent_id:'fresh-web',agent_folder:webFolder,provider:'debug-fixture',model:'0.5s',reasoning_effort:null,session_name:'P370 Web',install_oysterun_skills:false};
    // Same config-save then start requests emitted by the unchanged web form.
    const configResponse=await fetch(origin+'/agent/config',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    assert.equal(configResponse.status,200,await configResponse.text());
    const web=await request('/session/start',payload);assert.equal(web.agent_folder,webFolder);assert.ok(existsSync(join(webFolder,'.oysterun/config.json')));
    // CLI inferred and explicit paths plus web start all refuse absent folders, without creation.
    for(const explicit of [false,true]) {
      const missing=join(agents,explicit?'missing-explicit':'missing-inferred');
      const fail=await cli(['sessions','start','--agent-id',explicit?'missing-explicit':'missing-inferred','--provider','debug-fixture','--model','0.5s','--clear-tags',...(explicit?['--agent-folder',missing]:[])],false);
      assert.match(fail.error.message,/Agent folder does not exist/);assert.equal(existsSync(missing),false);
    }
    const missing=join(agents,'missing-web');const response=await fetch(origin+'/session/start',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({...payload,agent_folder:missing})});
    assert.equal(response.status,400);const error=await response.json();assert.equal(error.code,'agent_folder_missing');assert.equal(error.error,'Agent folder does not exist.');assert.equal(existsSync(missing),false);
    const emptyResponse=await fetch(origin+'/session/start',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({...payload,model:''})});
    assert.equal(emptyResponse.status,400);assert.match((await emptyResponse.json()).error,/No available models/);
    const grokWebFolder=join(agents,'Grok Web');mkdirSync(grokWebFolder);
    const noEffortPayload={agent_id:'grok-web',agent_folder:grokWebFolder,provider:'xai',model:'grok-code-fast-1',session_name:'P370 Grok Web',approval_policy:'always-approve'};
    const saveGrok=await fetch(origin+'/agent/config',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(noEffortPayload)});
    assert.equal(saveGrok.status,200,await saveGrok.text());
    const gw=await request('/session/start',noEffortPayload);assert.equal(gw.reasoning_effort,null);
    const gc=JSON.parse(readFileSync(join(grokWebFolder,'.oysterun/config.json'),'utf8'));assert.equal(gc.interface.permission_mode,undefined);assert.equal(gc.interface.search_enabled,undefined);
    await cli(['sessions','stop','--session-id',gw.session_id,'--confirm']);
    const list=await request('/sessions');assert.equal(list.sessions.length,2,'failed starts create no Session');
    await cli(['sessions','stop','--session-id',sid,'--confirm']);await cli(['sessions','stop','--session-id',web.session_id,'--confirm']);
    const grokFolder=join(agents,'Fresh Grok');mkdirSync(grokFolder);
    const grok=(await cli(['sessions','start','--agent-id','fresh-grok','--provider','xai','--model','grok-code-fast-1','--approval-policy','always-approve','--session-name','P370 Grok','--clear-tags'])).result;
    const skill=join(grokFolder,'.grok/skills/Oysterun/modules/oysterun-sessions/SKILL.md');assert.ok(existsSync(skill));
    await cli(['chat','send','--session-id',grok.session_id,'--text','P370 fixture']);
    await wait('Grok completion',async()=>{const recent=(await cli(['chat','recent','--session-id',grok.session_id,'--limit','10'])).result;return recent.messages.some(m=>m.provider_completion_state==='turn_completed');});
    await cli(['sessions','stop','--session-id',grok.session_id,'--confirm']);
    rmSync(join(grokFolder,'.grok/skills/Oysterun'),{recursive:true});
    const resumed=(await cli(['sessions','resume','--session-id',grok.session_id])).result;
    assert.equal(resumed.provider,'xai');assert.equal(resumed.model,'grok-code-fast-1');assert.equal(resumed.approval_policy,'always-approve');assert.ok(existsSync(skill),'resume reinstalls Skills by default');
    const requests=readFileSync(providerLog,'utf8').trim().split('\n').map(JSON.parse);assert.ok(requests.some(r=>r.provider==='xai'&&r.method==='session/load'));
    await cli(['sessions','stop','--session-id',grok.session_id,'--confirm']);
    const codexFolder=join(agents,'Codex Failure');mkdirSync(codexFolder);
    const failed=(await cli(['sessions','start','--agent-id','codex-failure','--provider','codex','--model','p370-codex','--approval-policy','never','--session-name','P370 Codex failure','--clear-tags'])).result;
    await cli(['chat','send','--session-id',failed.session_id,'--text','Fail this fixture turn']);
    const errorMessage=await wait('committed Codex error in Chat',async()=>{
      const result=(await cli(['chat','recent','--session-id',failed.session_id,'--limit','20'])).result;
      return result.messages.find(m=>JSON.stringify(m).includes('P370 provider failure visible in Chat'));
    });
    assert.ok(errorMessage);
    await cli(['sessions','stop','--session-id',failed.session_id,'--confirm']);
    console.log('PASS CLI no-marker folder initialization; web config/save/start; missing CLI+web folders rejected; Telegram runtime-only/save behavior');
  } catch(error) { console.error(logs.slice(-10000)); throw error; } finally {
    const exit=new Promise(r=>host.once('exit',r));host.kill('SIGTERM');if(host.exitCode===null)await exit;rmSync(root,{recursive:true,force:true});
  }
});
