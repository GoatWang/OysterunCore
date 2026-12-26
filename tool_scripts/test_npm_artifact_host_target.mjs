// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, realpathSync, renameSync, unlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadArtifactHostTarget, preflightArtifactHostTarget } from './npm_artifact_host_target.mjs';
import { verifyInstalledHostColdStart } from './test_oysterun_npm_artifact.mjs';
import { HOST_STORAGE_FAMILIES, STORAGE_LAYOUT_SCHEMA, STORAGE_LAYOUT_VERSION } from '../host-service/storage-layout.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'p262-host-gate-')));
try {
  // 1. Existing Managed v1 target contract + negatives (100% preserved)
  const testRoot = join(root, 'artifact'), pkg = join(testRoot, 'prefix/lib/node_modules/oysterun'), config = join(root, 'config'), Agent = join(root, 'Agent'), home = join(root, 'home');
  for (const p of [join(pkg,'host-service'),config,Agent,home]) mkdirSync(p,{recursive:true});
  // Only official/read/service boundaries are synthetic. No Host/Cloud/provider operations.
  writeFileSync(join(pkg,'package.json'),'{}');
  writeFileSync(join(pkg,'host-service/config.mjs'), [
    'export const buildCloudApiUrl=(base,path,stage)=>{const u=new URL(path,base+"/");if(stage&&stage!=="prod")u.searchParams.set("cloud_stage",stage);return u.toString();};',
    'export const resolveCloudBackendUrl=(cfg)=>cfg?.debug_override_backend_url||"https://fixture.invalid";',
    'export const resolveCloudBackendStage=(cfg)=>cfg?.debug_cloud_backend_stage||"prod";',
  ].join('\n'));
  writeFileSync(join(pkg,'host-service/dashboard-password.mjs'), 'export const verifyDashboardPassword=(value,hash)=>value==="fixture-only-credential"&&hash==="fixture-hash";');
  const c={port:49124,managed_endpoint:'https://h-fixture.tunnel.oysterun.com',default_browse_path:Agent,dashboard_user:'fixture',dashboard_password_hash:'fixture-hash'};
  const identity={device_id:'fixture-issued-id',host_credential:'fixture-issued-credential'};
  const writeConfig=()=>writeFileSync(join(config,'config.json'),JSON.stringify(c));writeConfig();
  writeFileSync(join(config,'cloud_identity.json'),JSON.stringify(identity),{mode:0o600});
  writeFileSync(join(config,'config.dev.json'),JSON.stringify({dashboard_user:'fixture',dashboard_password:'fixture-only-credential'}),{mode:0o600});
  const artifact={schema:'oysterun.test_host_artifact.v1',task_ref:'P262-OFFLINE-FIXTURE',host_kind:'disposable_local',stack:'p262-offline-fixture',port:c.port,task_root:root,protected_roots:['/protected-production'],root_dir:pkg,host_dir:pkg,config_dir:config,host_folder:pkg,matrix_db:join(config,'matrix.db'),transcript_db:join(config,'transcript.db'),runtime_dir:join(config,'run'),log_dir:join(config,'logs'),cloud_identity:join(config,'cloud_identity.json'),browser_root:Agent,start_folder:Agent,provider_cwd:Agent,agent_folders:[Agent],saved_references:[],executable:process.execPath,wrappers:[join(root,'wrapper')],process_launch_settings:{OYSTERUN_STACK:'p262-offline-fixture',OYSTERUN_PORT:String(c.port),OYSTERUN_CONFIG_DIR:config,OYSTERUN_REPO_ROOT:pkg},home_dir:home,service_label:'p262-offline-raw-process',cleanup_ref:'exact-task-receipt',registered_device_sha256:createHash('sha256').update(identity.device_id).digest('hex'),test_root:testRoot};
  const targetFile=join(root,'target.json');writeFileSync(targetFile,JSON.stringify(artifact));
  assert.throws(()=>loadArtifactHostTarget({}),/requires OYSTERUN_NPM_ARTIFACT_TARGET_FILE/);
  const target=loadArtifactHostTarget({OYSTERUN_NPM_ARTIFACT_TARGET_FILE:targetFile});
  const before=['config.json','cloud_identity.json','config.dev.json'].map(p=>readFileSync(join(config,p)));
  let routeReads=0,ports=0;
  const boundaries={fetchImpl:async(url,options)=>{routeReads++;assert.equal(url,'https://fixture.invalid/api/connectivity/host/route');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer fixture-issued-credential');return{ok:true,status:200,json:async()=>({host_id:identity.device_id})}},portCheck:async port=>{ports++;assert.equal(port,c.port)}};
  const proof=await preflightArtifactHostTarget(target,pkg,boundaries);assert.equal(proof.device,identity.device_id);assert.equal(proof.dashboardUser,'fixture');assert.equal(proof.connectivityMode,'managed');assert.equal(routeReads,1);assert.equal(ports,1);
  await assert.rejects(preflightArtifactHostTarget({...target,registered_device_sha256:'wrong'},pkg,boundaries),/identity binding differs/);assert.equal(routeReads,1);
  for (const status of [401, 403, 404, 500]) {
    await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,fetchImpl:async()=>({ok:false,status})}),/route read refused/);
  }
  await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,fetchImpl:async()=>({ok:true,status:200,json:async()=>({host_id:'foreign'})})}),/route identity differs/);
  await assert.rejects(preflightArtifactHostTarget({...target,port:8802},pkg,boundaries),/reserved/);
  await assert.rejects(preflightArtifactHostTarget({...target,protected_roots:[Agent]},pkg,boundaries),/protected root/);
  await assert.rejects(preflightArtifactHostTarget({...target,host_dir:root},pkg,boundaries),/differs/);
  await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,portCheck:async()=>{throw new Error('occupied holder')}}),/occupied holder/);
  const alias=join(root,'Agent-alias');symlinkSync(Agent,alias);await assert.rejects(preflightArtifactHostTarget({...target,browser_root:alias},pkg,boundaries),/canonical paths/);
  const idPath=join(config,'cloud_identity.json'), idSaved=join(config,'identity-saved.json');renameSync(idPath,idSaved);symlinkSync(idSaved,idPath);await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/protected source|unsupported type/);unlinkSync(idPath);renameSync(idSaved,idPath);
  chmodSync(join(config,'config.dev.json'),0o644);await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/regular0600/);chmodSync(join(config,'config.dev.json'),0o600);
  writeFileSync(join(config,'config.json'),JSON.stringify({...c,managed_endpoint:undefined,connection_mode:'direct'}));await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/mode\/port\/Agent differs/);writeConfig();
  // Contradiction: Managed endpoint set while managed_tunnel_enabled is false or disabled.
  writeFileSync(join(config,'config.json'),JSON.stringify({...c,managed_tunnel_enabled:false}));await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/mode\/port\/Agent differs/);writeConfig();
  writeFileSync(join(config,'config.json'),JSON.stringify({...c,managed_tunnel_status:'disabled'}));await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/mode\/port\/Agent differs/);writeConfig();
  // Managed stage propagation preserved.
  writeFileSync(join(config,'config.json'),JSON.stringify({...c,debug_cloud_backend_stage:'staging'}));
  await preflightArtifactHostTarget(target,pkg,{...boundaries,fetchImpl:async(url)=>{assert.equal(url,'https://fixture.invalid/api/connectivity/host/route?cloud_stage=staging');return{ok:true,status:200,json:async()=>({host_id:identity.device_id})}}});
  writeConfig();
  c.dashboard_password_hash='drift';writeConfig();await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/source drift/);c.dashboard_password_hash='fixture-hash';writeConfig();
  for(const [i,p]of ['config.json','cloud_identity.json','config.dev.json'].entries())assert.deepEqual(readFileSync(join(config,p)),before[i]);

  // 2. Registered v2 Local-only target: positive, negatives, contradictions, dashboard.json v2 username & two cold starts
  const v2Root = join(root, 'v2-local');
  const v2TestRoot = join(v2Root, 'artifact');
  const v2Pkg = join(v2TestRoot, 'prefix/lib/node_modules/oysterun');
  const v2ConfigDir = join(v2Root, 'host');
  const v2Agent = join(v2Root, 'Agent');
  const v2Home = join(v2Root, 'home');
  for (const dir of [
    join(v2Pkg, 'host-service'),
    join(v2ConfigDir, 'state'),
    join(v2ConfigDir, 'config'),
    join(v2ConfigDir, 'credentials'),
    v2Agent,
    v2Home,
  ]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(v2Pkg, 'package.json'), '{}');
  writeFileSync(join(v2Pkg, 'host-service/config.mjs'), [
    'export const buildCloudApiUrl=(base,path,stage)=>{if(base==="https://bad-redirect.invalid")return "https://evil.invalid"+path;const u=new URL(path,base+"/");if(stage&&stage!=="prod")u.searchParams.set("cloud_stage",stage);return u.toString();};',
    'export const resolveCloudBackendUrl=(cfg)=>cfg?.debug_override_backend_url||"https://fixture.invalid";',
    'export const resolveCloudBackendStage=(cfg)=>cfg?.debug_cloud_backend_stage||"prod";',
  ].join('\n'));
  writeFileSync(join(v2Pkg, 'host-service/dashboard-password.mjs'), 'export const verifyDashboardPassword=(value,hash)=>value==="v2-fixture-password"&&hash==="v2-fixture-hash";');
  writeFileSync(join(v2Pkg, 'host-service/provider-command-detection.mjs'), 'export const resolveProviderCommand=()=>({status:"missing"});');
  writeFileSync(join(v2Pkg, 'host-service/user-login-shell-path.mjs'), 'export const resolveUserLoginShellIdentity=()=>({}); export const readUserLoginShellPath=async()=>({path:"/usr/bin:/bin"});');
  writeFileSync(join(v2ConfigDir, 'state/storage-layout.json'), JSON.stringify({
    schema: STORAGE_LAYOUT_SCHEMA,
    version: STORAGE_LAYOUT_VERSION,
    root: v2ConfigDir,
    commit_state: 'committed',
    binding: { host: true },
    generation: 'v2-fixture',
    paths: HOST_STORAGE_FAMILIES,
  }));
  const v2Identity = { host_id: 'v2-local-host-id', host_credential: 'v2-local-secret-credential' };
  const v2HostConfigPath = join(v2ConfigDir, 'config/host.json');
  const v2IdentityPath = join(v2ConfigDir, 'credentials/cloud_identity.json');
  const v2DashboardPath = join(v2ConfigDir, 'credentials/dashboard.json');
  const v2DevPath = join(v2ConfigDir, 'credentials/dashboard.dev.json');
  // Notice: v2 config/host.json intentionally has NO dashboard_user (only credentials/dashboard.json does).
  const v2BaseConfig = {
    port: 49224,
    site_port: 49225,
    default_browse_path: v2Agent,
    managed_endpoint: null,
    managed_tunnel_enabled: false,
    managed_tunnel_status: 'disabled',
  };
  const writeV2Config = (override = v2BaseConfig) => writeFileSync(v2HostConfigPath, JSON.stringify(override));
  const writeV2Dashboard = (override = { dashboard_user: 'v2admin', dashboard_password_hash: 'v2-fixture-hash' }) =>
    writeFileSync(v2DashboardPath, JSON.stringify(override), { mode: 0o600 });
  const writeV2Dev = (override = { dashboard_user: 'v2admin', dashboard_password: 'v2-fixture-password' }) => {
    writeFileSync(v2DevPath, JSON.stringify(override), { mode: 0o600 });
    chmodSync(v2DevPath, 0o600);
  };
  writeV2Config();
  writeFileSync(v2IdentityPath, JSON.stringify(v2Identity), { mode: 0o600 });
  writeV2Dashboard();
  writeV2Dev();

  const v2Target = {
    schema: 'oysterun.test_host_artifact.v1',
    task_ref: 'R1219-LOCAL-ONLY-FIXTURE',
    host_kind: 'disposable_local',
    stack: 'r1219local',
    port: v2BaseConfig.port,
    task_root: v2Root,
    protected_roots: ['/protected-production'],
    root_dir: v2Pkg,
    host_dir: v2Pkg,
    config_dir: v2ConfigDir,
    host_folder: v2Pkg,
    matrix_db: join(v2ConfigDir, 'data/matrix/homeserver.sqlite'),
    transcript_db: join(v2ConfigDir, 'data/oysterun.sqlite'),
    runtime_dir: join(v2ConfigDir, 'runtime'),
    log_dir: join(v2ConfigDir, 'logs'),
    cloud_identity: v2IdentityPath,
    browser_root: v2Agent,
    start_folder: v2Agent,
    provider_cwd: v2Agent,
    agent_folders: [v2Agent],
    saved_references: [],
    executable: process.execPath,
    wrappers: [join(v2Root, 'wrapper')],
    process_launch_settings: {
      OYSTERUN_STACK: 'r1219local',
      OYSTERUN_PORT: String(v2BaseConfig.port),
      OYSTERUN_CONFIG_DIR: v2ConfigDir,
      OYSTERUN_REPO_ROOT: v2Pkg,
    },
    home_dir: v2Home,
    service_label: 'com.oysterun.host.r1219local',
    cleanup_ref: 'exact-local-receipt',
    registered_device_sha256: createHash('sha256').update(v2Identity.host_id).digest('hex'),
    test_root: v2TestRoot,
  };

  let localReads = 0, localPorts = 0;
  const localBoundaries = {
    fetchImpl: async (url, options) => {
      localReads += 1;
      assert.equal(url, 'https://fixture.invalid/v1/account/host-binding');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, `Bearer ${v2Identity.host_credential}`);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          bound: false,
          host_id: v2Identity.host_id,
          remote_eligible: false,
          remote_ineligible_reason: 'account_required_for_managed_tunnel',
        }),
      };
    },
    portCheck: async (port) => {
      localPorts += 1;
      assert.equal(port, v2BaseConfig.port);
    },
  };

  // Local-only positive + v2 credentials/dashboard.json username resolution
  const localProof = await preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries);
  assert.equal(localProof.device, v2Identity.host_id);
  assert.equal(localProof.dashboardUser, 'v2admin');
  assert.equal(localProof.dashboardPassword, 'v2-fixture-password');
  assert.equal(localProof.connectivityMode, 'local_only');
  assert.equal(Object.prototype.hasOwnProperty.call(localProof.config, 'dashboard_user'), false);
  assert.equal(localReads, 1);
  assert.equal(localPorts, 1);

  // Local-only non-prod stage propagation
  writeV2Config({ ...v2BaseConfig, debug_cloud_backend_stage: 'staging' });
  await preflightArtifactHostTarget(v2Target, v2Pkg, {
    ...localBoundaries,
    fetchImpl: async (url) => {
      assert.equal(url, 'https://fixture.invalid/v1/account/host-binding?cloud_stage=staging');
      return { ok: true, status: 200, json: async () => ({ bound: false, host_id: v2Identity.host_id }) };
    },
  });
  writeV2Config();

  // Origin guard rejects mismatched Cloud API origin before fetch
  writeV2Config({ ...v2BaseConfig, debug_override_backend_url: 'https://bad-redirect.invalid' });
  let badOriginFetched = false;
  await assert.rejects(
    preflightArtifactHostTarget(v2Target, v2Pkg, {
      ...localBoundaries,
      fetchImpl: async () => { badOriginFetched = true; return { ok: true, status: 200, json: async () => ({}) }; },
    }),
    /origin\/path guard refused/
  );
  assert.equal(badOriginFetched, false);
  writeV2Config();

  // Local-only HTTP 401/403/404/500 must fail closed and never leak credential
  for (const status of [401, 403, 404, 500]) {
    await assert.rejects(
      preflightArtifactHostTarget(v2Target, v2Pkg, {
        ...localBoundaries,
        fetchImpl: async () => ({ ok: false, status }),
      }),
      (err) => {
        assert.match(err.message, new RegExp(`local-only identity read refused \\(HTTP ${status}\\)`));
        assert.ok(!err.message.includes(v2Identity.host_credential));
        return true;
      }
    );
  }

  // Local-only host_id mismatch, missing host_id, invalid payload, and deprovisioned/suspended refusal
  for (const payload of [
    { bound: false, host_id: 'foreign-host-id' },
    { bound: false },
    { bound: false, host_id: '' },
  ]) {
    await assert.rejects(
      preflightArtifactHostTarget(v2Target, v2Pkg, {
        ...localBoundaries,
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
      }),
      /local-only identity differs/
    );
  }
  for (const badResponse of [
    { ok: true, status: 200, json: async () => { throw new Error('bad json'); } },
    { ok: true, status: 200, json: async () => null },
    { ok: true, status: 200, json: async () => ({ host_id: v2Identity.host_id }) }, // missing boolean bound
    { ok: true, status: 200, json: async () => ({ bound: false, host_id: v2Identity.host_id, remote_ineligible_reason: 123 }) },
  ]) {
    await assert.rejects(
      preflightArtifactHostTarget(v2Target, v2Pkg, { ...localBoundaries, fetchImpl: async () => badResponse }),
      /local-only identity response is invalid/
    );
  }
  for (const refusedReason of ['host_deprovisioned', 'host_abuse_suspended']) {
    await assert.rejects(
      preflightArtifactHostTarget(v2Target, v2Pkg, {
        ...localBoundaries,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ bound: false, host_id: v2Identity.host_id, remote_ineligible_reason: refusedReason }),
        }),
      }),
      new RegExp(`local-only identity refused \\(${refusedReason}\\)`)
    );
  }

  // Local-only contradictions must fail closed
  for (const badConfig of [
    { ...v2BaseConfig, managed_endpoint: 'https://h-contradiction.tunnel.oysterun.com', managed_tunnel_enabled: false },
    { ...v2BaseConfig, managed_endpoint: '', managed_tunnel_enabled: false },
    { ...v2BaseConfig, managed_endpoint: undefined, managed_tunnel_enabled: false },
    { ...v2BaseConfig, managed_endpoint: null, managed_tunnel_enabled: true },
    { ...v2BaseConfig, managed_endpoint: null, managed_tunnel_enabled: false, managed_tunnel_status: 'ready' },
    { ...v2BaseConfig, managed_endpoint: null, managed_tunnel_enabled: false, connection_mode: 'direct' },
  ]) {
    writeV2Config(badConfig);
    await assert.rejects(preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries), /mode\/port\/Agent differs/);
  }
  writeV2Config();

  // v2 credentials/dashboard.json negative cases (missing, symlink, user drift, blank user)
  const v2DashboardSaved = join(v2ConfigDir, 'credentials/dashboard.saved.json');
  renameSync(v2DashboardPath, v2DashboardSaved);
  // Even if config/host.json erroneously had dashboard_user, v2 MUST NOT silently fall back to config/host.json.
  writeV2Config({ ...v2BaseConfig, dashboard_user: 'v2admin', dashboard_password_hash: 'v2-fixture-hash' });
  await assert.rejects(preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries), /dashboard setup is incomplete/);
  writeV2Config();
  symlinkSync(v2DashboardSaved, v2DashboardPath);
  await assert.rejects(preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries), /protected source|unsupported type/);
  unlinkSync(v2DashboardPath);
  renameSync(v2DashboardSaved, v2DashboardPath);
  writeV2Dev({ dashboard_user: 'wrong-user', dashboard_password: 'v2-fixture-password' });
  await assert.rejects(preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries), /source drift/);
  writeV2Dev();
  writeV2Dashboard({ dashboard_user: '   ', dashboard_password_hash: 'v2-fixture-hash' });
  await assert.rejects(preflightArtifactHostTarget(v2Target, v2Pkg, localBoundaries), /dashboard setup is incomplete/);
  writeV2Dashboard();

  // 3. Two consecutive cold starts (verifyInstalledHostColdStart x2) prove preflight readback before EACH start + v2 dashboard.json login
  const v2ProtectedFiles = [v2HostConfigPath, v2IdentityPath, v2DashboardPath, v2DevPath];
  const v2Before = v2ProtectedFiles.map((filePath) => readFileSync(filePath));
  let coldStartPreflightReads = 0;
  let coldStartPortChecks = 0;
  const loginUsernames = [];
  const makeFakeChild = () => {
    const child = new EventEmitter();
    child.pid = 99001 + coldStartPreflightReads;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = { resume() {} };
    child.stderr = { resume() {} };
    child.kill = (sig) => {
      child.signalCode = sig;
      setImmediate(() => child.emit('exit', null, sig));
    };
    return child;
  };
  const coldStartDeps = (healthOverride = {}) => ({
    installedRoot: v2Pkg,
    target: v2Target,
    preflightOptions: {
      fetchImpl: async (url, options) => {
        coldStartPreflightReads += 1;
        assert.equal(url, 'https://fixture.invalid/v1/account/host-binding');
        assert.equal(options.headers.Authorization, `Bearer ${v2Identity.host_credential}`);
        return { ok: true, status: 200, json: async () => ({ bound: false, host_id: v2Identity.host_id }) };
      },
      portCheck: async (port) => {
        coldStartPortChecks += 1;
        assert.equal(port, v2BaseConfig.port);
      },
    },
    spawnFn: () => makeFakeChild(),
    fetchImpl: async (url, options = {}) => {
      if (url === `http://127.0.0.1:${v2BaseConfig.port}/health`) {
        const healthBody = {
          status: 'ok',
          device_id: v2Identity.host_id,
          remote_state: 'local_only',
          remote_ready: false,
          tunnel: null,
          extra_health_marker: 'do-not-dump-health-body',
          ...healthOverride,
        };
        if (Object.prototype.hasOwnProperty.call(healthOverride, 'remote_state') && healthOverride.remote_state === undefined) {
          delete healthBody.remote_state;
        }
        return {
          ok: true,
          status: 200,
          json: async () => healthBody,
        };
      }
      if (url === `http://127.0.0.1:${v2BaseConfig.port}/auth/login`) {
        const body = JSON.parse(options.body);
        loginUsernames.push(body.username);
        assert.equal(body.username, 'v2admin');
        assert.equal(body.password, 'v2-fixture-password');
        return { ok: true, status: 200, json: async () => ({ token: 'v2-session-token' }) };
      }
      if (url === `http://127.0.0.1:${v2BaseConfig.port}/providers`) {
        assert.equal(options.headers.Authorization, 'Bearer v2-session-token');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            providers: [
              { id: 'claude', command_available: false },
              { id: 'codex', command_available: false },
            ],
          }),
        };
      }
      throw new Error(`unexpected cold start URL: ${url}`);
    },
  });

  const firstColdStart = await verifyInstalledHostColdStart(coldStartDeps());
  assert.equal(firstColdStart.connectivity_mode, 'local_only');
  assert.equal(firstColdStart.managed_tunnel, null);
  assert.equal(coldStartPreflightReads, 1);
  assert.equal(coldStartPortChecks, 1);
  const secondColdStart = await verifyInstalledHostColdStart(coldStartDeps());
  assert.equal(secondColdStart.connectivity_mode, 'local_only');
  assert.equal(coldStartPreflightReads, 2);
  assert.equal(coldStartPortChecks, 2);
  assert.deepEqual(loginUsernames, ['v2admin', 'v2admin']);

  // Local-only cold start must fail closed before login if /health lacks remote_state="local_only",
  // claims remote_ready, or enables managed tunnel — and must never dump extraneous /health fields.
  const assertNoHealthDump = (pattern) => (err) => {
    assert.match(err.message, pattern);
    assert.ok(!err.message.includes('do-not-dump-health-body'), `unexpected /health dump: ${err.message}`);
    return true;
  };
  const loginsBeforeNegatives = loginUsernames.length;
  for (const badHealth of [
    { remote_state: undefined },
    { remote_state: 'connecting' },
    { remote_state: 'error' },
  ]) {
    await assert.rejects(
      verifyInstalledHostColdStart(coldStartDeps(badHealth)),
      assertNoHealthDump(/remote_state="local_only"/)
    );
  }
  await assert.rejects(
    verifyInstalledHostColdStart(coldStartDeps({ remote_ready: true })),
    assertNoHealthDump(/local-only Host must not claim remote_ready/)
  );
  await assert.rejects(
    verifyInstalledHostColdStart(coldStartDeps({ tunnel: { managed: true } })),
    assertNoHealthDump(/local-only Host must not enable managed tunnel/)
  );
  assert.equal(loginUsernames.length, loginsBeforeNegatives, 'rejected /health must fail before /auth/login');

  // Second-start drift: first cold start reports local_only (pass), second cold start drifts to connecting (reject before login).
  const driftFirst = await verifyInstalledHostColdStart(coldStartDeps({ remote_state: 'local_only' }));
  assert.equal(driftFirst.connectivity_mode, 'local_only');
  const loginsAfterDriftFirst = loginUsernames.length;
  await assert.rejects(
    verifyInstalledHostColdStart(coldStartDeps({ remote_state: 'connecting' })),
    assertNoHealthDump(/remote_state="local_only"/)
  );
  assert.equal(loginUsernames.length, loginsAfterDriftFirst, 'second-start drift must fail before /auth/login');
  assert.equal(coldStartPreflightReads, 9);
  for (const [index, filePath] of v2ProtectedFiles.entries()) {
    assert.deepEqual(readFileSync(filePath), v2Before[index]);
  }

  // Canonical CLI invocation still refuses without OYSTERUN_NPM_ARTIFACT_TARGET_FILE before build or start
  const env={HOME:home,PATH:'/usr/bin:/bin',TMPDIR:root};
  let fail;try{execFileSync(process.execPath,['tool_scripts/test_oysterun_npm_artifact.mjs'],{env,encoding:'utf8',stdio:'pipe'})}catch(e){fail=e}
  assert.equal(fail.status,1);assert.match(fail.stderr,/requires OYSTERUN_NPM_ARTIFACT_TARGET_FILE/);
  console.log(JSON.stringify({
    status:'passed',
    managed_cases:17,
    local_only_and_v2_cases:29,
    two_cold_start_readback_verified:true,
    local_only_remote_state_and_second_start_drift_verified:true,
    v2_dashboard_json_login_verified:true,
    official_service_boundaries:'stubbed',
    no_Host_Cloud_account_provider_operations:true,
    canonical_default_command_refuses_before_build_or_start:true,
    protected_files_unchanged:true,
  }));
}finally{rmSync(root,{recursive:true,force:true})}
