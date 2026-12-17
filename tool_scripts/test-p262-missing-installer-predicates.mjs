// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const repo=fileURLToPath(new URL('..',import.meta.url));
const source=process.env.P262_INSTALLER_SOURCE||path.join(repo,'static/site_source/downloads/install.sh');
const legacy=process.env.P262_IMMUTABLE158_ARTIFACT;
const capable=process.env.P262_CAPABLE_ARTIFACT;
const cleanEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('OYSTERUN_')&&!k.startsWith('P262_')));
const hash=b=>createHash('sha256').update(b).digest('hex');
function snapshot(root){const out={};if(!fs.existsSync(root))return out;for(const n of fs.readdirSync(root)){const p=path.join(root,n),s=fs.lstatSync(p);out[n]=s.isDirectory()?snapshot(p):s.isSymbolicLink()?fs.readlinkSync(p):hash(fs.readFileSync(p));}return out;}
function fixture(t,artifact,version){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-offline-installer-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const home=path.join(root,'home'),tmp=path.join(root,'tmp'),cfg=path.join(home,'.oysterun'),bin=path.join(home,'.local/share/oysterun/runtime/node-v22.23.3/bin');fs.mkdirSync(bin,{recursive:true});fs.mkdirSync(tmp);const ledger=path.join(root,'calls.jsonl');
 const npm=path.join(bin,'../lib/node_modules/npm/bin/npm-cli.js');fs.mkdirSync(path.dirname(npm),{recursive:true});
 fs.writeFileSync(npm,`const fs=require('fs'),cp=require('child_process'),p=require('path');fs.appendFileSync(process.env.P262_LEDGER,JSON.stringify({boundary:'npm',args:process.argv.slice(2),prefix:process.env.NPM_CONFIG_PREFIX})+'\\n');if(process.argv[2]==='view'){process.stdout.write(JSON.stringify(process.env.P262_VERSION));}else if(process.argv[2]==='install'){const dest=p.join(process.env.NPM_CONFIG_PREFIX,'lib/node_modules/oysterun');fs.mkdirSync(dest,{recursive:true});cp.execFileSync('/usr/bin/tar',['-xzf',process.env.P262_ARTIFACT,'--strip-components','1','-C',dest]);fs.mkdirSync(p.join(dest,'node_modules'),{recursive:true});fs.symlinkSync(process.env.P262_BUSBOY,p.join(dest,'node_modules/busboy'));}else if(process.argv[2]!=='config')process.exit(93);`);
 fs.writeFileSync(path.join(bin,'node'),`#!/bin/bash\nif [[ "$1" == -e && "$2" == 'require(process.argv[1]);const Database='* ]]; then printf 'native-check-stub\\n' >> "$P262_LEDGER"; exit 0; fi\nif [[ "$1" == */bin/oysterun.mjs && "${'$'}{2:-}" == --version ]]; then printf 'oysterun %s\\n' "$P262_VERSION";exit 0;fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,{mode:0o700});
 const preload=path.join(root,'external-boundaries.sh');fs.writeFileSync(preload,`dscl(){ printf 'NFSHomeDirectory: %s\\n' "$HOME"; }\ncurl(){ local dest='';while [[ $# -gt 0 ]];do if [[ "$1" == -fsSLo ]];then dest="$2";shift;fi;shift;done;printf '%s  node-v22.23.3-darwin-arm64.tar.gz\\n' '${'0'.repeat(64)}' > "$dest";printf 'checksum-manifest-stub\\n' >> "$P262_LEDGER"; }\nexport -f dscl curl\n`);
 return{root,home,cfg,bin,ledger,env:{...cleanEnv,HOME:home,TMPDIR:tmp+'/',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',BASH_ENV:preload,P262_LEDGER:ledger,P262_ARTIFACT:artifact,P262_VERSION:version,P262_BUSBOY:path.join(repo,'host-service/node_modules/busboy'),OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH:path.join(cfg,'matrix/homeserver.db'),OYSTERUN_INSTALL_TEST_PACKAGE:undefined,OYSTERUN_INSTALL_TEST_VERSION:undefined,OYSTERUN_INSTALL_TEST_ROOT:undefined},run(){return spawnSync('/bin/bash',[source,'--config-dir',cfg],{env:this.env,encoding:'utf8',detached:true});}};
}
test('actual recorded exact158 selects immutable158, refuses incapable staged bytes, and emitted ownership inspection is read-only',{skip:!legacy},t=>{
 assert.equal(hash(fs.readFileSync(legacy)),'c51c3d0da30afd388094d48a263ea24baa59c55a45e95b0f3386298367f2fed2');const f=fixture(t,legacy,'1.5.8');fs.mkdirSync(f.cfg);fs.writeFileSync(path.join(f.cfg,'config.json'),JSON.stringify({port:49122,oysterun_update_channel:'exact:1.5.8',protected_fixture:'retain',display_name:'retained',default_browse_path:f.home,dashboard_password_hash:'synthetic-hash',daily_telemetry_enabled:false,daily_telemetry_consent_recorded_at:'2026-09-01'}));
 const active=path.join(f.home,'.local/npm/lib/node_modules/oysterun');fs.mkdirSync(active,{recursive:true});spawnSync('/usr/bin/tar',['-xzf',legacy,'--strip-components','1','-C',active]);const before={cfg:snapshot(f.cfg),active:snapshot(active)};
 const r=f.run();assert.notEqual(r.status,0);assert.match(r.stdout,/1\.5\.8 \(exact:1\.5\.8\)/);assert.match(r.stderr,/Select a published release with this capability on your chosen channel; no service or active package was changed/);const calls=fs.readFileSync(f.ledger,'utf8');assert.match(calls,/oysterun@1\.5\.8/);assert.doesNotMatch(calls,/oysterun@beta|oysterun@latest/);const command=r.stderr.split('\n').find(l=>l.startsWith('Next (inspect target ownership):')).split(': ').slice(1).join(': ');const inspection=spawnSync('/bin/bash',['-eu','-c',command],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});assert.equal(inspection.status,0,inspection.stderr);assert.deepEqual({cfg:snapshot(f.cfg),active:snapshot(active)},before);assert.equal(fs.existsSync(path.join(f.cfg,'update-operation-state.json')),false);if(process.env.P262_RECEIPT_DIR)fs.writeFileSync(path.join(process.env.P262_RECEIPT_DIR,'recorded-exact158.json'),JSON.stringify({exit:r.status,stdout:r.stdout,stderr:r.stderr,emitted_command_executed:command,inspection_exit:inspection.status,config_active_byte_parity:true,transport:'offline npm/curl/account-db boundaries; actual immutable tar and full canonical shell'}));
});
test('fresh no-TTY refuses before runtime, package, launcher, profile or config writes',{skip:!capable},t=>{
 const f=fixture(t,capable,'1.6.0-p262.20261007.14');const before=snapshot(f.home);const r=f.run();if(process.env.P262_RECEIPT_DIR)fs.writeFileSync(path.join(process.env.P262_RECEIPT_DIR,'fresh-noTTY.json'),JSON.stringify({exit:r.status,stdout:r.stdout,stderr:r.stderr,before,after:snapshot(f.home),calls:fs.existsSync(f.ledger)?fs.readFileSync(f.ledger,'utf8'):'',scope:'offline full canonical shell; Node/npm/native/account-db external boundaries stubbed'}));assert.notEqual(r.status,0);assert.match(r.stderr,/Missing onboarding inputs: display_name default_browse_root dashboard_password daily_telemetry_enabled/g);assert.deepEqual(snapshot(f.home),before);assert.equal(fs.existsSync(f.ledger),false);
});

test('actual root target-account block rejects no-TTY before useradd; existing config and explicit non-onboarding modes remain supported',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-root-pre-input-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cfg=path.join(root,'config'),ledger=path.join(root,'calls');fs.mkdirSync(cfg);
 const text=fs.readFileSync(source,'utf8');const start=text.indexOf('stage="target account"'),end=text.indexOf('stage="target identity validation"');assert.ok(start>=0&&end>start);
 // The account boundary below pretends to be root, so the fixture's real owner reads as uid 0; the real ownership check still runs.
 const ownerReads=['/usr/bin/stat -f %u "$path"','/usr/bin/stat -c %u "$path"'];for(const read of ownerReads)assert.ok(text.slice(start,end).includes(read),read);
 const block=ownerReads.reduce((body,read)=>body.replaceAll(read,`fixture_root_owner ${read}`),text.slice(start,end));
 const run=(dry,only,foreignOwner=false)=>spawnSync('/bin/bash',['-c',`platform=Linux;target_user=oysterun;dry_run=${dry};install_only=${only};config_dir=${JSON.stringify(cfg)};fixture_root_owner(){ local owner;owner=$("$@")||return 1;${foreignOwner?'echo 7;return;':''}if [[ "$owner" == ${process.getuid()} ]];then echo 0;else echo "$owner";fi; };id(){ if [[ "$1" == -u ]];then echo 0;else return 1;fi; };useradd(){ echo useradd >> ${JSON.stringify(ledger)}; };fail(){ echo "$*" >&2;exit 1; };${block}`],{env:cleanEnv,detached:true,encoding:'utf8'});
 const denied=run(false,false);assert.equal(denied.status,1);assert.match(denied.stderr,/Missing onboarding inputs: display_name default_browse_root dashboard_password daily_telemetry_enabled/g);assert.equal(fs.existsSync(ledger),false);
 const foreign=run(false,false,true);assert.equal(foreign.status,1);assert.match(foreign.stderr,/Host storage path belongs to another user/);assert.equal(fs.existsSync(ledger),false);
 const dry=run(true,false);assert.equal(dry.status,0);assert.match(dry.stdout,/useradd/);assert.equal(fs.existsSync(ledger),false);
 assert.equal(run(false,true).status,0);assert.equal(fs.readFileSync(ledger,'utf8'),'useradd\n');fs.unlinkSync(ledger);
 fs.writeFileSync(path.join(cfg,'config.json'),JSON.stringify({display_name:'retained',default_browse_path:root,dashboard_password_hash:'synthetic',daily_telemetry_enabled:false,daily_telemetry_consent_recorded_at:'2026-09-01'}));assert.equal(run(false,false).status,0);assert.equal(fs.readFileSync(ledger,'utf8'),'useradd\n');
});

test('actual full installer refuses incomplete and unsafe input before any package or HOME writes',{skip:!capable},t=>{
 const f=fixture(t,capable,'1.6.0-p262.20261007.14');const file=path.join(f.root,'input');fs.writeFileSync(file,'display_name=only name\n',{mode:0o600});const before=snapshot(f.home);
 for(const mode of [0o600,0o644]){fs.chmodSync(file,mode);const r=spawnSync('/bin/bash',[source,'--config-dir',f.cfg,'--setup-input-file',file],{env:f.env,encoding:'utf8',detached:true});assert.equal(r.status,1);assert.match(r.stderr,mode===0o600?/Missing onboarding inputs: default_browse_root dashboard_password daily_telemetry_enabled/:/private permissions/);assert.deepEqual(snapshot(f.home),before);assert.equal(fs.existsSync(f.ledger),false);}
});
test('canonical existing-target transports preserve file PATH without credential argv/env',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-secure-routing-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const file=path.join(root,'input'),probe=path.join(root,'probe.mjs');const secret='isolated-'+Math.random().toString(36);fs.writeFileSync(file,secret,{mode:0o600});
 fs.writeFileSync(probe,`import fs from 'node:fs';const secret=fs.readFileSync(process.argv[2],'utf8');if(process.argv.some(x=>x.includes(secret))||Object.values(process.env).some(x=>x.includes(secret)))process.exit(91);if(process.argv[2]!==${JSON.stringify(file)})process.exit(92);console.log('file path routed; no secret argv/env');`);
 const text=fs.readFileSync(source,'utf8'),runBlock=text.slice(text.indexOf('run_user() {'),text.indexOf('capture_user() {'));assert.ok(runBlock.includes('runuser')&&runBlock.includes('sudo'));
 for(const [platform,isRoot]of [['Darwin',false],['Linux',false],['Darwin',true],['Linux',true]]){
 const code=`dry_run=false;platform=${platform};target_user=fixture;target_home=${JSON.stringify(root)};id(){ echo ${isRoot?0:process.getuid()}; };sudo(){ [[ "$1" == -H && "$2" == -u && "$3" == fixture ]] || exit 93;shift 3;"$@"; };runuser(){ [[ "$1" == -u && "$2" == fixture && "$3" == -- ]] || exit 94;shift 3;"$@"; };${runBlock}\nrun_user ${JSON.stringify(process.execPath)} ${JSON.stringify(probe)} ${JSON.stringify(file)}`;
 const r=spawnSync('/bin/bash',['-c',code],{env:cleanEnv,encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.includes(secret),false);
 }

});
test('canonical generated input helper exactly matches embedded installer bytes',()=>{
 const text=fs.readFileSync(source,'utf8'),helper=fs.readFileSync(path.join(repo,'tool_scripts/oysterun_setup_input.sh'),'utf8').split('\n').slice(1).join('\n');assert.equal(text.split('# BEGIN generated setup input validation\n')[1].split('# END generated setup input validation')[0],helper);
});
