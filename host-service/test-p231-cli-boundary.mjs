// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { constants, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, readdirSync, readlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { preflightCompleteUninstall, buildUninstallProbeEnvironment } from "./complete-cli-uninstall.mjs";

import { migrateHostStorage } from "./storage-migration.mjs";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const authorized = process.env.P231_FIXTURE_ROOT;
assert.ok(authorized && resolve(authorized) === resolve(process.env.TMPDIR), "explicit private fixture root/TMPDIR binding required");
const base = mkdtempSync(join(authorized, "p231-cli-"));
const toolchain = join(base, "toolchain");
mkdirSync(join(toolchain, "bin"), { recursive: true });
mkdirSync(join(toolchain, "lib/node_modules/npm/bin"), { recursive: true });
const node = join(toolchain, "bin/node");
copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
const nodeLibrary = join(dirname(process.execPath), "../lib/libnode.127.dylib");
if (process.platform === "darwin" && existsSync(nodeLibrary)) symlinkSync(nodeLibrary, join(toolchain, "lib/libnode.127.dylib"));
const hash = p => createHash("sha256").update(readFileSync(p)).digest("hex");
assert.equal(hash(node), hash(process.execPath));
// Synthetic npm boundary, never a shared/global install or native npm claim.
writeFileSync(join(toolchain, "lib/node_modules/npm/bin/npm-cli.js"), `const fs=require('fs'),p=require('path');
const a=process.argv.slice(2);if(a[0]==='--version'){console.log('10.9.7');process.exit(0)}
const prefix=a[a.indexOf('--prefix')+1];if(!prefix||!prefix.startsWith(${JSON.stringify(base + "/")}))throw Error('private prefix guard');
if(a[0]==='root'){console.log(p.join(prefix,'lib/node_modules'));process.exit(0)}
if(a[0]!=='uninstall'||a.at(-1)!=='oysterun')throw Error('unexpected synthetic npm operation');
fs.appendFileSync(process.env.P231_LEDGER,'npm:'+JSON.stringify(a)+'\\n');
if(process.env.P231_CASE==='npm-error')process.exit(39);
if(process.env.P231_CASE!=='npm-remains'){fs.rmSync(p.join(prefix,'lib/node_modules/oysterun'),{recursive:true});fs.unlinkSync(p.join(prefix,'bin/oysterun'))}
`);
after(() => rmSync(base, { recursive: true, force: true }));
let serial=0;
function fixture({ baseline=false, variant="", layout2=false }={}) {
 const root=join(base,String(++serial));const prefix=join(root,'prefix');const pkg=join(prefix,'lib/node_modules/oysterun');
 mkdirSync(join(pkg,'bin'),{recursive:true});mkdirSync(join(pkg,'host-service/cli'),{recursive:true});mkdirSync(join(pkg,'tool_scripts'),{recursive:true});mkdirSync(join(prefix,'bin'),{recursive:true});
 const original=baseline?execFileSync('git',['show','2bf96ac31a402f963d9f45d9a3a5813decebb95d:bin/oysterun.mjs'],{cwd:repo,encoding:'utf8'}):readFileSync(join(process.env.P231_PACKAGE_ROOT || repo,'bin/oysterun.mjs'),'utf8');
 writeFileSync(join(pkg,'bin/oysterun.mjs'),original);
 // P337: bin/oysterun.mjs also loads setup-cli-args.mjs and its imports.
 for(const n of ['complete-cli-uninstall.mjs','cloud-self-retirement.mjs','node-npm-runtime-identity.mjs','atomic-file.mjs','storage-layout.mjs','host-runtime-diagnostics.mjs','setup-cli-args.mjs','host-port-resolution.mjs','host-process-identity.mjs','installer-reinstall-bindings.mjs','routec-matrix-storage-paths.mjs','agy-background-work.mjs'])copyFileSync(join(process.env.P231_PACKAGE_ROOT || repo,'host-service',n),join(pkg,'host-service',n));
 writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'oysterun',version:'1.6.0-p231.20261008.1',type:'module',bin:{oysterun:'bin/oysterun.mjs'}}));
 symlinkSync('../lib/node_modules/oysterun/bin/oysterun.mjs',join(prefix,'bin/oysterun'));
 const prod=join(root,'config/production');const stage=join(root,'config/staging');const data=join(root,'agent-data');
 for(const d of [prod,stage,data])mkdirSync(d,{recursive:true});
 writeFileSync(join(prod,'config.json'),JSON.stringify({port:12231,default_browse_path:data}));writeFileSync(join(stage,'config.json'),JSON.stringify({port:12232,default_browse_path:data}));writeFileSync(join(data,'unicode.txt'),'preserved🙂\n日本語');
 if(layout2)migrateHostStorage(prod,{assertQuiescent(){},binding:{stack:'production',port:12231,host_role:'isolated_uninstall_fixture'}});
 writeFileSync(join(pkg,'host-service/config.mjs'),`import fs from 'node:fs';import {hostStoragePath} from './storage-layout.mjs';export function getConfigDir(){return process.env.OYSTERUN_CONFIG_DIR};export function getConfigPath(){return hostStoragePath(getConfigDir(),'config.json')};export function readRawConfigSource(){return JSON.parse(fs.readFileSync(getConfigPath()))};export function readDashboardCredentials(){return {}};export function readDebugConfig(){return {}};export function readCloudIdentity(){return {}};export function readConfig(){return JSON.parse(fs.readFileSync(getConfigPath()))}`);
 writeFileSync(join(pkg,'host-service/cli/product-cli.mjs'),'export const PRODUCT_CLI_MODULES=new Set();export function runProductCli(){throw Error("No product API fixture")};');
 const ledger=join(root,'ledger');
 writeFileSync(join(pkg,'tool_scripts/oysterun_service_common.sh'),`configure_stack_runtime(){
 case "$STACK_NAME" in production|p231-fixture) CONFIG_DIR=${JSON.stringify(prod)};; staging) CONFIG_DIR=${JSON.stringify(stage)};; *) echo unsupported >&2;return 1;; esac
 HOST_LABEL="fixture.$STACK_NAME";HOST_PORT=12231;HOST_PID_FILE="$CONFIG_DIR/private.pid";HOST_ORIGIN_FILE="$CONFIG_DIR/private.origin";
 }
 is_macos(){ return 1; }
 listener_pids_for_port(){ :; }
`);
 writeFileSync(join(pkg,'tool_scripts/oysterun_release_service.sh'),`#!/bin/bash
set -eu
[[ "$PWD" == ${JSON.stringify(pkg)} && "$P231_LEDGER" == ${JSON.stringify(ledger)} ]] || exit 90
[[ "$1" == uninstall ]] || exit 91
printf 'service:%s\\n' "$*" >> "$P231_LEDGER"
[[ "\${P231_CASE:-}" != service-error ]] || exit 38
`);
 chmodSync(join(pkg,"tool_scripts/oysterun_release_service.sh"),0o755);
 const env=Object.fromEntries(['HOME','USER','LOGNAME','PATH','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 Object.assign(env,{OYSTERUN_CONFIG_DIR:prod,OYSTERUN_RELEASE_STACK:'production',OYSTERUN_STACK:'production',P231_LEDGER:ledger,P231_CASE:variant});
 return {root,prefix,pkg,prod,stage,data,ledger,env,run(args){return spawnSync(node,[join(pkg,'bin/oysterun.mjs'),...args],{env,encoding:'utf8',cwd:root})},calls(){return existsSync(ledger)?readFileSync(ledger,'utf8'):''}};
}

test('paired actual argv: baseline leaves launching package; candidate removes own code and reports terminal stdout',()=>{
 const before=fixture({baseline:true});const b=before.run(['uninstall','--confirm','DELETE']);assert.equal(b.status,0,b.stderr);assert.equal(existsSync(before.prod),false);assert.equal(existsSync(before.pkg),true);assert.match(b.stdout,/Global CLI package: preserve/);
 const f=fixture();const sentinel=join(f.prefix,'lib/node_modules/unrelated');mkdirSync(sentinel);writeFileSync(join(sentinel,'sentinel'),'unrelated');
 const shadow=join(f.root,'shadow/lib/node_modules/oysterun');mkdirSync(shadow,{recursive:true});writeFileSync(join(shadow,'sentinel'),'shadow');const bootstrap=join(f.root,'bootstrap/lib/node_modules/oysterun');mkdirSync(bootstrap,{recursive:true});writeFileSync(join(bootstrap,'sentinel'),'bootstrap');
 const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,0,a.stderr+a.stdout);assert.match(a.stdout,/Complete uninstall succeeded/);assert.equal(existsSync(f.pkg),false);assert.equal(existsSync(join(f.prefix,'bin/oysterun')),false);assert.equal(existsSync(f.prod),false);assert.equal(existsSync(f.stage),true);
 assert.match(f.calls(),/^service:.*\nnpm:/);assert.equal(readFileSync(join(f.data,'unicode.txt'),'utf8'),'preserved🙂\n日本語');assert.equal(readFileSync(join(sentinel,'sentinel'),'utf8'),'unrelated');assert.equal(readFileSync(join(shadow,'sentinel'),'utf8'),'shadow');assert.equal(readFileSync(join(bootstrap,'sentinel'),'utf8'),'bootstrap');assert.equal(hash(node),hash(process.execPath));
 console.log(JSON.stringify({paired:'baseline FAIL package remains / candidate PASS package absent',baseline_exit:b.status,candidate_exit:a.status,terminal_after_self_removal:a.stdout,level:'actual CLI/private mocked service and npm',node_byte_parity:true}));
});
for(const args of [['uninstall','--dry-run','--confirm','DELETE'],['uninstall','--dry-run']])test('dry-run no writes '+args.join(' '),()=>{
 const f=fixture();const before=hash(join(f.prod,'config.json'));const a=f.run(args);assert.equal(a.status,0,a.stdout+a.stderr);assert.equal(f.calls(),'');assert.equal(hash(join(f.prod,'config.json')),before);assert.ok(existsSync(f.pkg));assert.match(a.stdout,/Dry run complete/);
});
for(const args of [['uninstall'],['uninstall','--keep-config']])test('preservation actual argv '+args.join(' '),()=>{
 const f=fixture();const a=f.run(args);assert.equal(a.status,0,a.stderr);assert.ok(existsSync(f.prod)&&existsSync(f.pkg));assert.match(f.calls(),/^service:/);assert.doesNotMatch(f.calls(),/npm:/);
});
for(const args of [['uninstall','--keep-config','--confirm','DELETE'],['uninstall','--confirm','DELETE','--keep-config'],['uninstall','--confirm'],['uninstall','--confirm=NO','--confirm=DELETE'],['uninstall','--confirm','--dry-run']])test('invalid argv zero mutation '+args.join(' '),()=>{
 const f=fixture();const a=f.run(args);assert.equal(a.status,2,a.stdout+a.stderr);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.pkg));
});
test('equivalent repeated confirmation stays accepted',()=>{const f=fixture();assert.equal(f.run(['uninstall','--confirm=DELETE','--confirm','DELETE']).status,0)});
test('all removes only the production service and exactly one config/package',()=>{
 const f=fixture();const a=f.run(['uninstall','--stack','all','--confirm','DELETE']);assert.equal(a.status,0,a.stdout+a.stderr);assert.match(a.stdout,/Services: production \(/);assert.doesNotMatch(a.stdout,/staging/);assert.match(f.calls(),/--stack production/);assert.doesNotMatch(f.calls(),/--stack staging/);assert.equal(existsSync(f.prod),false);assert.equal(existsSync(f.stage),true);
});
test('retired staging stack is rejected before cleanup',()=>{const f=fixture();f.env.OYSTERUN_CONFIG_DIR=f.stage;const a=f.run(['uninstall','--stack','staging','--confirm','DELETE']);assert.notEqual(a.status,0);assert.match(a.stderr,/--stack must be production or all/);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.stage)&&existsSync(f.pkg))});
test('config/stack mismatch fails before cleanup',()=>{const f=fixture();f.env.OYSTERUN_CONFIG_DIR=f.stage;const a=f.run(['uninstall','--stack','production','--confirm','DELETE']);assert.equal(a.status,1);assert.match(a.stderr,/does not match/);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.pkg))});
test('user-data overlap fails before cleanup including historical Agent',()=>{
 const f=fixture();writeFileSync(join(f.prod,'session-history.json'),JSON.stringify([{agent_folder:join(f.prod,'nested-agent')}]));const a=f.run(['uninstall','--confirm','DELETE']);assert.equal(a.status,1);assert.match(a.stderr,/overlaps/);assert.equal(f.calls(),'');
});
test('symlinked user-data overlap is detected',()=>{const f=fixture();symlinkSync(f.prod,join(f.root,'alias'));writeFileSync(join(f.prod,'config.json'),JSON.stringify({default_browse_path:join(f.root,'alias')}));const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.equal(f.calls(),'')});
test('missing service/config is idempotent after bound preflight',()=>{const f=fixture();rmSync(f.prod,{recursive:true});const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,0,a.stdout+a.stderr);assert.equal(existsSync(f.pkg),false)});
for(const [variant,done] of [['service-error','service=incomplete; config=incomplete; CLI=incomplete'],['npm-error','service=removed/absent; config=removed/absent; CLI=incomplete'],['npm-remains','service=removed/absent; config=removed/absent; CLI=incomplete']])test('truthful failure '+variant,()=>{
 const f=fixture({variant});const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.ok(a.stdout.includes(done),a.stdout);assert.doesNotMatch(a.stdout,/Complete uninstall succeeded/);assert.ok(existsSync(f.pkg));if(variant==='service-error'){assert.ok(existsSync(f.prod));assert.doesNotMatch(f.calls(),/npm:/)}else assert.equal(existsSync(f.prod),false);
});
test('missing matching npm preflight has zero service/config mutation',()=>{
 const f=fixture();const npm=join(toolchain,'lib/node_modules/npm/bin/npm-cli.js');const bytes=readFileSync(npm);rmSync(npm);try{const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.match(a.stderr,/matching npm/);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.pkg))}finally{writeFileSync(npm,bytes)}
});
test('bin identity disagreement refuses shadow installation',()=>{const f=fixture();rmSync(join(f.prefix,'bin/oysterun'));symlinkSync(node,join(f.prefix,'bin/oysterun'));const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.pkg))});

test('config removal failure truth via actual loaded helper/private child',()=>{
 const f=fixture();const driver=join(f.root,'config-error.mjs');
 writeFileSync(driver,`import {preflightCompleteUninstall,executeCompleteUninstall} from ${JSON.stringify('file://'+f.pkg+'/host-service/complete-cli-uninstall.mjs')};
 const p=preflightCompleteUninstall({cliPath:${JSON.stringify(f.pkg+'/bin/oysterun.mjs')},configDir:process.env.OYSTERUN_CONFIG_DIR,stack:'production'});
 const r=await executeCompleteUninstall(p,{retireCloud:async()=>({status:'not_registered',host_id:null}),remove(){throw Error('injected private config permission error')}});process.exitCode=r.exitCode;`);
 const a=spawnSync(node,[driver],{env:f.env,encoding:'utf8',cwd:f.root});assert.equal(a.status,1);assert.match(a.stdout,/service=removed\/absent; config=incomplete; CLI=incomplete/);assert.ok(existsSync(f.prod)&&existsSync(f.pkg));assert.doesNotMatch(f.calls(),/npm:/);
});
test('PATH/npm prefix shadow cannot redirect removal',()=>{
 const f=fixture();f.env.PATH='/unrelated-shadow:'+f.env.PATH;f.env.npm_config_prefix=join(f.root,'shadow');f.env.NPM_CONFIG_PREFIX=join(f.root,'bootstrap');
 const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,0,a.stdout+a.stderr);assert.match(f.calls(),new RegExp(f.prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
});
test('P262 exact public keep-config entrypoint executes preservation path',()=>{
 const f=fixture();const source=readFileSync(join(repo,'static/site_source/downloads/install.sh'),'utf8');
 const line=source.split('\n').find(l=>l.includes('"$active_cli_module" uninstall --stack production --keep-config'));
 assert.ok(line);assert.doesNotMatch(source,/--confirm DELETE|npm uninstall/);
 const args=line.trim().replace('"$node_bin" "$active_cli_module" ','').split(' ');
 const a=f.run(args);assert.equal(a.status,0,a.stdout+a.stderr);assert.ok(existsSync(f.prod)&&existsSync(f.pkg));assert.doesNotMatch(f.calls(),/npm:/);
});
test('complete helper is unreachable from shared lifecycle/recovery owners',()=>{
 for(const n of ['tool_scripts/oysterun_release_service.sh','tool_scripts/uninstall_oysterun_launch_agents.sh','tool_scripts/install_oysterun_update.mjs','tool_scripts/oysterun_continuity_transaction.mjs','host-service/onboard.mjs','host-service/cli/recover-installer-lifecycle.mjs','host-service/cli/run-staged-lifecycle-recovery.mjs','host-service/initial-preflight-recovery.mjs','host-service/installer-recovery-guidance.mjs'])assert.doesNotMatch(readFileSync(join(repo,n),'utf8'),/complete-cli-uninstall|executeCompleteUninstall|preflightCompleteUninstall/);
});

test('omitted --stack respects exact custom release stack without widening explicit parser',()=>{const f=fixture();f.env.OYSTERUN_RELEASE_STACK='p231-fixture';const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,0,a.stdout+a.stderr);assert.match(f.calls(),/--stack p231-fixture/)});
test('all plus unrelated selected config refuses before either service',()=>{const f=fixture();f.env.OYSTERUN_CONFIG_DIR=f.data;const a=f.run(['uninstall','--stack=all','--confirm=DELETE']);assert.equal(a.status,1);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.stage)&&existsSync(f.pkg))});

test('read-only full dry-run preserves every fixture byte/path',()=>{
 const f=fixture();function snapshot(p){const result={};function visit(d){for(const n of readdirSync(d)){const q=join(d,n);const st=lstatSync(q);result[q]=st.isSymbolicLink()?readlinkSync(q):st.isFile()?hash(q):'dir';if(st.isDirectory())visit(q)}}visit(p);return result}
 const before=snapshot(f.root);const a=f.run(['uninstall','--confirm=DELETE','--dry-run']);assert.equal(a.status,0);assert.deepEqual(snapshot(f.root),before);
});
test('data inside launching package is protected before mutation',()=>{const f=fixture();writeFileSync(join(f.prod,'config.json'),JSON.stringify({default_browse_path:join(f.pkg,'user-project')}));const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.match(a.stderr,/overlaps/);assert.equal(f.calls(),'')});
test('service verification failure is not a completed uninstall',()=>{const f=fixture();writeFileSync(join(f.prod,'private.origin'),'synthetic remaining service state');const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.match(a.stdout,/service=incomplete; config=incomplete; CLI=incomplete/);assert.ok(existsSync(f.prod)&&existsSync(f.pkg));assert.doesNotMatch(f.calls(),/npm:/)});
test('uninstall help exposes shipped command and mixed intent accurately',()=>{const f=fixture();const a=f.run(['uninstall','--help']);assert.equal(a.status,0);assert.match(a.stdout,/same global CLI package/);assert.match(a.stdout,/--stack all/);assert.match(a.stdout,/cannot be combined/);assert.equal(f.calls(),'')});

test('runtime package mismatch is detected before service mutation',()=>{const f=fixture();mkdirSync(join(f.prod,'run'));writeFileSync(join(f.prod,'run/host-runtime.json'),JSON.stringify({config_dir:f.prod,repo_root:f.data,stack_name:'production'}));
 // Keep an unrelated old sibling as a decoy; runtime metadata follows the canonical Host namespace.
 writeFileSync(join(f.prod,'host-runtime.json'),JSON.stringify({config_dir:f.prod,repo_root:f.data,stack_name:'production'}));
 const a=f.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,1);assert.match(a.stderr,/runtime belongs/);assert.equal(f.calls(),'');assert.ok(existsSync(f.pkg)&&existsSync(f.prod));
});
test('paired missing npm: baseline mutates config, candidate preflight makes zero changes',()=>{
 const npm=join(toolchain,'lib/node_modules/npm/bin/npm-cli.js');const bytes=readFileSync(npm);rmSync(npm);
 try {const b=fixture({baseline:true});const a=b.run(['uninstall','--confirm=DELETE']);assert.equal(a.status,0);assert.equal(existsSync(b.prod),false);
 const f=fixture();const c=f.run(['uninstall','--confirm=DELETE']);assert.equal(c.status,1);assert.equal(f.calls(),'');assert.ok(existsSync(f.prod)&&existsSync(f.pkg));console.log('paired preflight: baseline FAIL mutated config despite unresolved npm / candidate PASS zero mutation');}finally{writeFileSync(npm,bytes)}
});
test('actual service:uninstall entrypoint never reaches complete package removal',()=>{const f=fixture();const a=f.run(['service:uninstall']);assert.equal(a.status,0,a.stderr);assert.ok(existsSync(f.prod)&&existsSync(f.pkg));assert.doesNotMatch(f.calls(),/npm:/)});

test('read-only policy overrides inherited compile cache without mutating caller environment',()=>{
 const inherited={NODE_DISABLE_COMPILE_CACHE:'0',NODE_COMPILE_CACHE:join(base,'inherited-cache'),npm_config_cache:join(base,'npm-cache'),P231_SENTINEL:'retained'};
 const original={...inherited};const probe=buildUninstallProbeEnvironment(inherited);
 assert.deepEqual(inherited,original);assert.equal(probe.NODE_DISABLE_COMPILE_CACHE,'1');assert.equal(probe.NODE_COMPILE_CACHE,undefined);
 assert.equal(probe.npm_config_cache,inherited.npm_config_cache);assert.equal(probe.P231_SENTINEL,'retained');
});

test('all preflight subprocesses use read-only policy; lifecycle env and npm removal argv remain unchanged',()=>{
 const f=fixture();const calls=[];let resolverEnv;
 const env={...f.env,NODE_DISABLE_COMPILE_CACHE:'0',NODE_COMPILE_CACHE:join(f.root,'compile-cache'),npm_config_cache:join(f.root,'npm-cache'),npm_config_timing:'true',npm_config_update_notifier:'true'};
 const plan=preflightCompleteUninstall({cliPath:join(f.pkg,'bin/oysterun.mjs'),configDir:f.prod,stack:'production',env,
  spawn(command,args,options){calls.push({command,args,env:options.env});return spawnSync(command,args,options)},
  resolveServices({env:actual}){resolverEnv=actual;return [{name:'production',config:f.prod,label:'fixture.production',pidFile:join(f.prod,'private.pid'),originFile:join(f.prod,'private.origin'),plist:join(f.root,'absent.plist')}]}});
 assert.ok(calls.some(c=>c.args.includes('--version')));const root=calls.find(c=>c.args.includes('root'));assert.ok(root);
 for(const c of calls){assert.equal(c.env.NODE_DISABLE_COMPILE_CACHE,'1');assert.equal(c.env.NODE_COMPILE_CACHE,undefined)}
 assert.equal(resolverEnv.NODE_DISABLE_COMPILE_CACHE,'1');assert.equal(resolverEnv.NODE_COMPILE_CACHE,undefined);
 for(const arg of ['--cache=/dev/null','--logs-dir=/dev/null','--update-notifier=false','--timing=false'])assert.ok(root.args.includes(arg));
 assert.equal(plan.childEnv.NODE_DISABLE_COMPILE_CACHE,'0');assert.equal(plan.childEnv.NODE_COMPILE_CACHE,env.NODE_COMPILE_CACHE);
 assert.equal(plan.childEnv.npm_config_cache,env.npm_config_cache);
 assert.deepEqual(plan.npmArgs,['--global','--prefix',f.prefix,'--ignore-scripts','--logs-max=0','--no-audit','--no-fund']);
 assert.equal(existsSync(env.NODE_COMPILE_CACHE),false);assert.equal(existsSync(env.npm_config_cache),false);assert.equal(f.calls(),'');
});

for (const keep of [true,false]) test(`AT05 v2 full root uninstall keeps external AgentFolder and override (${keep ? "keep" : "DELETE"})`,()=>{
 const f=fixture({layout2:true});const external=join(f.root,'explicit-profile.json');writeFileSync(external,'{"synthetic":"retained"}');
 f.env.OYSTERUN_CLI_PROFILE_PATH=external;
 assert.ok(existsSync(join(f.prod,'config/host.json')));
 const result=f.run(['uninstall',...(keep?['--keep-config']:['--confirm','DELETE'])]);
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.equal(existsSync(f.prod),keep);assert.equal(existsSync(f.pkg),keep);
 assert.ok(existsSync(join(f.data,'unicode.txt')));assert.equal(readFileSync(external,'utf8'),'{"synthetic":"retained"}');
});
