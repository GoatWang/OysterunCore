import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// P691 (Owner 2026-11-27: the P691 fix first): every assistant message rewrote and
// fsynced session-history.json and desired-open-sessions.json (20 % of the 8802
// stall time). An assistant message now only advances lastActiveAt in memory; the
// user message, turn end, ready, exit and Session data changes still write at once.

const root = mkdtempSync(join(tmpdir(), 'p691-history-'));
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
process.env.OYSTERUN_STACK = 'p691';
const cwd = join(root, 'agent'); mkdirSync(cwd);
const { SessionManager } = await import('./session-manager.mjs');
const { DesiredOpenSessionStateOwner } = await import('./desired-open-session-state.mjs');
const { getSessionHistory, getSessionHistoryPath } = await import('./session-history.mjs');
test.after(() => rmSync(root, { recursive: true, force: true }));

const old = '2026-01-01T00:00:00.000Z';
const tick = () => new Promise((r) => setTimeout(r, 5));
// The atomic writers rename a new file into place, so each write changes the inode.
const identity = (path) => { const st = statSync(path, { bigint: true }); return `${st.ino}:${st.mtimeNs}`; };

test('P691 assistant messages do not rewrite the history or desired-open files', async () => {
  const owner = new DesiredOpenSessionStateOwner({ configDir: process.env.OYSTERUN_CONFIG_DIR, stackName: 'p691' });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), desiredOpenStateOwner: owner,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
  const session = manager.start({ sessionId: 'p691', sessionName: 'P691', agentId: 'p691', cwd,
    provider: 'debug-fixture', initialLastActiveAt: old, initialStartedAt: old });
  const historyPath = getSessionHistoryPath();
  const desiredPath = owner.path;
  const files = () => [identity(historyPath), identity(desiredPath)];
  const historyActive = () => getSessionHistory().find((r) => r.session_id === session.id).last_active_at;
  const desiredActive = () => owner.read().state.sessions.find((r) => r.session_id === session.id).last_active_at;

  session.emit('event', { type: 'session.ready' });
  await tick();
  session.emit('event', { type: 'message.user', text: 'question' });
  const afterUser = session.lastActiveAt;
  assert.ok(afterUser > old);
  assert.equal(historyActive(), afterUser, 'user message writes history');
  assert.equal(desiredActive(), afterUser, 'user message writes desired-open');

  const before = files();
  for (let index = 0; index < 50; index += 1) {
    await tick();
    session.emit('event', { type: 'message.assistant', text: `chunk ${index}` });
  }
  assert.ok(session.lastActiveAt > afterUser, 'lastActiveAt advances in memory');
  assert.deepEqual(files(), before, '50 assistant messages wrote neither file');
  assert.equal(historyActive(), afterUser);
  assert.equal(desiredActive(), afterUser);

  // Session data change during the turn is still written at once.
  session.model = 'p691-model-change';
  session.emit('event', { type: 'message.assistant', text: 'after model change' });
  assert.notDeepEqual(files(), before, 'a metadata change writes at once');
  assert.equal(getSessionHistory().find((r) => r.session_id === session.id).model, 'p691-model-change');

  const beforeTurnEnd = files();
  await tick();
  session.emit('event', { type: 'message.assistant', text: 'last chunk' });
  assert.deepEqual(files(), beforeTurnEnd);
  await tick();
  session.emit('event', { type: 'turn.completed' });
  const afterTurn = session.lastActiveAt;
  assert.notDeepEqual(files(), beforeTurnEnd, 'turn end writes');
  assert.equal(historyActive(), afterTurn);
  assert.equal(desiredActive(), afterTurn);

  // Ready (restore/reconnect) still writes.
  await tick();
  session.emit('event', { type: 'message.assistant', text: 'late chunk' });
  const beforeReady = files();
  session.emit('event', { type: 'session.ready' });
  assert.notDeepEqual(files(), beforeReady, 'ready writes');
  assert.equal(historyActive(), session.lastActiveAt);

  // Exit/stop writes the in-memory time of the last assistant message.
  await tick();
  session.emit('event', { type: 'message.assistant', text: 'final chunk' });
  const lastAssistant = session.lastActiveAt;
  await manager.stopSession(session.id);
  assert.equal(getSessionHistory().find((r) => r.session_id === 'p691').last_active_at, lastAssistant);
});
