// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("AT03/AT04 in-flight CLI auth excludes migration, serializes per-Host logins and preserves logout/login ordering", (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p299-cli-auth-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "selected-host"));
  const script = `
    import assert from 'node:assert/strict';
    import {join} from 'node:path';
    import {existsSync,readFileSync,statSync} from 'node:fs';
    import {writeAtomicJsonFile} from './host-service/atomic-file.mjs';
    import {runProductCli} from './host-service/cli/product-cli.mjs';
    import {FETCH_ROUTE} from './host-service/cli-test-route.mjs';
    import {migrateHostStorage} from './host-service/storage-migration.mjs';
    import {resolveCliProfilePath} from './host-service/storage-layout.mjs';
    const root=join(process.env.HOME,'.oysterun');
    const A='https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com',B='https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com';
    writeAtomicJsonFile(join(root,'config.json'),{port:18797});
    // P701/P702: a legacy profile whose Host cannot be verified stays dormant.
    const legacy={origin:'http://fixture.invalid',token:'synthetic-old'};
    writeAtomicJsonFile(join(root,'cli-profiles.json'),{version:1,default_profile:'A',profiles:{A:legacy}});
    const binding={stack:'p299-cli-global',port:18797},options={binding,assertQuiescent:()=>{}};
    const env={...process.env,OYSTERUN_CONFIG_DIR:undefined};
    const output=[];const stream={write:v=>output.push(v)};
    const cli=(argv,fetchFn)=>runProductCli({transport:FETCH_ROUTE,argv:[...argv,'--json'],env,stdout:stream,stderr:stream,fetchFn});
    const login=(host,fetchFn)=>cli(['auth','login','--host',host,'--password','synthetic-fixture'],fetchFn);
    let began,reply;const started=new Promise(r=>began=r),gate=new Promise(r=>reply=r);
    const first=login(A,async()=>{began();await gate;return Response.json({token:'synthetic-A'});});
    await started;
    assert.throws(()=>migrateHostStorage(root,options),/another writer/);
    let secondSent=false;
    const second=login(B,async()=>{secondSent=true;return Response.json({token:'synthetic-B'});});
    await new Promise(r=>setTimeout(r,60));assert.equal(secondSent,false);
    reply();assert.deepEqual(await Promise.all([first,second]),[0,0]);
    migrateHostStorage(root,options);
    const profilePath=resolveCliProfilePath();
    assert.equal(profilePath,join(root,'credentials/cli-profiles.json'));
    let store=JSON.parse(readFileSync(profilePath));
    // One login per Host; logging in to B kept A's login.
    assert.equal(store.hosts[A].token,'synthetic-A');assert.equal(store.hosts[B].token,'synthetic-B');
    assert.equal(store.current_host,B);assert.deepEqual(store.profiles.A,legacy);
    assert.equal(statSync(profilePath).mode&0o777,0o600);
    let logoutBegan,logoutReply;
    const logoutStarted=new Promise(r=>logoutBegan=r),logoutGate=new Promise(r=>logoutReply=r);
    const logout=cli(['auth','logout','--host',A],async()=>{logoutBegan();await logoutGate;return Response.json({ok:true});});
    await logoutStarted;
    let newerSent=false;
    const newer=login(A,async()=>{newerSent=true;return Response.json({token:'synthetic-newer'});});
    await new Promise(r=>setTimeout(r,60));assert.equal(newerSent,false);
    logoutReply();assert.deepEqual(await Promise.all([logout,newer]),[0,0]);
    store=JSON.parse(readFileSync(profilePath));assert.equal(store.hosts[A].token,'synthetic-newer');assert.equal(store.hosts[B].token,'synthetic-B');
    const before=readFileSync(profilePath);
    const expired=await cli(['auth','status','--host',A],async()=>Response.json({error:'expired'},{status:401}));
    assert.notEqual(expired,0);assert.deepEqual(readFileSync(profilePath),before);
    assert.doesNotMatch(output.join(''),/synthetic-(?:old|A|B|newer)/);
    assert.equal(existsSync(join(process.env.OYSTERUN_CONFIG_DIR,'cli-profiles.json')),false);
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env,
        HOME: home,
        OYSTERUN_CONFIG_DIR: join(home, "selected-host"),
      },
      encoding: "utf8",
    }
  );
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("AT11 CLI setup status names the layout-aware config file it checked", (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p299-cli-missing-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const configDir = join(home, "host");
  // Inherited Session/Host variables must never select another Host's files.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
  Object.assign(env, { HOME: home, OYSTERUN_CONFIG_DIR: configDir });
  const seed = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { rmSync } from 'node:fs';
    import { writeConfig, getConfigPath } from './host-service/config.mjs';
    import { resolveHostStorage } from './host-service/storage-layout.mjs';
    writeConfig({ port: 18796, display_name: 'p299-cli-missing' });
    if (resolveHostStorage(process.env.OYSTERUN_CONFIG_DIR).version !== 2) throw new Error('expected v2 fixture');
    rmSync(getConfigPath());
  `], { cwd: new URL("..", import.meta.url).pathname, env, encoding: "utf8" });
  assert.equal(seed.status, 0, seed.stderr);
  const status = spawnSync(process.execPath, ["bin/oysterun.mjs"], {
    cwd: new URL("..", import.meta.url).pathname, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
  });
  assert.match(status.stdout, /^Missing: config\/host\.json$/m, status.stdout + status.stderr);
  assert.doesNotMatch(status.stdout, /^Missing: config\.json$/m);
});
