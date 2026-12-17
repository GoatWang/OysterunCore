// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, renameSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { prepareContinuity, continuityDigest, readContinuity, writeContinuityAtomic, recordContinuityRecovery } from './lifecycle-continuity.mjs';
import { renderServiceDefinition, snapshotServiceDefinition } from './service-definition-migration.mjs';
import { prepareCompatibility, installCompatibility, readCompatibility, readInstalledCompatibility, retireUnusedCompatibility } from './lifecycle-compatibility.mjs';
import { installResponseObserver } from './lifecycle-compat-preload.mjs';
import { readContinuityUserPath } from './lifecycle-user-path.mjs';

function fixture(t) {
 const root=mkdtempSync(join(tmpdir(),'p267-compat-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const config=join(root,'host'),active=join(root,'prefix/lib/node_modules/oysterun'),oproot=join(root,'prefix/.oysterun-update-fixture');
 for(const p of [config,join(active,'host-service'),join(active,'bin'),join(active,'tool_scripts'),join(root,'prefix/bin'),oproot])mkdirSync(p,{recursive:true});
 const manifest=JSON.stringify({name:'oysterun',version:'1.6.0-beta.26701'});writeFileSync(join(active,'package.json'),manifest);
 const runtime={node_path:process.execPath,node_realpath:realpathSync(process.execPath),node_version:process.version,node_abi:process.versions.modules,npm_cli_path:join(root,'npm.js'),npm_cli_realpath:join(root,'npm.js'),npm_version:'10.9.4',platform:process.platform,architecture:process.arch,toolchain_identity_digest:'a'.repeat(64)};
 const bundle={schema_version:1,artifact:{package_root:active,package_realpath:active,package_version:'1.6.0-beta.26701',integrity_sha256:continuityDigest(manifest)},host:{launch_domain:'gui/501',user:'fixture',stack_name:'test267006',port:5281,config_dir:config,stack_root:root,log_dir:join(root,'logs'),host_log:join(root,'logs/host.log'),service_label:'com.oysterun.host.test267006',stack_kind:'custom',production:false},runtime,update:{registry_authority:'fixture',registry_url:null,state_path:null},provider_resolution:{path_entries:['/usr/bin','/bin'],environment:{}},version_owned:{environment:{},top_level:{},run_at_load:true,keep_alive:true,throttle_interval:10}};
 const rendered=renderServiceDefinition(bundle);const definition=join(root,'host.plist');writeFileSync(definition,rendered.bytes);
 const snapshot= snapshotServiceDefinition({definitionPath:definition,snapshotPath:join(oproot,'service-definition-snapshot.json')});
 writeFileSync(join(oproot,'source-service-render-bundle.json'),JSON.stringify(bundle));
 const host={package_root:active,config_dir:config,stack:'test267006',port:5281,pid:process.pid,direct_host_url:'http://127.0.0.1:5281',service_definition_path:definition,service_definition_sha256:rendered.sha256};
 const id='compat-unit',path=join(config,'operation_logs',`continuity-${id}.json`);
 prepareContinuity({path,operationId:id,operationRoot:oproot,source:{version:'1.6.0-beta.26701',runtime_identity_digest:runtime.toolchain_identity_digest},target:{version:'1.6.0-beta.26704',runtime_identity_digest:runtime.toolchain_identity_digest},baseline:{host,sessions:[],captured_at:new Date().toISOString()}});
 const r=readContinuity(path,id);writeContinuityAtomic(path,{...r,source:{...r.source,definition_snapshot_digest:continuityDigest(snapshot),service_definition_sha256:rendered.sha256},resources:{active_package_root:active,previous_package_root:join(oproot,'previous-oysterun'),service_definition_snapshot_path:join(oproot,'service-definition-snapshot.json'),source_service_render_bundle_path:join(oproot,'source-service-render-bundle.json')}});
 const bound=prepareCompatibility({path,operationId:id,render:renderServiceDefinition});installCompatibility(bound);
 return {root,config,active,path,id,bundle,definition,bound,snapshot};
}
function close(f) {
 return recordContinuityRecovery(f.path,f.id,new Error('fixture target failure'),{host:{passed:true},sessions:{passed:true},tunnel:{passed:true,origin:f.bound.descriptor.origin,host:{pid:process.pid},authenticated_user_path:null}});
}

test('third identity preserves source snapshot; render and all dependency tampering fail closed',t=>{
 const f=fixture(t);assert.equal(readFileSync(f.bound.receipt.resources.service_definition_snapshot_path,'utf8'),JSON.stringify(f.snapshot,null,2)+'\n');
 assert.equal(renderServiceDefinition(f.bundle).sha256,f.bound.descriptor.definition_sha256);
 for(const name of ['lifecycle-compat-preload.mjs','lifecycle-compatibility.mjs','storage-layout.mjs','atomic-file.mjs','compatible-definition.json','descriptor.json']){
  const p=join(f.bound.root,name),saved=readFileSync(p);writeFileSync(p,Buffer.concat([saved,Buffer.from(' ')]));
  assert.throws(()=>readInstalledCompatibility(f.config));assert.throws(()=>renderServiceDefinition(f.bundle));writeFileSync(p,saved);
  renameSync(p,`${p}.missing`);assert.throws(()=>readCompatibility(f.bound.path));renameSync(`${p}.missing`,p);
 }
 const drift={...f.bundle,version_owned:{...f.bundle.version_owned,keep_alive:false}};assert.throws(()=>renderServiceDefinition(drift),/source render changed/);
 assert.equal(readFileSync(f.definition,'utf8'),f.bound.definition.bytes);
});

test('response event only observes genuine exact PID/origin after terminal closeout; late roster and receipt stay unchanged',async t=>{
 const f=fixture(t);let callback,requests=0,proof=null,origin=f.bound.descriptor.origin;
 const observer=installResponseObserver(f.bound,{channel:{subscribe(fn){callback=fn;},unsubscribe(fn){assert.equal(fn,callback);}},observe:async()=>{requests++;return {host:{pid:process.pid,version:f.bound.receipt.source.version,port:5281,direct_host_url:'http://127.0.0.1:5281',...(origin===f.bound.descriptor.origin?{}:{managed_endpoint:origin}),config_dir:f.config,package_root:f.active,runtime_identity_digest:f.bound.descriptor.runtime_identity_digest,service_definition_sha256:f.bound.descriptor.definition_sha256},route:{origin:f.bound.descriptor.origin,operation_id:f.bound.descriptor.observation_id},authenticated_user_path:proof};}});
 await callback({request:{url:'/app'}});assert.equal(requests,0);
 close(f);const terminal=readFileSync(f.path),roster=join(f.config,'later-session.json');writeFileSync(roster,'{"new_session":"must survive"}');const rosterBytes=readFileSync(roster);
 await callback({request:{url:'/health'}});await callback({request:{url:'/admin/lifecycle-qualification'}});assert.equal(requests,0);
 await callback({request:{url:'/app'}});assert.equal(requests,1);assert.equal(existsSync(`${f.path}.user-path`),false);
 proof={pid:process.pid+1,observed_at:new Date().toISOString()};await callback({request:{url:'/sessions'}});assert.equal(existsSync(`${f.path}.user-path`),false);
 proof={pid:process.pid,observed_at:new Date().toISOString()};origin='http://localhost:5999';await callback({request:{url:'/sessions'}});assert.equal(existsSync(`${f.path}.user-path`),false);origin=f.bound.descriptor.origin;
 // No timer deadline: an expired separate read grant is renewed only on a later response event.
 const grantPath=`${f.bound.descriptor.observation_path}.probe`;const grant=JSON.parse(readFileSync(grantPath));writeContinuityAtomic(grantPath,{...grant,expires_at:'2000-01-01T00:00:00Z'});
 proof={pid:process.pid,observed_at:new Date().toISOString()};await callback({request:{url:'/sessions'}});
 assert.equal(readContinuityUserPath(f.path,readContinuity(f.path,f.id)).status,'verified');assert.equal(observer.state().active,false);assert.equal(existsSync(grantPath),false);
 assert.deepEqual(readFileSync(f.path),terminal);assert.deepEqual(readFileSync(roster),rosterBytes);assert.equal(existsSync(join(f.config,'update-operation-state.json')),false);
});

test('observer coalesces overlapping events to one bounded request',async t=>{
 const f=fixture(t);close(f);let callback,release,count=0;
 const observer=installResponseObserver(f.bound,{channel:{subscribe(fn){callback=fn;},unsubscribe(){}},observe:()=>{count++;return new Promise(r=>release=r);}});
 const first=callback({request:{url:'/sessions'}});await callback({request:{url:'/sessions'}});assert.equal(count,1);release({host:{pid:-1}});await first;observer.unsubscribe();
});

test('installed preload stays out of provider children and keeps the old renderer on its exact third identity',t=>{
 const f=fixture(t);writeFileSync(join(f.active,'host-service/service-definition-migration.mjs'),'throw new Error("unbridged old renderer");');
 const code=`import {spawnSync} from 'node:child_process';\nimport {readFileSync} from 'node:fs';\nimport {renderServiceDefinition} from './service-definition-migration.mjs';\nconst bundle=JSON.parse(readFileSync(${JSON.stringify(join(f.root,'bundle.json'))}));\nconst child=spawnSync(process.execPath,['-e','process.stdout.write(JSON.stringify({options:process.env.NODE_OPTIONS||null,argv:process.execArgv}))'],{encoding:'utf8'});\nconsole.log(JSON.stringify({render:renderServiceDefinition(bundle).sha256,child:JSON.parse(child.stdout),parentOptions:process.env.NODE_OPTIONS||null}));`;
 writeFileSync(join(f.root,'bundle.json'),JSON.stringify(f.bundle));writeFileSync(join(f.active,'host-service/server.mjs'),code);
 const env={...process.env,OYSTERUN_CONFIG_DIR:f.config,NODE_OPTIONS:f.bound.descriptor.preload};
 const p=spawnSync(process.execPath,[join(f.active,'host-service/server.mjs')],{env,encoding:'utf8'});assert.equal(p.status,0,p.stderr);const output=JSON.parse(p.stdout);
 assert.equal(output.render,f.bound.descriptor.definition_sha256);assert.equal(output.parentOptions,null);assert.equal(output.child.options,null);assert.ok(!output.child.argv.some(a=>a.includes('lifecycle-compat-preload')));
});

test('every static import in the copied compatibility unit is built in or retained', t => {
 const { bound } = fixture(t);
 // Parse without evaluating the CLI or preload, both of which have startup side effects.
 const check = `
   import { readFileSync } from 'node:fs';
   import { isBuiltin } from 'node:module';
   import { SourceTextModule } from 'node:vm';
   const { files } = JSON.parse(readFileSync('descriptor.json', 'utf8'));
   for (const file of Object.keys(files).filter(name => name.endsWith('.mjs'))) {
     const module = new SourceTextModule(readFileSync(file, 'utf8'));
     for (const specifier of module.dependencySpecifiers) {
       if (!isBuiltin(specifier) && !(specifier.startsWith('./') && Object.hasOwn(files, specifier.slice(2))))
         throw new Error(file + ' imports unbundled dependency ' + specifier);
     }
   }`;
 const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', check],
   { cwd: bound.root, encoding: 'utf8' });
 assert.equal(child.status, 0, child.stderr);
});

test('assets remain while installed or the old process may live; replacement retires exact dependencies',t=>{
 const f=fixture(t);close(f);assert.equal(retireUnusedCompatibility(f.config,{isAlive:()=>false}),false);
 writeFileSync(f.definition,Buffer.from(f.snapshot.bytes_base64,'base64'));assert.equal(retireUnusedCompatibility(f.config,{isAlive:()=>true}),false);
 assert.equal(retireUnusedCompatibility(f.config,{isAlive:()=>false}),true);assert.equal(existsSync(f.bound.root),false);assert.equal(readInstalledCompatibility(f.config),null);assert.ok(existsSync(f.path));
});

test('a second rollback retains the predecessor identity; later replacement retires both dependency closures', t => {
 const f=fixture(t);close(f);const priorBytes=readFileSync(f.path);
 const id='second-rollback',path=join(f.config,'operation_logs',`continuity-${id}.json`),root=join(f.root,'prefix/.oysterun-update-second');mkdirSync(root);
 const snapshot=snapshotServiceDefinition({definitionPath:f.definition,snapshotPath:join(root,'service-definition-snapshot.json')});
 writeFileSync(join(root,'source-service-render-bundle.json'),JSON.stringify(f.bundle));
 const previous=readContinuity(f.path,f.id);
 prepareContinuity({path,operationId:id,operationRoot:root,source:previous.source,target:previous.target,baseline:{...previous.baseline,host:{...previous.baseline.host,service_definition_sha256:snapshot.sha256}}});
 const r=readContinuity(path,id);writeContinuityAtomic(path,{...r,source:{...r.source,definition_snapshot_digest:continuityDigest(snapshot),service_definition_sha256:snapshot.sha256},resources:{...previous.resources,service_definition_snapshot_path:join(root,'service-definition-snapshot.json'),source_service_render_bundle_path:join(root,'source-service-render-bundle.json')}});
 const bound=prepareCompatibility({path,operationId:id,render:renderServiceDefinition});assert.equal(bound.descriptor.predecessor.descriptor_path,f.bound.path);installCompatibility(bound);close({...f,path,id,bound});
 assert.equal(renderServiceDefinition(f.bundle).sha256,bound.definition.sha256);assert.deepEqual(readFileSync(f.path),priorBytes);
 writeFileSync(f.definition,Buffer.from(f.snapshot.bytes_base64,'base64'));assert.equal(retireUnusedCompatibility(f.config,{isAlive:()=>false}),true);
 assert.equal(existsSync(f.bound.root),false);assert.equal(existsSync(bound.root),false);assert.deepEqual(readFileSync(f.path),priorBytes);
});
