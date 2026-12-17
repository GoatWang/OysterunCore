// P587: Mail avatars use the sending Scheduler's or Session's provider logo (Chat sidebar icons), else Oysterun.
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMailAvatar, scheduleProvider } from './mailAvatar';

const sessions = new Map<string, string | null>([
  ['s-claude', 'claude'],
  ['s-codex', 'codex'],
  ['s-unknown', 'mystery'],
  ['s-none', null],
]);
const schedules = new Map<string, string>([['sched-grok', 'xai']]);

test('a Scheduler mail shows the Scheduler provider, ahead of its run Session', () => {
  const avatar = resolveMailAvatar({ schedule_id: 'sched-grok', session_id: 's-claude' }, sessions, schedules);
  assert.equal(avatar.kind, 'provider');
  assert.equal(avatar.label, 'Grok');
  assert.equal(avatar.background, '#000');
  assert.equal(avatar.fit, 'rim');
});

test('the creation event distinguishes a Host notice from an agent report on the same schedule', () => {
  for (const [actor, expected] of [['scheduler', 'Oysterun'], ['system', 'Oysterun'], ['capability', 'Grok']]) {
    const mail = { schedule_id: 'sched-grok', source_type: 'scheduler', events: [
      { event_type: 'read', actor_type: 'dashboard' },
      { event_type: 'created', actor_type: actor },
    ] };
    assert.equal(resolveMailAvatar(mail, sessions, schedules).label, expected);
  }
});

test('a Session mail shows that Session provider with the sidebar sizing', () => {
  const claude = resolveMailAvatar({ session_id: 's-claude' }, sessions, schedules);
  assert.deepEqual([claude.kind, claude.label, claude.background, claude.fit], ['provider', 'Claude', '#D97757', 'inset']);
  const codex = resolveMailAvatar({ session_id: 's-codex', schedule_id: 'deleted' }, sessions, schedules);
  assert.deepEqual([codex.label, codex.fit], ['Codex', 'rim']);
});

test('an unknown provider keeps the two-letter badge', () => {
  const avatar = resolveMailAvatar({ session_id: 's-unknown' }, sessions, schedules);
  assert.equal(avatar.kind, 'provider');
  assert.equal(avatar.background, null);
  assert.equal(avatar.fit, null);
  assert.match(decodeURIComponent(avatar.src), />my</);
});

test('no Session or Scheduler, a gone Session, or no provider: the Oysterun icon', () => {
  for (const mail of [{}, { session_id: 'gone' }, { session_id: 's-none' }, { schedule_id: 'gone' }]) {
    const avatar = resolveMailAvatar(mail, sessions, schedules);
    assert.equal(avatar.kind, 'oysterun');
    assert.equal(avatar.label, 'Oysterun');
    assert.match(avatar.src, /oysterun/);
  }
});

test('the Scheduler provider is read from the same target fields as the Scheduler page', () => {
  assert.equal(scheduleProvider({ editable_target_binding: { setup_snapshot: { provider: 'claude' } } }), 'claude');
  assert.equal(scheduleProvider({ editable_target_binding: { session_setup_fields: { provider: 'codex' } } }), 'codex');
  assert.equal(scheduleProvider({ editable_target_binding: { session_setup_payload: { provider: 'agy' } } }), 'agy');
  assert.equal(scheduleProvider({ editable_target_binding: {} }), '');
});
