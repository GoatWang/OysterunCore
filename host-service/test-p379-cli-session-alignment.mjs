import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from './cli-test-route.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtempSync, mkdirSync, symlinkSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchProductCommand, runProductCli } from './cli/product-cli.mjs';
import { BrowserRootProjectIndex } from './browser-root-project-index.mjs';
import { saveSessionRecord, getSessionHistory } from './session-history.mjs';
import { SessionManager } from './session-manager.mjs';
import { EventEmitter } from 'node:events';
const root = mkdtempSync(join(tmpdir(), 'p379-unit-'));
after(() => rmSync(root, { recursive: true, force: true }));
const response = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
const env = { ...process.env, OYSTERUN_HOST_ORIGIN: 'http://127.0.0.1:1', OYSTERUN_CAPABILITY_TOKEN: 'fixture', OYSTERUN_SESSION_ID: 'caller' };
const settings = [
  { provider: 'claude', permission_mode: 'acceptEdits', model: 'sonnet', reasoning_effort: 'high' },
  { provider: 'codex', approval_policy: 'on-request', sandbox_mode: 'workspace-write', model: 'gpt-6-astra', reasoning_effort: 'medium' },
  { provider: 'xai', approval_policy: 'always-approve', model: 'grok-code-fast-1', reasoning_effort: 'auto' },
];
for (const config of settings) {
  test(`${config.provider}: CLI start/resume installs Skills and preserves saved settings`, async () => {
    const record = { session_id: `saved-${config.provider}`, session_name: config.provider, agent_id: config.provider,
      agent_folder: root, runtime: config.provider, ...config };
    saveSessionRecord(record);
    const stored = getSessionHistory().find(r => r.session_id === record.session_id);
    const calls = [];
    const fetchFn = async (url, init) => { calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      return response(url.endsWith('/sessions/history') ? { sessions: [stored] } : { status: 'ok' }); };
    await dispatchProductCommand({ transport: FETCH_ROUTE, module: 'sessions', action: 'start', rest: [], options: { agentId: config.provider, provider: config.provider, clearTags: true }, env, fetchFn });
    assert.equal(calls.at(-1).body.install_oysterun_skills, true);
    await dispatchProductCommand({ transport: FETCH_ROUTE, module: 'sessions', action: 'resume', rest: [], options: { sessionId: record.session_id }, env, fetchFn });
    const body = calls.at(-1).body;
    assert.equal(body.install_oysterun_skills, true);
    for (const [field,value] of Object.entries(config)) assert.equal(body[field], value, field);
    assert.equal(body.confirm, undefined);
    // The existing installer runs before the provider for the CLI's actual flag.
    const folder = join(root, config.provider); mkdirSync(folder);
    const skillRoot = join(folder, config.provider === 'xai' ? '.grok' : `.${config.provider}`, 'skills/Oysterun');
    const adapter = { providerId: config.provider, supportsResume: () => true, killSession(session) { session.alive=false;queueMicrotask(()=>session.emit('exit',0,null)); }, startSession(opts) {
      assert.ok(existsSync(join(skillRoot, 'modules/oysterun-sessions/SKILL.md')));
      const session = new EventEmitter(); Object.assign(session, { id: opts.sessionId, provider: config.provider, cwd: opts.cwd, agentId: opts.agentId, alive: true, ready: false, send() {}, kill() { this.alive = false; } }); return session;
    } };
    const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter, codexAdapter: adapter, xaiAdapter: adapter, getCurrentConfig:()=>({}), providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
    manager.start({ agentId: config.provider, cwd: folder, provider: config.provider, sessionId: `install-${config.provider}`, installOysterunSkills: body.install_oysterun_skills });
    assert.ok(readFileSync(join(skillRoot,'modules/oysterun-telegram/SKILL.md'),'utf8').includes('--persist-config true'));
    await manager.killSession(`install-${config.provider}`);
  });
}
test('legacy Grok resume gets shared ordinary policy; explicit overrides remain explicit', async () => {
  let body;
  const record = { session_id: 'old', agent_id: 'old', runtime: 'xai', model: 'grok-code-fast-1' };
  const fetchFn = async (url, init) => { if(init.body) body = JSON.parse(init.body); return response(url.endsWith('/sessions/history') ? {sessions:[record]} : {}); };
  await dispatchProductCommand({ transport: FETCH_ROUTE, module:'sessions',action:'resume',rest:[],options:{sessionId:'old'},env,fetchFn });
  assert.equal(body.approval_policy,'always-approve');
  record.approval_policy='always-approve';
  await dispatchProductCommand({ transport: FETCH_ROUTE, module:'sessions',action:'resume',rest:[],options:{sessionId:'old',approvalPolicy:'manual'},env,fetchFn });
  assert.equal(body.approval_policy,'manual');
});
test('uninitialized folder lookup retains direct-child, symlink and collision boundaries', () => {
  const browse=join(root,'browse');mkdirSync(browse);const folder=join(browse,'New Project');mkdirSync(folder);
  const index=new BrowserRootProjectIndex({resolveRoot:()=>browse});index.refresh({reason:'test'});
  assert.equal(index.resolveSessionStartFolder('new-project'),folder);
  assert.equal(existsSync(join(folder,'.oysterun')),false,'resolution itself does not initialize');
  assert.throws(()=>index.resolveSessionStartFolder('missing'),e=>e.code==='agent_folder_missing');
  symlinkSync(folder,join(browse,'Link'));assert.throws(()=>index.resolveSessionStartFolder('link'),e=>e.code==='agent_folder_missing');
  mkdirSync(join(browse,'New-Project'));assert.throws(()=>index.resolveSessionStartFolder('new-project'),e=>e.code==='browser_root_project_id_collision');
  assert.throws(()=>index.resolveSessionStartFolder('../outside'),e=>e.code==='agent_folder_missing');
  const bad=join(browse,'Bad');mkdirSync(bad);symlinkSync(root,join(bad,'.oysterun'));
  assert.throws(()=>index.resolveSessionStartFolder('bad'));
});
test('Telegram help advertises save flags and forwards both true and false', async () => {
  for(const action of ['enable','disable','update']) {
    let out='';assert.equal(await runProductCli({ transport: FETCH_ROUTE,argv:['sessions','telegram',action,'--help'],env,stdout:{write:s=>out+=s},stderr:{write(){}},fetchFn:()=>{throw Error('help requested network');}}),0);
    assert.ok(out.includes('--persist-config'));assert.ok(out.includes('--persist-shared-config'));assert.ok(out.includes('--update-config'));
    for(const value of ['true','false']) {
      let body;await dispatchProductCommand({ transport: FETCH_ROUTE,module:'sessions',action:'telegram',rest:[action],options:{sessionId:'target',persistConfig:value},env,fetchFn:async(url,init)=>{body=JSON.parse(init.body);return response({});}});
      assert.equal(body.persist_config,value==='true');
    }
  }
  const source=readFileSync(new URL('../dev/client/web-chat/src/app/features/room/CommandAutocomplete.tsx',import.meta.url),'utf8');
  // P641 moved the Skill command list and the inserted Skill path into OysterunSkillSlashCommand.ts.
  const skillCommands=readFileSync(new URL('../dev/client/web-chat/src/oysterun/OysterunSkillSlashCommand.ts',import.meta.url),'utf8');
  assert.ok(skillCommands.includes("['oysterun_telegram_skill', 'oysterun-telegram']"));
  assert.ok(source.includes('const ROUTE_C_OYSTERUN_SKILL_HELPERS = OYSTERUN_SKILL_SLASH_COMMANDS;'));
  assert.ok(source.includes('...ROUTE_C_OYSTERUN_SKILL_HELPERS.map'));
  assert.ok(source.includes('const productSkillRoot = getOysterunBootstrappedProductSkillRoot();'));assert.ok(source.includes('...getOysterunSkillHelperCandidates(productSkillRoot)'));
  assert.ok(skillCommands.includes('@${productSkillRoot}/modules/${skillName}/SKILL.md'));
  assert.ok(source.includes('insertText: getOysterunSkillPathInsertText(productSkillRoot, skillName),'));
});
