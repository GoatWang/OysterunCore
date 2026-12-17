// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hasAgentAccess, hasAgentCapability } from './host-authz.mjs';
import { SessionListProjectionService } from './session-list-projection-service.mjs';
import { buildSessionSwitcherRows } from './session-switcher-projection.mjs';

const root = fs.mkdtempSync(join(process.env.P236_HOST_DATA_EVIDENCE || tmpdir(), 'routes-'));
process.env.OYSTERUN_CONFIG_DIR = root;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, 'matrix.json');
const { getRouteCMatrixRoomBindings: batch, getRouteCMatrixRoomBinding: single,
  getRouteCMatrixBindingStorePath } = await import('./matrix-room-binding.mjs');
const path = getRouteCMatrixBindingStorePath();
let reads = 0;
const originalRead = fs.readFileSync;
fs.readFileSync = function(file, ...args) { if (file === path) reads++; return originalRead.call(this, file, ...args); };
syncBuiltinESMExports();
let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`PASS ${name}`); }
const binding = (id, room = id) => ({ host_session_id: id, host_agent_id: 'a', matrix_room_id: room });
test('missing file, empty/duplicate IDs, one parse and single getter parity', async () => {
  assert.equal(batch([]).size, 0); assert.equal(reads, 0);
  assert.equal(batch(['s']).get('s'), null); assert.equal(reads, 0);
  fs.writeFileSync(path, JSON.stringify({ s: binding('s') }));
  const before = reads; const value = batch(['s', 's', 'missing', '']);
  assert.equal(reads - before, 1); assert.equal(value.size, 2);
  assert.deepEqual(value.get('s'), single('s')); assert.equal(value.get('missing'), null);
});
test('between-request updates and corrupt/invalid top-level stores never empty fallback', async () => {
  fs.writeFileSync(path, JSON.stringify({ s: binding('s', 'new') }));
  assert.equal(batch(['s']).get('s').matrix_room_id, 'new');
  for (const content of ['{', 'null', '[]', '2']) {
    fs.writeFileSync(path, content);
    const before = reads; assert.equal(batch([]).size, 0); assert.equal(reads, before);
    assert.throws(() => batch(['s'])); assert.throws(() => single('s'));
  }
});
fs.readFileSync = originalRead; syncBuiltinESMExports();

const current = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
const original = execFileSync('git', ['show', 'ba2aae74a388b714c62fb94dbce0592231101c89:host-service/server.mjs'], { encoding: 'utf8' });
const marks = {
  previews: ['    // ── GET /sessions/previews', '    // ── GET /sessions/history'],
  // P328 removed GET /sessions/default-name and POST /sessions/resume; the original source still has them.
  history: ['    // ── GET /sessions/history', ['    // ── GET /sessions/default-name', '    // ── GET /session/transcript?']],
  transcripts: ['    // ── GET /sessions/matrix-transcripts', ['    // ── POST /sessions/resume', '    // ── POST /session/resume']],
  sessions: ['    // ── GET /sessions ─', '    // ── 404'],
};
function route(source, name, deps) {
  const [start, end] = marks[name]; const a = source.indexOf(start);
  const b = Math.min(...[end].flat().map((mark) => source.indexOf(mark, a)).filter((index) => index > a));
  assert(a >= 0 && b > a);
  // P719: the current previews route awaits its worker-thread decoration read.
  const body = source.slice(a, b);
  const RouteFunction = /\bawait\b/.test(body) ? Object.getPrototypeOf(async function () {}).constructor : Function;
  return new RouteFunction(...Object.keys(deps), body)(...Object.values(deps));
}
const live = [
  { id: 's', agentId: 'a', sessionName: 'First', provider: 'codex', cwd: '/fixture/a', model: 'medium', lastActiveAt: '2026-01-01' },
  { id: 't', agentId: 'b', sessionName: 'Second', startedAt: '2026-02-01' },
  { id: 'missing', agentId: 'a' },
];
const history = [
  { session_id: 'h', agent_id: 'a', agent_folder: '/exists', session_name: 'History' },
  { session_id: 'gone', agent_id: 'a', agent_folder: '/gone' },
  { session_id: 'foreign', agent_id: 'b', agent_folder: '/exists' },
];
const allBindings = new Map([['s', binding('s')], ['t', { ...binding('t'), host_agent_id: 'b' }], ['h', binding('h')], ['gone', binding('gone')], ['foreign', { ...binding('foreign'), host_agent_id: 'b' }]]);
const canonicalRows = [
  { kind: 'history', session_id: 'h', restore_failed: true, restore_failed_reason: 'fixture restore', manual_start_supported: true,
    manual_start_setup_reason: 'fixture setup', resume_supported: true, resume_unavailable_reason: 'fixture resume',
    // P591: the History row carries the confirmed out-of-memory stop from its canonical row.
    restore_failed_oom_confirmed: true },
  { kind: 'live', session_id: 'gone', restore_failed: true, resume_supported: true },
];
const desiredOpenRestore = { state: 'fixture' };
function makeDeps(name, query = '', claims = { _dashboardAuth: true }) {
  const counts = { binding: 0, history: 0, preview: 0, unread: 0, scope: 0, proof: 0 };
  const preview = (b) => { counts.preview++; return { status: 'ready', last_message_preview: `text:${b.matrix_room_id}`, latest_committed_seq: 10, cache_status: 'miss', error_code: null }; };
  const unread = (b) => { counts.unread++; return { latest_completed_event_id: `event:${b.host_session_id}`, latest_completed_stream_seq: 8, read_through_stream_seq: b.host_session_id === 's' ? 8 : 0, has_unread_completed_message: b.host_session_id !== 's' }; };
  const previewService = { readForBinding: preview, readForBindings: (bindings) => new Map(bindings.map((b) => [b.matrix_room_id, preview(b)])) };
  const getBatch = (ids) => { counts.binding++; return new Map(ids.map((id) => [id, allBindings.get(id)])); };
  const service = new SessionListProjectionService({ readBindings: getBatch, previewService,
    prepareDecorationRead: () => ({ schemaVersion: 'schema', readUnread: unread, withRoomRead: (room, fn) => { counts.scope++; return fn({}); } }) });
  const deps = {
    req: { method: 'GET' }, path: { previews: '/sessions/previews', history: '/sessions/history', transcripts: '/sessions/matrix-transcripts', sessions: '/sessions' }[name],
    url: new URL(`http://fixture/${query}`), claims, res: {}, respond: (res, status, body) => ({ status, body }),
    normalizeString: (value) => String(value ?? '').trim(),
    requireDashboardMode: (c, res) => !!c._dashboardAuth,
    sessionManager: { list: () => live, getSession: (id) => live.find((s) => s.id === id), getDesiredOpenRestoreOutcome: () => null },
    buildCanonicalSessionCollectionRows: () => canonicalRows, buildDesiredOpenRestoreStatusPayload: () => desiredOpenRestore,
    getSessionHistory: () => { counts.history++; return history; }, existsSync: (p) => p === '/exists',
    getRouteCMatrixRoomBinding: (id) => { counts.binding++; return allBindings.get(id); }, getRouteCMatrixRoomBindings: getBatch,
    sessionListPreviewService: previewService, sessionListProjectionService: service,
    // P719: the real client runs readDecoration on a worker thread; read in-thread here.
    sessionListDecorationWorker: { read: async (read) => service.readDecoration(read) },
    readCompletedSessionUnreadProjection: (db, { bindings }) => ({ schema_version: 'schema', resultBySessionId: new Map(bindings.map((b) => [b.host_session_id, unread(b)])) }),
    openRouteCMatrixSQLiteStore: () => ({}), getRouteCMatrixStoragePath: () => '/unused', HOST_OWNER_READ_CURSOR_USER_ID: 'owner', buildSessionSwitcherRows,
    shouldIncludeSessionListPreviews: (url) => !['0','false','no'].includes(url.searchParams.get('include_previews')),
    getLastMessagePreview: (folder, agent, id) => { const b = allBindings.get(id); counts.binding++; return b && (!agent || agent === b.host_agent_id) ? preview(b).last_message_preview : null; },
    requireAgentCapability: (c, id) => c._dashboardAuth || c.agent_ids?.includes(id),
    getRouteCMatrixRoomTimelineReplaySourceProof: ({ sourceBinding }) => { counts.proof++; return { source_has_timeline: sourceBinding.host_session_id === 'h', source_snapshot_latest_seq: 9 }; },
    buildHistoryResumeDisposition: (record, available) => ({ session_id: record.session_id, available }),
    isRuntimeCapabilityOnly: () => false, requireRuntimeCapability: () => true,
    serializeRuntimeCapabilities: () => ({ capabilities: true }), buildSessionNotificationSettingsPayload: () => ({}),
    buildSessionWebsiteMetadataForClaims: () => null, serializeAgentTelegramConfigForClaims: () => null,
    buildSessionTelegramRuntimeStatusPayload: () => null, buildLiveSessionProfileConfigPayloadForClaims: () => ({ profile: true }),
    buildSessionProfileConfigPayloadForClaims: () => ({ profile: true }),
  };
  return { deps, counts, service };
}
// The original route is still the oracle for everything these later, deliberate
// changes left alone:
// - 7827039c3 keeps History rows whose folder is gone, so the original runs with
//   every folder present and both routes must then return the same rows.
// - 4d36f1070 and 5e86ce9dc add per-row resume and restore state to History, and
//   c84d46d7f adds desired_open_restore to /sessions. Each addition is asserted
//   here exactly, then removed before the comparison.
function makeOriginalDeps(name, query, claims) {
  const original = makeDeps(name, query, claims);
  original.deps.existsSync = () => true;
  return original;
}
const historyAdditions = {
  restore_failed: false, restore_failed_reason: null, manual_start_supported: false,
  manual_start_setup_reason: null, resume_supported: false, resume_unavailable_reason: null,
  // P591: false unless the canonical row confirms an out-of-memory stop.
  restore_failed_oom_confirmed: false,
};
function withoutDeliberateAdditions(name, response) {
  if (name === 'sessions') {
    const { desired_open_restore: restore, ...body } = response.body;
    assert.deepEqual(restore, desiredOpenRestore);
    return { ...response, body };
  }
  if (name !== 'history') return response;
  const sessions = response.body.sessions.map((row) => {
    const rest = { ...row };
    const expected = row.session_id === 'h'
      ? Object.fromEntries(Object.keys(historyAdditions).map((key) => [key, canonicalRows[0][key]]))
      : historyAdditions;
    for (const [key, value] of Object.entries(expected)) { assert.equal(row[key], value, `${row.session_id} ${key}`); delete rest[key]; }
    return rest;
  });
  return { ...response, body: { ...response.body, sessions } };
}
for (const [name, query] of [['previews', '?'], ['previews','?include_session_switcher=1'], ['history','?'], ['history','?include_previews=0'], ['sessions','?'], ['sessions','?include_previews=0'], ['transcripts','?agent_id=a']]) {
  test(`${name} ${query}: original executed route response parity`, async () => {
    const a = makeDeps(name, query), b = makeOriginalDeps(name, query);
    const currentResponse = await route(current, name, a.deps);
    assert.deepEqual(withoutDeliberateAdditions(name, currentResponse), await route(original, name, b.deps));
    if (name === 'history') assert.ok(currentResponse.body.sessions.some((row) => row.session_id === 'gone'));
    if (name === 'previews') assert.ok(currentResponse.body.previews.some((row) => row.session_id === 'gone'));
    if (query.includes('include_previews=0')) {
      assert.equal(a.counts.binding, 0); assert.equal(a.counts.preview, 0); assert.equal(a.counts.unread, 0);
    } else assert.equal(a.counts.binding, 1);
    if (name !== 'previews') assert.equal(a.counts.unread, 0);
    if (name === 'transcripts') assert.equal(a.counts.proof, b.counts.proof);
  });
}
test('metadata executed route has zero decoration/history reads and original core fields/order', async () => {
  const { deps, counts } = makeDeps('previews', '?include_session_switcher=1&view=metadata');
  for (const key of ['getSessionHistory','getRouteCMatrixRoomBinding','getRouteCMatrixRoomBindings','openRouteCMatrixSQLiteStore']) deps[key] = () => { throw Error(`tripwire ${key}`); };
  deps.sessionListProjectionService.readBindings = () => { throw Error('binding tripwire'); };
  deps.sessionListProjectionService.prepareDecorationRead = () => { throw Error('unread tripwire'); };
  deps.sessionListProjectionService.previewService = new Proxy({}, { get() { throw Error('preview tripwire'); } });
  const response = await route(current, 'previews', deps);
  assert.equal(response.body.status, 'session_list_metadata');
  assert.equal(response.body.session_switcher_metadata_contract, 'routec.p236_live_session_metadata.v1');
  assert.deepEqual(response.body.session_rows, buildSessionSwitcherRows({ liveSessions: live }).map(({ matrix_room_id, ...core }) => core));
  assert.equal(response.body.session_count, live.length);
  assert.deepEqual(counts, { binding: 0, history: 0, preview: 0, unread: 0, scope: 0, proof: 0 });
});
test('production projection reuses one lazy SQLite read state and batches checkpoint point reads', async () => {
  assert.match(current, /let sessionListProjectionReadState = null;/);
  assert.match(
    current,
    /if \(sessionListProjectionReadState\) return sessionListProjectionReadState;/
  );
  assert.match(
    current,
    /readRouteCMatrixSQLiteLatestTimelineSeqs\(db, \{[\s\S]*?roomIds: bindings\.map/
  );
  const projectionSetup = current.slice(
    current.indexOf('let sessionListProjectionReadState = null;'),
    current.indexOf('const browserRootProjectIndex')
  );
  assert.equal(
    (projectionSetup.match(/openRouteCMatrixSQLiteStore\(/g) || []).length,
    1
  );
});
test('metadata without switcher opt-in preserves legacy; unauthorized does no work', async () => {
  const a = makeDeps('previews','?view=metadata'), b = makeOriginalDeps('previews','?view=metadata');
  assert.deepEqual(await route(current,'previews',a.deps),await route(original,'previews',b.deps));
  for (const source of [original,current]) {
    const { deps, counts } = makeDeps('previews','?include_session_switcher=1&view=metadata',{});
    deps.sessionManager.list = () => { throw Error('unauthorized roster'); };
    assert.equal(await route(source,'previews',deps),undefined); assert.equal(counts.binding,0);
    const t = makeDeps('transcripts','?agent_id=a',{agent_ids:[]});
    assert.equal(await route(source,'transcripts',t.deps),undefined); assert.equal(t.counts.history,0);
  }
});
test('live unread scope keeps History previews but omits History completion fields', async () => {
  const { deps, counts } = makeDeps(
    'previews',
    '?include_session_switcher=1&unread_scope=live'
  );
  deps.sessionManager.list = () => live.filter((entry) => entry.id !== 'missing');
  const response = await route(current, 'previews', deps);
  assert.equal(response.status, 200);
  assert.equal(response.body.unread_scope, 'live');
  assert.equal(
    response.body.unread_projection_contract,
    'routec.p236_live_completed_session_unread_projection.v1'
  );
  const livePreview = response.body.previews.find((entry) => entry.session_id === 's');
  const historyPreview = response.body.previews.find((entry) => entry.session_id === 'h');
  assert.equal(livePreview.completed_unread_status, 'ready');
  assert.equal(historyPreview.last_message_preview, 'text:h');
  assert.equal(historyPreview.completed_unread_status, 'not_applicable');
  assert.equal('has_unread_completed_message' in historyPreview, false);
  assert.equal('latest_completed_event_id' in historyPreview, false);
  assert.equal(counts.unread, 2);
  assert.equal(counts.scope, 2);
  // Two live rooms plus three History rooms; 'gone' stays listed since 7827039c3.
  assert.equal(counts.preview, 5);
});
test('live unread scope keeps a shared live/History room in one room-read context', async () => {
  const { service, counts } = makeDeps('previews');
  service.readBindings = (ids) => new Map(ids.map((id) => [id, binding(id, 'shared')]));
  const value = service.decorate(
    [{ sessionId: 's', agentId: 'a' }, { sessionId: 'history', agentId: 'a' }],
    [{ id: 's' }],
    { unreadScope: 'live' }
  );
  assert.equal(value.previews[1].last_message_preview, 'text:shared');
  assert.equal(value.previews[1].completed_unread_status, 'not_applicable');
  assert.equal(counts.preview, 1);
  assert.equal(counts.unread, 1);
  assert.equal(counts.scope, 1);
});
test('unknown unread scope fails before decoration reads', async () => {
  const { deps, counts } = makeDeps(
    'previews',
    '?include_session_switcher=1&unread_scope=everything'
  );
  const response = await route(current, 'previews', deps);
  assert.equal(response.status, 400);
  assert.equal(response.body.code, 'invalid_session_unread_scope');
  assert.equal(counts.binding, 0);
  assert.equal(counts.preview, 0);
  assert.equal(counts.unread, 0);
});
test('claims-filtered /sessions preserves original rows and only selected binding IDs', async () => {
  const a = makeDeps('sessions','?',{agent_ids:['a']}), b=makeOriginalDeps('sessions','?',{agent_ids:['a']});
  const read = a.deps.sessionListProjectionService.readBindings;
  a.deps.sessionListProjectionService.readBindings = (ids) => { assert.deepEqual(ids,['s','missing']); return read(ids); };
  assert.deepEqual(withoutDeliberateAdditions('sessions',await route(current,'sessions',a.deps)),await route(original,'sessions',b.deps));
});
test('one preview per shared room but separate unread Session identities; preview-only never unread', async () => {
  const { service, counts } = makeDeps('previews');
  service.readBindings = (ids) => new Map(ids.map((id) => [id,binding(id,'shared')]));
  const entries = [{sessionId:'s',agentId:'a'},{sessionId:'other',agentId:'a'}];
  const value = service.decorate(entries,[{id:'s'},{id:'other'}]);
  assert.equal(counts.preview,1); assert.equal(counts.unread,2); assert.equal(counts.scope,1);
  assert.equal(value.previews[0].has_unread_completed_message,false);
  assert.equal(value.previews[1].has_unread_completed_message,true);
  service.prepareDecorationRead = () => { throw Error('unread tripwire'); };
  service.previewOnly(entries); assert.equal(counts.preview,2);
});
test('preview-only null failures and agent mismatch; corrupt binding error propagates', async () => {
  const { service } = makeDeps('sessions');
  service.previewService.readForBinding = () => { throw Error('preview unavailable'); };
  assert.equal(service.previewOnly([{sessionId:'s',agentId:'a'}]).get('s'),null);
  assert.equal(service.previewOnly([{sessionId:'s',agentId:'wrong'}]).get('s'),null);
  service.readBindings = () => { throw Error('broken store'); };
  assert.throws(() => service.previewOnly([{sessionId:'s',agentId:'a'}]), /broken store/);
});
function sourceFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start) + 2;
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
test('native Dashboard and capability guards return 403 before selected route work', async () => {
  for (const name of ['isDashboardOnly', 'requireDashboardMode', 'requireAgentCapability']) {
    assert.equal(sourceFunction(current, name), sourceFunction(original, name));
  }
  for (const name of ['previews', 'transcripts']) {
    for (const claims of [{agent_ids:[]}, {agent_ids:['a'],agent_perms:{a:{can_chat:false}}}]) {
      const { deps, counts } = makeDeps(name, name==='previews'?'?include_session_switcher=1&view=metadata':'?agent_id=a', claims);
      let denial;
      const respond = (res,status,body) => { denial={status,body}; };
      const functions = new Function('respond','hasAgentAccess','hasAgentCapability',
        sourceFunction(current,'isDashboardOnly')+'\n'+sourceFunction(current,'requireDashboardMode')+'\n'+sourceFunction(current,'requireAgentCapability')+'\nreturn {requireDashboardMode,requireAgentCapability};'
      )(respond,hasAgentAccess,hasAgentCapability);
      Object.assign(deps,functions);
      assert.equal(await route(current,name,deps),undefined);assert.equal(denial.status,403);
      assert.equal(counts.binding,0);assert.equal(counts.history,0);
    }
  }
});
const { openRouteCMatrixSQLiteStore } = await import('./routec-matrix-sqlite-store.mjs');
const { getRouteCMatrixRoomTimelineReplaySourceProof } = await import('./routec-matrix-storage-adapter.mjs');
test('matrix-transcripts route executes real timeline proof, including empty and missing rooms', async () => {
  const db = openRouteCMatrixSQLiteStore({jsonStoragePath:process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH});
  const selected = new Map();
  const records = ['has','empty','absent'].map(id=>({session_id:id,agent_id:'a',session_name:id}));
  for (const id of ['has','empty','absent']) {
    selected.set(id,{...binding(id),matrix_user_id:'@owner'});
    if (id!=='absent') db.prepare(`INSERT INTO matrix_rooms(room_id,host_session_id,host_agent_id,matrix_user_id,actor_registry_version,actor_registry_source_of_truth,committed_sender_truth,semantic_role_is_sender,created_at,created_at_ms) VALUES (?,?, 'a','@owner','v1','fixture','matrix_sender',1,'2026-01-01',0)`).run(id,id);
  }
  db.prepare(`INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES ('$proof','has','m.room.message','@owner',1,NULL,0,0,NULL,'','{}','{}')`).run();
  const responses=[];
  for(const source of [original,current]) {
    const {deps}=makeDeps('transcripts','?agent_id=a');
    deps.getSessionHistory=()=>records;
    deps.getRouteCMatrixRoomBinding=id=>selected.get(id);
    deps.getRouteCMatrixRoomBindings=ids=>new Map(ids.map(id=>[id,selected.get(id)]));
    deps.getRouteCMatrixRoomTimelineReplaySourceProof=getRouteCMatrixRoomTimelineReplaySourceProof;
    responses.push(await route(source,'transcripts',deps));
  }
  assert.deepEqual(...responses);
  assert.deepEqual(responses[0].body.transcripts.map(x=>x.session_id),['has']);
  assert.deepEqual(responses[0].body.resume_dispositions.map(x=>x.available),[true,false,false]);
  db.close();
});
fs.writeFileSync(join(root,'result.json'), JSON.stringify({passed, native_route_blocks: true, server_started: false, original: 'ba2aae74a388b714c62fb94dbce0592231101c89'},null,2));
console.log(JSON.stringify({passed,root}));
