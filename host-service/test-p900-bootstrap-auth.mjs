// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import vm from 'node:vm';

// Source/in-process proof only: real HTTP objects and product handlers, no listen,
// service, provider, Cloud call or pre-existing config/credential dependency.
for (const key of Object.keys(process.env)) if (key.startsWith('OYSTERUN_')) delete process.env[key];
const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'oysterun-p900-unit-'));
console.log('P900 owned private fixture', root);
const config = join(root, 'host'); mkdirSync(config, { mode: 0o700 });
process.env.OYSTERUN_CONFIG_DIR = config;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, 'matrix.json');
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(root, 'artifacts');
writeFileSync(join(config, 'config.json'), JSON.stringify({ port: 12620, debug_host_artifact_writes_enabled: false, debug_routec_facade_token_ttl_ms: -1 }), { mode: 0o600 });
const base = '041a1641462f29d0e1506fcd75d990417539350c';
const current = n => readFileSync(join(here, n), 'utf8');
const original = n => execFileSync('git', ['show', `${base}:host-service/${n}`], { cwd: here, encoding: 'utf8' });
const hashes = {};
function fixtureModule(name, source, issuerUrl) {
  hashes[name] = createHash('sha256').update(source).digest('hex');
  const rewritten = source.replace(/(from\s+|import\s*)(["'])(\.[^"']+)\2/g, (_all, prefix, quote, path) => {
    const target = path === './matrix-credential-issuer.mjs' && issuerUrl ? issuerUrl : pathToFileURL(resolve(here, path)).href;
    return prefix + quote + target + quote;
  });
  const path = join(root, name); writeFileSync(path, rewritten, { mode: 0o600 }); return pathToFileURL(path).href;
}
// Fixture-only transfer hooks preserve an ACTUALLY baseline-issued record. No
// production test hook/export, invented legacy timestamp/token or auth bypass.
const hook = '\nexport function fixtureRecord(token) { return facadeTokens.get(token); }\nexport function fixtureTransfer(token, record) { facadeTokens.set(token, record); }\n';
const oldIssuerUrl = fixtureModule('old-issuer.mjs', original('matrix-credential-issuer.mjs') + hook);
const issuerUrl = fixtureModule('new-issuer.mjs', current('matrix-credential-issuer.mjs') + hook);
const oldIssuer = await import(oldIssuerUrl); const issuer = await import(issuerUrl);
const oldFacade = await import(fixtureModule('old-facade.mjs', original('matrix-facade.mjs'), oldIssuerUrl));
const newFacade = await import(fixtureModule('new-facade.mjs', current('matrix-facade.mjs'), issuerUrl));
const bindings = await import('./matrix-room-binding.mjs');
const storage = await import('./routec-matrix-storage-adapter.mjs');
const { authenticateRequest } = await import('./jwt-auth.mjs');
const live = new Map(['a', 'b', 'fresh'].map(id => [id, { id, agentId: id === 'b' ? 'agent-b' : 'agent-a', sessionName: `P900 ${id}`, provider: 'debug-fixture' }]));
let callbacks = 0, notifications = 0;
const options = { sessionManager: { getSession: id => live.get(id) }, onMatrixBindingReady: async () => { callbacks++; }, getSessionNotificationSettings: () => { notifications++; return null; } };
const before = oldFacade.createRouteCMatrixFacade(options), after = newFacade.createRouteCMatrixFacade(options);
const body = (id = 'a', extra = {}) => ({ route: 'oysterun_host_scoped_cinny_session_bootstrap', session_route_source: 'clean_session_path', session_id: id, completed_turn_projection: { schema: 'local_turn_completion.v1', transport: 'matrix_unsigned' }, ...extra });
function fn(text, name) { const start = text.indexOf(`function ${name}(`); assert(start >= 0, name); const end = text.indexOf('\n}\n', start); assert(end > start); return text.slice(start, end + 2); }
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const dashboardSessions = new Map(); let now = Date.now(), reads = 0, ttlHours = -1;
function authContext(source, facade, sessions = dashboardSessions, addedFuncs = []) {
  const ctx = vm.createContext({ Buffer, URL, Error, Date, dashboardSessions: sessions, DASHBOARD_COOKIE_NAME: 'oysterun_dashboard_token', DEVICE_ID: 'p900-device', DEVICE_SIGNING_PUBLIC_KEY: pem, DEVICE_SIGNING_KID: 'p900-key', CONNECTION_MODE: 'cloud', PORT: 12620, getCurrentTimeMs: () => now, readConfig: () => ({ debug_dashboard_session_ttl_hours: ttlHours }), recordContinuityAuthenticatedUserPath() {}, authenticateRequest, normalizeString: v => typeof v === 'string' ? v.trim() : null, routeCMatrixFacade: facade, finalizeSchedulerMutationResponse: ({ status, body }) => ({ status, body }), mailStore: {}, appendHostRuntimeDiagnostic() {}, recordRefusedRequest() {} });  // P482: refusal records are tested in test-p482-refusal-observability
  const funcs = ['parseCookieHeader','getDashboardCookieToken','getDashboardSessionToken','getDashboardSessionRecord','dashboardAuthenticate','getBearerToken','authenticate','authenticateRuntimeCapabilityRequest','readRawBody','readBody','respond',...addedFuncs];
  // Exact product functions, verified ES256 signature consumer, and exact route.
  vm.runInContext(funcs.map(n => fn(source, n)).join('\n') + '\nconst rawReadBody=readBody;readBody=(req)=>{ globalThis.noteBodyRead();return rawReadBody(req); };', ctx);
  ctx.noteBodyRead = () => reads++;
  const marker = 'path === "/routec/matrix/host-scoped-cinny-session-bootstrap"';
  const at = source.indexOf(marker); const start = source.lastIndexOf('    if (', at); const end = source.indexOf('\n    // ── POST /routec/matrix/client-auth-loss-diagnostic', at);
  assert(start > 0 && end > at);
  ctx.route = vm.runInContext(`(async function(req,res,path){${source.slice(start,end)}})`, ctx);
  return ctx;
}
// 3823fa8db split this helper out of getDashboardSessionToken; the baseline source has no such function.
const currentAuthFuncs = ['getPresentedDashboardSessionToken'];
const oldHttp = authContext(original('server.mjs'), before), newHttp = authContext(current('server.mjs'), after, dashboardSessions, currentAuthFuncs);
async function request(ctx, payload, headers = {}) {
  const wire = []; const socket = new Duplex({ read() {}, write(chunk, _enc, done) { wire.push(Buffer.from(chunk)); done(); } });
  const req = new IncomingMessage(socket); req.method = 'POST'; req.url = '/routec/matrix/host-scoped-cinny-session-bootstrap'; req.headers = { host: 'p900.test', ...headers }; req.httpVersionMajor = 1; req.httpVersionMinor = 1;
  const res = new ServerResponse(req); res.assignSocket(socket);
  let serialized; const end = res.end; res.end = function(data, ...args) { serialized = data; return end.call(this, data, ...args); };
  req.push(typeof payload === 'string' ? payload : JSON.stringify(payload)); req.push(null);
  await ctx.route(req, res, req.url); await new Promise(setImmediate);
  assert(res._header.startsWith(`HTTP/1.1 ${res.statusCode}`));
  assert.equal(res.writableEnded, true);
  socket.destroy(); return { status: res.statusCode, body: JSON.parse(serialized) };
}
function jwt(agentIds, changes = {}, privateKey = keys.privateKey) {
  const t = Math.floor(Date.now()/1000); const h = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'p900-key' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ iss: 'oysterun-cloud', aud: 'p900-device', device_id: 'p900-device', user_id: 'scoped-user', client_key_id: 'client', agent_ids: agentIds, agent_perms: {}, exp: t + 600, nbf: t - 10, ...changes })).toString('base64url');
  return `${h}.${p}.${sign('sha256', Buffer.from(`${h}.${p}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const dashboardToken = randomUUID(); dashboardSessions.set(dashboardToken, { issuedAtMs: now });
const dashboardHeaders = { authorization: `Bearer ${dashboardToken}` };
const agentHeaders = { authorization: `Bearer ${jwt(['agent-a'])}` };
const claimA = authenticateRequest({ headers: agentHeaders }, pem, 'p900-key', 'p900-device');
const snapshot = () => {
  const files = {}; function walk(path) { for (const e of readdirSync(path, { withFileTypes: true })) { const f = join(path,e.name); if(e.isDirectory())walk(f);else files[f.slice(root.length)] = createHash('sha256').update(readFileSync(f)).digest('hex'); } } walk(root);
  return { files, callbacks, notifications, credentials: issuer.listRouteCFacadeTokenProofs().length };
};
const respond = (res, status, body) => Object.assign(res, { status, body });
async function handler(facade, claims, payload = body(), method = 'handleHostScopedCinnySessionBootstrap') { const res = {}; await facade[method]({ req: { method:'POST',headers:{host:'p900.test'} }, res, claims, body: payload, respond }); return res; }
async function matrix(facade, token, path, queryToken = false) { const headers = new Map(); const res = { setHeader: (k,v) => headers.set(k,v), getHeader: k => headers.get(k) }; const url = new URL(`http://p900.test${path}`); if(queryToken)url.searchParams.set('access_token',token); await facade.handleMatrixRequest({ req: { method:'GET', headers:{host:'p900.test',...(!queryToken?{authorization:`Bearer ${token}`}:{})} }, res, url, path, respond, readBody: async () => ({}) }); return res; }
let count = 0; async function check(name, run) { await run(); count++; console.log(`PASS ${name}`); }
try {
  let legacy;
  await check('paired actual HTTP missing identity BEFORE200/AFTER401', async () => { legacy = await request(oldHttp, body(), { origin:'http://p900.test' }); assert.equal(legacy.status,200); const s=snapshot(); const r=await request(newHttp,body(),{origin:'http://p900.test'});assert.equal(r.status,401);assert.deepEqual(snapshot(),s); console.log('BEFORE bootstrap200 anonymous-owner; AFTER401 no effects'); });
  await check('paired actual legacy credential message read BEFORE200/AFTER401',async()=>{
    const binding=legacy.body.binding;
    await storage.handleRouteCMatrixStorageRequest({ req:{method:'PUT'},path:`/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/send/m.room.message/p900-fixture`,url:new URL('http://p900.test'),binding,body:{msgtype:'m.text',body:'P900 innocuous synthetic marker'} });
    const token=legacy.body.session.accessToken;const path=`/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/messages`;
    const old=await matrix(before,token,path);assert.equal(old.status,200);assert(old.body.chunk.some(e=>e.content?.body==='P900 innocuous synthetic marker'));
    issuer.fixtureTransfer(token,oldIssuer.fixtureRecord(token));for(const [p,q]of [[path,false],['/_matrix/client/v3/sync',false],['/_matrix/media/v3/download/p900.test/missing',true]]){const r=await matrix(after,token,p,q);assert.equal(r.status,401);assert.equal(r.body.errcode,q?'M_MISSING_TOKEN':'M_UNKNOWN_TOKEN');}
    console.log('BEFORE messages200 synthetic body; AFTER messages/sync/media401 legacy null-owner');
  });
  await check('HTTP missing/fake/expired/loggedout/noOrigin/sameOrigin/runtime malformed body denied before reads/effects',async()=>{
    const loggedOut=randomUUID();dashboardSessions.set(loggedOut,{issuedAtMs:now});dashboardSessions.delete(loggedOut);
    const expiredDashboard=randomUUID();dashboardSessions.set(expiredDashboard,{issuedAtMs:now-7200000});ttlHours=1;
    const foreignKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey;
    for(const headers of [{},{origin:'http://p900.test'},{authorization:'Bearer fake'},{cookie:'oysterun_dashboard_token=fake'},{authorization:`Bearer ${loggedOut}`},{authorization:`Bearer ${expiredDashboard}`},{authorization:`Bearer ${jwt(['agent-a'],{exp:0})}`},{authorization:`Bearer ${jwt(['agent-a'],{},foreignKey)}`},{authorization:'Bearer arbitrary','x-oysterun-capability-auth':'runtime'}]){const s=snapshot(),n=reads;const r=await request(newHttp,'not JSON',headers);assert.equal(r.status,401);assert.equal(reads,n);assert.deepEqual(snapshot(),s);}
    const s=snapshot(),n=reads;assert.equal((await request(newHttp,body('a',{claims:{_dashboardAuth:true,user_id:'dashboard-admin'}}),{})).status,401);assert.equal(reads,n);assert.deepEqual(snapshot(),s);ttlHours=-1;
  });
  await check('actual cookie/Bearer dashboard and verified scoped Agent allow exact target',async()=>{for(const h of [dashboardHeaders,{cookie:`oysterun_dashboard_token=${dashboardToken}`},agentHeaders]){const r=await request(newHttp,body(),h);assert.equal(r.status,200);assert.equal(r.body.binding.host_session_id,'a');assert.equal(r.body.raw_synapse_token_exposed,false);assert.equal(r.body.session.expiresInMs,null);assert.equal(r.body.completed_turn_projection.mode,'canonical');} });
  await check('verified Agent A unauthorized B403 zero effects; header user_id never identity',async()=>{for(const h of [agentHeaders,{authorization:'Bearer fake',user_id:'dashboard-admin','x-oysterun-routec':'foundation'}]){const s=snapshot();const r=await request(newHttp,body('b'),h);assert.equal(r.status,h===agentHeaders?403:401);assert.deepEqual(snapshot(),s);} });
  await check('authorized missing target retains stale404 without side effects',async()=>{const s=snapshot();const r=await request(newHttp,body('missing'),dashboardHeaders);assert.equal(r.status,404);assert.equal(r.body.code,'live_session_missing');assert.equal(r.body.stale_clean_chat_target,true);assert.deepEqual(snapshot(),s);});
  await check('authenticated wrongOrigin403, marker/source400 and noOrigin allowed',async()=>{for(const [payload,h,status]of [[body(),{...dashboardHeaders,origin:'http://wrong.test'},403],[body('a',{route:'fake'}),dashboardHeaders,400],[body('a',{session_route_source:'fake'}),dashboardHeaders,400]]){const s=snapshot();assert.equal((await request(newHttp,payload,h)).status,status);assert.deepEqual(snapshot(),s);}assert.equal((await request(newHttp,body(),dashboardHeaders)).status,200);});
  await check('direct handlers reject null/arbitrary/runtime claims before effects',async()=>{for(const method of ['handleBootstrap','handleHostScopedCinnySessionBootstrap'])for(const claims of [null,{user_id:'invented'},{user_id:'runtime-capability',_runtimeCapabilityAuth:true,agent_ids:['agent-a']}]){const s=snapshot();assert.equal((await handler(after,claims,body(),method)).status,401);assert.deepEqual(snapshot(),s);} });
  await check('both bootstrap handlers preserve scoped canonical auth and reject unauthorized B',async()=>{for(const method of ['handleBootstrap','handleHostScopedCinnySessionBootstrap']){assert.equal((await handler(after,claimA,body(),method)).status,200);const s=snapshot();assert.equal((await handler(after,claimA,body('b'),method)).status,403);assert.deepEqual(snapshot(),s);} });
  await check('room/user override cannot rebind authorized target or fresh target to peer',async()=>{const peer=await request(newHttp,body('b'),dashboardHeaders);assert.equal(peer.status,200);for(const method of ['handleBootstrap','handleHostScopedCinnySessionBootstrap'])for(const id of ['a','fresh'])for(const extra of [{matrix_room_id:peer.body.binding.matrix_room_id},{matrix_user_id:peer.body.binding.matrix_user_id}]){const s=snapshot();assert.equal((await handler(after,claimA,body(id,extra),method)).status,403);assert.deepEqual(snapshot(),s);}const own=bindings.getRouteCMatrixRoomBinding('a');assert.equal((await request(newHttp,body('a',{matrix_room_id:own.matrix_room_id,matrix_user_id:own.matrix_user_id}),agentHeaders)).status,200);});
  await check('issuer refuses anonymous/forged-kind/runtime/foreign Agent before insertion',async()=>{const binding=bindings.getRouteCMatrixRoomBinding('a');for(const claims of [null,{user_id:'invented'},{...claimA,agent_ids:['agent-b']},{...claimA,_runtimeCapabilityAuth:true}]){const s=snapshot();assert.throws(()=>issuer.issueRouteCMatrixFacadeCredential({binding,hostOrigin:'http://p900.test',claims}));assert.deepEqual(snapshot(),s);} });
  await check('pre-fix authenticated owner remains valid; expiry/room/human actor isolation retained',async()=>{const binding=bindings.getRouteCMatrixRoomBinding('a');const auth=oldIssuer.issueRouteCMatrixFacadeCredential({binding,hostOrigin:'http://p900.test',claims:{_dashboardAuth:true,user_id:'dashboard-admin'}});issuer.fixtureTransfer(auth.accessToken,oldIssuer.fixtureRecord(auth.accessToken));assert.equal((await matrix(after,auth.accessToken,`/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/messages`)).status,200);const peer=bindings.getRouteCMatrixRoomBinding('b');assert.equal((await matrix(after,auth.accessToken,`/_matrix/client/v3/rooms/${encodeURIComponent(peer.matrix_room_id)}/messages`)).status,403);assert.equal((await matrix(after,auth.accessToken,'/_matrix/client/v3/profile/@foreign:p900.test')).status,403);const record=oldIssuer.fixtureRecord(auth.accessToken);record.expires_at_ms=0;assert.equal(issuer.authenticateRouteCMatrixFacadeRequest({headers:{authorization:`Bearer ${auth.accessToken}`}}).ok,false);});
  await check('authorized storage failure remains structured503, never substitutes for auth denial',async()=>{
    const prior=process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
    const invalidDir=join(root,'invalid-store');mkdirSync(invalidDir,{mode:0o700});
    const invalid=join(invalidDir,'matrix.json');writeFileSync(join(invalidDir,'homeserver.sqlite'),'not SQLite',{mode:0o600});
    process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH=invalid;
    try { const denied=await request(newHttp,body(),{});assert.equal(denied.status,401);
      const r=await request(newHttp,body(),dashboardHeaders);assert.equal(r.status,503);assert.equal(r.body.errcode,'M_UNAVAILABLE');assert.equal(r.body.error,'Matrix storage is unavailable');
    } finally { process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH=prior; }
  });
  await check('fresh process loses old facade token; dashboard memory loss requires relogin',async()=>{const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('OYSTERUN_'))delete env[k];env.OYSTERUN_CONFIG_DIR=config;const code=`import {readFileSync} from 'node:fs';const m=await import(${JSON.stringify(issuerUrl)});const token=JSON.parse(readFileSync(0,'utf8'));console.log(JSON.stringify({ok:m.authenticateRouteCMatrixFacadeRequest({headers:{authorization:'Bearer '+token}}).ok,count:m.listRouteCFacadeTokenProofs().length}));`;const r=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{env,input:JSON.stringify(legacy.body.session.accessToken),encoding:'utf8'}));assert.deepEqual(r,{ok:false,count:0});const fresh=authContext(current('server.mjs'),after,new Map(),currentAuthFuncs);assert.equal((await request(fresh,body(),dashboardHeaders)).status,401);});
  console.log(JSON.stringify({status:'passed',checks:count,level:'source/actual-handler/in-memory HTTP/native SQLite, NOT listening Host/browser/native App',base,fixture_root:root,source_module_hashes:hashes}));
} finally { rmSync(root,{recursive:true,force:true});console.log('P900 exact temporary fixture removed',root); }
