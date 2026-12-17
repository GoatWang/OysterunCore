import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'p391-'));
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
process.env.OYSTERUN_STACK = 'p391';
const cwd = join(root, 'agent'); mkdirSync(cwd);
const { SessionManager } = await import('./session-manager.mjs');
const { DesiredOpenSessionStateOwner } = await import('./desired-open-session-state.mjs');
const { getSessionHistory } = await import('./session-history.mjs');
const { GrokAcpSession } = await import('./adapters/grok-acp-adapter.mjs');
const old = '2026-01-01T00:00:00.000Z';
test.after(() => rmSync(root, { recursive: true, force: true }));

test('P391 lifecycle, replay and metadata preserve all three timestamps; live activity advances them', async () => {
  const owner = new DesiredOpenSessionStateOwner({ configDir: process.env.OYSTERUN_CONFIG_DIR, stackName: 'p391' });
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), desiredOpenStateOwner: owner,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
  let session = manager.start({ sessionId: 'p391', sessionName: 'P391', agentId: 'p391', cwd,
    provider: 'debug-fixture', initialLastActiveAt: old, initialStartedAt: old });
  const check = expected => {
    assert.equal(session.historyCreatedAt, old, 'original creation time');
    assert.equal(session.lastActiveAt, expected, 'live');
    assert.equal(getSessionHistory().find(r => r.session_id === session.id).last_active_at, expected, 'history');
    assert.equal(owner.read().state.sessions.find(r => r.session_id === session.id).last_active_at, expected, 'restore');
  };
  check(old);
  for (const type of ['session.ready', 'message.user', 'message.assistant', 'turn.completed', 'session.notice']) {
    session.emit('event', { type, history_replay: true, text: 'old' }); check(old);
  }
  manager.renameSession(session.id, 'P391 renamed'); check(old);
  let persisted = old;
  for (const type of ['message.user', 'message.assistant', 'turn.completed']) {
    const before = session.lastActiveAt;
    await new Promise(r => setTimeout(r, 5));
    session.emit('event', { type, text: 'new', claude_initiated: true, claude_initiated_turn_id: 'own-turn' });
    assert.ok(session.lastActiveAt > before);
    // P691: an assistant message advances the live time only; the files follow at turn end.
    if (type !== 'message.assistant') persisted = session.lastActiveAt;
    assert.equal(getSessionHistory().find(r => r.session_id === session.id).last_active_at, persisted, 'history');
    assert.equal(owner.read().state.sessions.find(r => r.session_id === session.id).last_active_at, persisted, 'restore');
  }
  const active = session.lastActiveAt;
  await manager.killSession(session.id); check(active);
  const restored = manager.restoreDesiredOpenSessions();
  assert.equal(restored.restored.length, 1);
  session = manager.getSession('p391'); check(active);
  session.emit('event', { type: 'session.ready' }); check(active);
  await manager.stopSession(session.id);
  assert.equal(getSessionHistory().find(r => r.session_id === 'p391').last_active_at, active);
  assert.equal(owner.read().state.sessions.length, 0, 'intentional Stop still removes restore membership');
});

test('P391 Grok preserves load provenance through pre-ready buffering, but new/live events are activity', () => {
  const session = Object.create(GrokAcpSession.prototype);
  Object.assign(session, { preReadyNotifications: [], seenUpdates: new Set(), toolCallIds: new Set(), historyReplayActive: true });
  const events = []; session.emit = (kind, event) => { if (kind === 'event') events.push(event); };
  const message = text => ({ method: 'session/update', params: { sessionId: 'grok', update: {
    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
  session.handleNotification(message('history'));
  session.historyReplayActive = false; session.providerSessionId = 'grok';
  for (const { message, historyReplay } of session.preReadyNotifications.splice(0)) session.handleNotification(message, historyReplay);
  assert.equal(events[0].history_replay, true);
  session.handleNotification(message('live'));
  assert.notEqual(events.at(-1).history_replay, true);
  session.providerSessionId = null;
  session.handleNotification(message('new-session'));
  assert.equal(session.preReadyNotifications[0].historyReplay, false);
});

for (const provider of ['claude', 'codex', 'xai']) {
  test(`P391 ${provider} shared lifecycle preserves activity through ready, metadata and exit`, async () => {
    const adapter = { providerId: provider, capabilities: { interactiveSession: true, resume: true },
      getResumeIdentityKind: () => 'provider_metadata', supportsResume: () => true,
      startSession: opts => Object.assign(new EventEmitter(), { id: opts.sessionId, agentId: opts.agentId,
        cwd: opts.cwd, provider, alive: true, _ready: false, capabilities: { interactiveSession: true, resume: true } }),
      stopSession: s => { s.alive = false; queueMicrotask(() => s.emit('exit', 0)); } };
    const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter, codexAdapter: adapter, grokAdapter: adapter,
      getCurrentConfig: () => ({ claude_command: process.execPath, codex_command: process.execPath, grok_command: process.execPath }),
      providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) } });
    manager.getAdapter = () => adapter;
    const session = manager.start({ agentId: 'p391-'+provider, sessionId: 'p391-'+provider,
      sessionName: 'P391 '+provider, provider, cwd, initialLastActiveAt: old });
    session.emit('event', { type: 'session.ready', provider_resume_id: 'conversation' });
    session.emit('event', { type: 'message.assistant', text: 'replay', history_replay: true });
    session.model = 'metadata-change';
    session.emit('event', { type: 'session.notice' });
    assert.equal(session.lastActiveAt, old);
    assert.equal(getSessionHistory().find(r => r.session_id === session.id).last_active_at, old);
    session.emit('event', { type: 'message.assistant', text: 'live' });
    const active = session.lastActiveAt; assert.ok(active > old);
    await manager.stopSession(session.id);
    assert.equal(getSessionHistory().find(r => r.session_id === session.id).last_active_at, active);
  });
}
