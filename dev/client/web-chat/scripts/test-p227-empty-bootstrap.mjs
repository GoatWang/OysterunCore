import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, statSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { JSDOM } from 'jsdom';

const repo = resolve(import.meta.dirname, '../../../..');
const source = process.env.P227_SOURCE_ROOT || repo;
const fixtureRoot = process.env.P227_FIXTURE_ROOT || process.env.TMPDIR;
assert.ok(fixtureRoot && resolve(fixtureRoot) === resolve(process.env.TMPDIR), 'Explicit fixture root/TMPDIR binding required');
const root = join(fixtureRoot, 'p227-components');
assert.equal(existsSync(root), false, 'Fixture collision');
mkdirSync(root);
after(() => rmSync(root, { recursive: true, force: true }));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const checker = await import(join(source, 'dev/client/web-chat/scripts/check-routec-capacitor-bundle-parity.mjs'));
const helpUrl = 'https://oysterun.com/getting-started/en/index.html#install-oysterun-host';
let serial = 0;
function fixture() {
  const dir = join(root, String(++serial));
  const chat = join(dir, 'dev/client/web-chat');
  for (const part of ['scripts', 'capacitor-bootstrap', 'node_modules/jsqr/dist', 'ios/App/App/public', 'ios/App/CapApp-SPM']) mkdirSync(join(chat, part), { recursive: true });
  mkdirSync(join(dir, 'tool_scripts'), { recursive: true });
  mkdirSync(join(dir, 'static/site_source/manifests'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of ['write-routec-capacitor-config.mjs', 'routec-capacitor-host-origin.cjs', 'routec-capacitor-install-help.mjs', 'check-routec-capacitor-bundle-parity.mjs']) {
    const from = join(source, 'dev/client/web-chat/scripts', name);
    if (existsSync(from)) cpSync(from, join(chat, 'scripts', name));
  }
  cpSync(join(source, 'dev/client/web-chat/capacitor-bootstrap'), join(chat, 'capacitor-bootstrap'), { recursive: true });
  for (const name of ['public_site.json', 'host_install.json']) cpSync(join(source, 'static/site_source/manifests', name), join(dir, 'static/site_source/manifests', name));
  writeFileSync(join(chat, 'node_modules/jsqr/dist/jsQR.js'), 'window.jsQR = () => null;');
  const poison = join(dir, 'poison.json'); writeFileSync(poison, '{not JSON', { mode: 0o600 });
  const config = join(dir, 'task-config.json'); writeFileSync(config, JSON.stringify({ port: 12227, public_base_url: 'http://127.0.0.1:12227', display_name: 'Synthetic task' }), { mode: 0o600 });
  const env = Object.fromEntries(['USER', 'LOGNAME', 'PATH', 'TMPDIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  // Baseline resolver may fall back through os.homedir(); keep that fallback
  // inside the same synthetic fixture, including origin-only cases.
  env.HOME = dir;
  Object.assign(env, { OYSTERUN_NODE_BIN: process.execPath, OYSTERUN_CAPACITOR_RUNTIME_BOOTSTRAP: '1' });
  return { dir, chat, poison, config, env, run(extra = {}) { return spawnSync(process.execPath, [join(chat, 'scripts/write-routec-capacitor-config.mjs')], { env: { ...env, ...extra }, encoding: 'utf8' }); }, defaults() { const s = readFileSync(join(chat, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-config.js'), 'utf8'); return JSON.parse(s.match(/= (\{[\s\S]*\});/)[1]); } };
}

test('real generator empty policy ignores all inherited Host selectors and preserves poison bytes/mode', () => {
  const f = fixture(); const before = { hash: hash(f.poison), mode: statSync(f.poison).mode };
  const r = f.run({ OYSTERUN_CAPACITOR_BOOTSTRAP_MODE: 'empty-default', OYSTERUN_CAPACITOR_HOST_CONFIG: f.poison, OYSTERUN_CONFIG_DIR: f.dir, OYSTERUN_CAPACITOR_STACK: 'production', OYSTERUN_STACK: 'production', OYSTERUN_STACKS_DIR: f.dir, OYSTERUN_CAPACITOR_HOST_ORIGIN: 'https://review.oysterun.com', OYSTERUN_CAPACITOR_LOCAL_HOST: 'review.oysterun.com' });
  assert.equal(r.status, 0, r.stderr); const c = f.defaults();
  assert.equal(c.defaultHostOrigin, ''); assert.equal(c.defaultHostDisplayName, ''); assert.equal(c.hostOriginSource, 'runtime_bootstrap:no_default_host'); assert.equal(c.hostConfigPath, null); assert.equal(c.installHelpUrl, helpUrl);
  assert.deepEqual({ hash: hash(f.poison), mode: statSync(f.poison).mode }, before);
  assert.equal(JSON.parse(readFileSync(join(f.chat, 'capacitor.config.json'))).server.url, undefined);
});
test('real generator defaults empty even with inherited valid task config', () => {
  const f = fixture(); const r = f.run({ OYSTERUN_CAPACITOR_HOST_CONFIG: f.config }); assert.equal(r.status, 0, r.stderr); assert.equal(f.defaults().defaultHostOrigin, '');
});
test('explicit development preserves ordered task selection and origin-only has no unrelated display config', () => {
  const f = fixture(); let r = f.run({ OYSTERUN_CAPACITOR_BOOTSTRAP_MODE: 'development-host', OYSTERUN_CAPACITOR_HOST_CONFIG: f.config }); assert.equal(r.status, 0, r.stderr);
  assert.equal(f.defaults().defaultHostOrigin, 'http://127.0.0.1:12227'); assert.equal(f.defaults().defaultHostDisplayName, 'Synthetic task');
  r = f.run({ OYSTERUN_CAPACITOR_BOOTSTRAP_MODE: 'development-host', OYSTERUN_CAPACITOR_HOST_ORIGIN: 'https://task.invalid' }); assert.equal(r.status, 0, r.stderr); assert.equal(f.defaults().defaultHostDisplayName, '');
});
test('production identity rejects development policy before config writes', () => {
  for (const appId of ['com.example.oysteruncore', 'com.acme.oysterun', 'com.acme.oysterun.beta']) {
    const f = fixture();
    const r = f.run({ OYSTERUN_CAPACITOR_BOOTSTRAP_MODE: 'development-host', OYSTERUN_CAPACITOR_HOST_CONFIG: f.config, OYSTERUN_CAPACITOR_APP_ID: appId });
    assert.notEqual(r.status, 0, `${appId} must reject development-host`);
    assert.equal(existsSync(join(f.chat, 'capacitor.config.json')), false);
  }
});
test('production identity rejects direct generator mode before config writes', () => {
  const f=fixture();const r=f.run({OYSTERUN_CAPACITOR_RUNTIME_BOOTSTRAP:'0',OYSTERUN_CAPACITOR_HOST_CONFIG:f.config,OYSTERUN_CAPACITOR_APP_ID:'com.example.oysteruncore'});assert.notEqual(r.status,0);assert.equal(existsSync(join(f.chat,'capacitor.config.json')),false);
});

function policyFixture(override = {}, direct = false) {
  const f = fixture(); const defaults = { defaultHostOrigin: '', defaultHostDisplayName: '', defaultHostDisplayNameSource: 'runtime_bootstrap:no_default_host', hostOriginSource: 'runtime_bootstrap:no_default_host', hostConfigPath: null, installHelpUrl: helpUrl, ...override };
  const js = `window.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = ${JSON.stringify(defaults)};\n`;
  for (const dir of ['capacitor-bootstrap', 'ios/App/App/public']) writeFileSync(join(f.chat, dir, 'oysterun-capacitor-bootstrap-config.js'), js);
  // Only the matched fixture files participate, with no dependency copies.
  cpSync(join(f.chat, 'capacitor-bootstrap'), join(f.chat, 'ios/App/App/public'), { recursive: true });
  const configPath = join(f.chat, 'ios/App/App/capacitor.config.json'); writeFileSync(configPath, JSON.stringify(direct ? { webDir: 'dist', server: { url: 'https://task.invalid/app' } } : { webDir: 'capacitor-bootstrap', server: {} }));
  return { configPath, canonicalDir: join(f.chat, 'capacitor-bootstrap'), generatedDir: join(f.chat, 'ios/App/App/public'), requireEmptyDefault: true };
}
test('empty production bundle passes actual validator', () => { assert.equal(checker.checkCapacitorBundleParity(policyFixture()).status, 'passed'); });
for (const [name, values] of [
  ...['https://review.oysterun.com', 'http://localhost:12227', 'http://127.0.0.1:12227', 'https://task.tunnel.invalid', 'https://arbitrary.invalid'].map(url => [url, { defaultHostOrigin: url }]),
  ['name', { defaultHostDisplayName: 'Task' }], ['configPath', { hostConfigPath: '/private/task/config.json' }], ['source', { hostOriginSource: 'development-host' }], ['display source', { defaultHostDisplayNameSource: 'legacy' }], ['wrong help', { installHelpUrl: 'https://example.invalid' }], ['missing help', { installHelpUrl: undefined }], ['forged dev marker', { bootstrapMode: 'development-host', defaultHostOrigin: 'https://task.invalid' }],
]) test(`production validator rejects ${name} despite full source/generated byte parity`, () => { assert.throws(() => checker.checkCapacitorBundleParity(policyFixture(values)), /Production bootstrap/); });
test('production gate rejects direct mode; dev direct mode remains valid', () => { const f = policyFixture({}, true); assert.throws(() => checker.checkCapacitorBundleParity(f), /Production builds/); assert.equal(checker.checkCapacitorBundleParity({ ...f, requireEmptyDefault: false }).status, 'passed'); });
test('production gate rejects empty server.url property and executable config suffix',()=>{
  const f=policyFixture();writeFileSync(f.configPath,JSON.stringify({webDir:'capacitor-bootstrap',server:{url:''}}));assert.throws(()=>checker.checkCapacitorBundleParity(f),/Production builds/);
  writeFileSync(f.configPath,JSON.stringify({webDir:'capacitor-bootstrap',server:{}}));writeFileSync(join(f.generatedDir,'oysterun-capacitor-bootstrap-config.js'),'window.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = {}; throw new Error("must not execute");');assert.throws(()=>checker.checkCapacitorBundleParity(f),/generated JSON/);
});

function wrapperFixture() {
  const f = fixture(); cpSync(join(source, 'tool_scripts/sync_routec_capacitor_ios.sh'), join(f.dir, 'tool_scripts/sync_routec_capacitor_ios.sh'));
  const ledger = join(f.dir, 'ledger');
  writeFileSync(join(f.dir, 'tool_scripts/oysterun_service_common.sh'), `ROOT_DIR=${JSON.stringify(f.dir)}\nROUTEC_WEB_CHAT_DIR=${JSON.stringify(f.chat)}\nHOST_PORT_OVERRIDE=""; CONFIG_PATH=""; HOST_PORT=""\nrecord(){ echo "$1" >> ${JSON.stringify(ledger)}; }\nconfigure_stack_runtime(){ record resolve; CONFIG_PATH=${JSON.stringify(f.config)}; HOST_PORT=12227; }\nrequire_host_port_configured(){ record require-port; }\nensure_runtime_dirs(){ record mkdir; }\nsync_host_stack_port_config(){ record config-write; }\nresolve_command_path(){ echo ${JSON.stringify(process.execPath)}; }\nrequire_node_runtime(){ echo ${JSON.stringify(process.execPath)}; }\n`);
  const prefix = join(f.dir, 'prefix'); mkdirSync(prefix); writeFileSync(join(prefix, 'package.json'), '{"type":"commonjs"}');
  const npm = join(prefix, 'npm');
  writeFileSync(npm, `#!${process.execPath}\nconst fs=require('fs'),p=require('path'),cp=require('child_process'); const chat=${JSON.stringify(f.chat)}; const args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(ledger)},'npm:'+JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>k.startsWith('OYSTERUN_'))))+'\\n');\nif(args.join(' ')==='run cap:config:ios'){const r=cp.spawnSync(process.execPath,[p.join(chat,'scripts/write-routec-capacitor-config.mjs')],{env:process.env,stdio:'inherit'});process.exit(r.status)}\nif(args.join(' ')==='exec -- cap sync ios'){fs.cpSync(p.join(chat,'capacitor-bootstrap'),p.join(chat,'ios/App/App/public'),{recursive:true});fs.copyFileSync(p.join(chat,'capacitor.config.json'),p.join(chat,'ios/App/App/capacitor.config.json'));fs.writeFileSync(p.join(chat,'ios/App/CapApp-SPM/Package.swift'),[['App','app'],['Browser','browser'],['LocalNotifications','local-notifications'],['PushNotifications','push-notifications'],['StatusBar','status-bar']].map(([n,d])=>'.package(name: "Capacitor'+n+'", path: "/external/node_modules/@capacitor/'+d+'")').join('\\n'));process.exit(0)}throw Error('unexpected npm command');\n`, { mode: 0o755 });
  return { ...f, ledger, runWrapper(args) { return spawnSync('/bin/bash', [join(f.dir, 'tool_scripts/sync_routec_capacitor_ios.sh'), ...args], { env: { ...f.env, PATH: `${prefix}:${f.env.PATH}`, OYSTERUN_CAPACITOR_HOST_CONFIG: f.poison, OYSTERUN_CAPACITOR_HOST_ORIGIN: 'https://review.oysterun.com', OYSTERUN_CONFIG_DIR: f.dir, OYSTERUN_STACK: 'production', OYSTERUN_CAPACITOR_STACK: 'production', OYSTERUN_STACKS_DIR: f.dir }, encoding: 'utf8' }); } };
}
test('actual empty wrapper bypasses all Host owners and strips selectors from both npm children', () => {
  const f = wrapperFixture(); const before = { hash: hash(f.config), mode: statSync(f.config).mode, poison: hash(f.poison) };
  const r = f.runWrapper(['--empty-default', '--app-id', 'com.example.oysteruncore', '--app-name', 'Oysterun']); assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = readFileSync(f.ledger, 'utf8').trim().split('\n'); assert.equal(lines.length, 2);
  for (const line of lines) { const env = JSON.parse(line.slice(4)); for (const name of ['OYSTERUN_CAPACITOR_HOST_ORIGIN','OYSTERUN_CAPACITOR_HOST_CONFIG','OYSTERUN_CAPACITOR_STACK','OYSTERUN_CONFIG_DIR','OYSTERUN_STACK','OYSTERUN_STACKS_DIR']) assert.equal(env[name], undefined); }
  const packageSource = readFileSync(join(f.chat, 'ios/App/CapApp-SPM/Package.swift'), 'utf8');
  for (const [name, directory] of [['App','app'],['Browser','browser'],['LocalNotifications','local-notifications'],['PushNotifications','push-notifications'],['StatusBar','status-bar']]) {
    assert.match(packageSource, new RegExp(`Capacitor${name}", path: "\\.\\.\\/\\.\\.\\/\\.\\.\\/node_modules\\/@capacitor\\/${directory}`));
  }
  assert.doesNotMatch(packageSource, /\/external\/node_modules/);
  assert.deepEqual({ hash: hash(f.config), mode: statSync(f.config).mode, poison: hash(f.poison) }, before); assert.equal(f.defaults().defaultHostOrigin, '');
});
for (const arg of [['--stack','task'], ['--port','12227'], ['--origin','https://task.invalid'], ['--phone-host','task.invalid'], ['--host-app-direct'], ['--allow-localhost']]) test(`empty wrapper rejects mixed ${arg[0]} before any owner call`, () => { const f = wrapperFixture(); const r = f.runWrapper(['--empty-default', ...arg]); assert.notEqual(r.status, 0); assert.equal(existsSync(f.ledger), false); });
test('actual explicit development wrapper still selects synthetic task config', () => { const f = wrapperFixture(); const r = f.runWrapper(['--stack','task']); assert.equal(r.status, 0, r.stdout + r.stderr); assert.equal(f.defaults().defaultHostOrigin, 'http://127.0.0.1:12227'); });

function dom({ native = false, saved = null } = {}) {
  const html = readFileSync(join(source, 'dev/client/web-chat/capacitor-bootstrap/index.html'), 'utf8');
  const d = new JSDOM(html, { url: 'https://bootstrap.invalid', runScripts: 'outside-only' }); const w = d.window; const opened = [];
  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = { defaultHostOrigin: '', hostTargetStorageKey: 'oysterun.stage1.host_target.v1', installHelpUrl: helpUrl };
  w.Capacitor = { isNativePlatform: () => native, Plugins: { Browser: { open: async options => opened.push(options) } } };
  w.open = (...args) => { opened.push(args); return {}; }; w.setTimeout = () => 1; w.clearTimeout = () => {};
  w.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  if (saved) w.localStorage.setItem('oysterun.stage1.host_target.v1', saved);
  w.eval(readFileSync(join(source, 'dev/client/web-chat/capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8'));
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1]; w.eval(script);
  return { d, w, opened };
}
test('fresh connection surface exposes actual install action and native/browser external calls', async () => {
  for (const native of [false,true]) { const { d,w,opened } = dom({native}); for(let i=0;i<15;i++)await Promise.resolve();
    assert.equal(w.document.getElementById('host-url').value,'');
    // P805 Q2: fresh unauthenticated start opens the clean welcome screen first; manual form opens on demand.
    assert.equal(w.document.getElementById('account-entry-card').hidden,false);
    assert.equal(w.document.getElementById('connect-form').hidden,true);
    const welcomeInstall=w.document.getElementById('welcome-install-host-button');assert.ok(welcomeInstall);welcomeInstall.click();await Promise.resolve();assert.equal(opened.length,1);assert.equal(native?opened[0].url:opened[0][0],helpUrl);
    w.document.getElementById('welcome-use-password-btn').click();await Promise.resolve();
    assert.equal(w.document.getElementById('connect-form').hidden,false);
    const action=w.document.getElementById('install-host-button');assert.ok(action);action.click();await Promise.resolve();assert.equal(opened.length,2);assert.equal(native?opened[1].url:opened[1][0],helpUrl);d.window.close(); }
});
test('saved target wins over empty bundle without record rewrite', async () => { const saved=JSON.stringify([{direct_host_url:'https://task.invalid',display_name:'Task'}]);const {d,w}=dom({saved});for(let i=0;i<15;i++)await Promise.resolve();assert.equal(w.document.getElementById('host-url').value,'https://task.invalid');assert.equal(w.localStorage.getItem('oysterun.stage1.host_target.v1'),saved);d.window.close(); });
for (const [configuration, id, success] of [['Debug','com.example.oysteruncore',false],['Debug','com.acme.oysterun',false],['Debug','com.acme.oysterun.beta',false],['Release','com.example.oysteruncore.dev',false],['Release Beta','com.example.oysteruncore.dev',false],['Debug','com.example.oysteruncore.dev',true]]) test(`actual Xcode phase ${configuration}/${id} enforces native policy independent of generated dev marker`, () => {
  const f=policyFixture({bootstrapMode:'development-host',defaultHostOrigin:'https://task.invalid'});
  const chat=resolve(f.generatedDir,'../../../..');const dir=resolve(chat,'../../..');
  writeFileSync(join(dir,'tool_scripts/oysterun_service_common.sh'),`require_node_runtime(){ echo ${JSON.stringify(process.execPath)}; }\n`);
  const project=readFileSync(join(source,'dev/client/web-chat/ios/App/App.xcodeproj/project.pbxproj'),'utf8');
  const shell=JSON.parse('"'+project.match(/shellScript = "([\s\S]*?)";/)[1]+'"');
  const env=Object.fromEntries(['HOME','PATH','TMPDIR'].map(k=>[k,process.env[k]]));
  const result=spawnSync('/bin/bash',['-c',shell],{env:{...env,SRCROOT:join(chat,'ios/App'),CONFIGURATION:configuration,PRODUCT_BUNDLE_IDENTIFIER:id},encoding:'utf8'});
  assert.equal(result.status===0,success,result.stdout+result.stderr);
});

test('P839 iOS sync writes oysterun.sync.xcconfig without overwriting local signing overrides in oysterun.local.xcconfig', () => {
  const f = wrapperFixture();
  const localSigningPath = join(f.chat, 'ios/oysterun.local.xcconfig');
  const localSigningContent = '// Local signing\nOYSTERUN_DEVELOPMENT_TEAM = AB12CD34EF\n';
  writeFileSync(localSigningPath, localSigningContent);
  const r = f.runWrapper(['--empty-default', '--app-id', 'com.acme.oysterun', '--app-name', 'Oysterun']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(localSigningPath, 'utf8'), localSigningContent);
  const synced = readFileSync(join(f.chat, 'ios/oysterun.sync.xcconfig'), 'utf8');
  assert.match(synced, /OYSTERUN_CAPACITOR_APP_ID = com\.acme\.oysterun/);
  assert.match(synced, /OYSTERUN_CAPACITOR_APP_NAME = Oysterun/);
});
