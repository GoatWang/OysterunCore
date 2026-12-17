import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P506 G6 and G7 (proposal 20261110_7 "第 2 輪實作範圍"): the shared rules of the
// four settings pages (read again on the Host's "settings changed" push, a save
// sends only the changed fields, a read again keeps unsaved edits) and the
// Chat header and notification title following a rename.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;
const read = (path) => readFileSync(`${src}${path}`, 'utf8');

const built = await esbuild.build({
  stdin: {
    contents: [
      `export * from '${src}oysterun/OysterunSettingsSync.ts';`,
      `export { createLoopDraft, loopDraftChangedPayload } from '${src}oysterun/surfaces/loop/loopModel.ts';`,
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const sync = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('G7 push: only a known settings_changed message is a settings change', () => {
  const message = (extra) => ({ type: 'sessions.collection.changed', revision: 4, ...extra });
  assert.deepEqual(
    sync.readOysterunHostSettingsChange(message({ change_kinds: ['settings_changed'], settings_scope: 'loops', affected_session_ids: ['s1'] })),
    { scope: 'loops', sessionId: 's1' }
  );
  assert.deepEqual(
    sync.readOysterunHostSettingsChange(message({ change_kinds: ['settings_changed'], settings_scope: 'host_preferences', affected_session_ids: [] })),
    { scope: 'host_preferences', sessionId: null }
  );
  assert.equal(sync.readOysterunHostSettingsChange(message({ change_kinds: ['rename'], affected_session_ids: ['s1'] })), null, 'a row change stays a row change');
  assert.equal(sync.readOysterunHostSettingsChange(message({ change_kinds: ['settings_changed'], settings_scope: 'other' })), null);
  assert.equal(sync.readOysterunHostSettingsChange(null), null);
});

check('G7 push: a page reads again for its own scope and Session, and for a reopened stream', () => {
  const applies = sync.oysterunHostSettingsChangeApplies;
  assert.equal(applies({ scope: 'loops', sessionId: 's1' }, 'loops', 's1'), true);
  assert.equal(applies({ scope: 'loops', sessionId: 's2' }, 'loops', 's1'), false, "another Session's Loop");
  assert.equal(applies({ scope: 'scheduler', sessionId: null }, 'loops', 's1'), false);
  assert.equal(applies({ scope: 'all', sessionId: null }, 'session_profile', 's1'), true, 'connection restored');
  assert.equal(applies({ scope: 'host_preferences', sessionId: null }, 'host_preferences'), true);
});

check('G7 save: only changed fields are sent; nested preference blocks per key', () => {
  const before = {
    display_name: 'Host',
    daily_telemetry_enabled: false,
    voice_input: { enabled: false, token_action: 'retain' },
    session_defaults: { default_provider: 'codex', codex: { model: 'a', reasoning_effort: 'low' }, notifications: { enabled: true } },
  };
  const next = structuredClone(before);
  next.daily_telemetry_enabled = true;
  next.session_defaults.codex.reasoning_effort = 'high';
  assert.deepEqual(sync.changedOysterunSettingsFields(next, before, new Set(['session_defaults'])), {
    daily_telemetry_enabled: true,
    session_defaults: { codex: { reasoning_effort: 'high' } },
  });
  next.voice_input.enabled = true;
  assert.deepEqual(
    sync.changedOysterunSettingsFields(next, before, new Set(['session_defaults'])).voice_input,
    { enabled: true, token_action: 'retain' },
    'a block outside the nested keys is sent whole'
  );
  assert.deepEqual(sync.changedOysterunSettingsFields(before, structuredClone(before)), {}, 'no change sends nothing');
  const rule = { type: 'daily', time: '09:00', timezone: 'UTC' };
  assert.deepEqual(
    sync.changedOysterunSettingsFields({ enabled: true, rule: { ...rule, time: '10:00' } }, { enabled: true, rule }),
    { rule: { ...rule, time: '10:00' } },
    'a schedule rule is sent whole'
  );
});

check('G7 read again: unsaved edits stay, every other field takes the Host value', () => {
  const lastRead = { displayName: 'Host', telemetry: false, provider: 'codex' };
  const current = { ...lastRead, telemetry: true }; // the user toggled telemetry and has not saved
  const latest = { displayName: 'Renamed elsewhere', telemetry: false, provider: 'xai' };
  assert.deepEqual(sync.mergeOysterunSettingsRead(current, lastRead, latest), {
    displayName: 'Renamed elsewhere',
    telemetry: true,
    provider: 'xai',
  });
  assert.deepEqual(sync.mergeOysterunSettingsRead(current, null, latest), latest, 'no earlier read: the Host value');
});

check('G7 Loop edit: the form sends only what changed since it opened', () => {
  const row = {
    id: 'loop_1',
    interval_token: '1h',
    command_text: 'first',
    start_at: '2026-11-14T00:00:00.000Z',
    end_at: null,
    enabled: true,
  };
  // P573: the Loop editor's times are in the Host zone, given here.
  const base = sync.createLoopDraft(row, 'UTC');
  assert.deepEqual(sync.loopDraftChangedPayload({ ...base, commandText: 'second' }, base, 'UTC'), { command_text: 'second' });
  assert.deepEqual(sync.loopDraftChangedPayload({ ...base, intervalHours: '2' }, base, 'UTC'), { interval: '2h' });
  assert.deepEqual(sync.loopDraftChangedPayload(base, base, 'UTC'), {});
});

check('G7 pages: all four read again through the shared hook; saves use the changed fields', () => {
  const loop = read('oysterun/surfaces/loop/LoopSurface.tsx');
  assert.match(loop, /useOysterunSettingsResync\(\s*'loops',/);
  assert.match(loop, /updateOysterunSessionLoop\(draft\.id, changes\)/);
  const scheduler = read('oysterun/surfaces/scheduler/SchedulerSurface.tsx');
  assert.match(scheduler, /useOysterunSettingsResync\('scheduler',/);
  assert.match(scheduler, /changedPayload\(draft, draftBaseRef\.current, timezone\)/);
  assert.match(scheduler, /\{ enabled: row\.enabled !== true \}/, 'the switch sends only enabled');
  const prefs = read('oysterun/surfaces/settings/HostPreferencesSurface.tsx');
  assert.match(prefs, /useOysterunSettingsResync\('host_preferences',/);
  assert.match(prefs, /serializeChangedDraft\(visible, baselineRef\.current\)/);
  assert.match(prefs, /mergeOysterunSettingsRead\(current, baseline, saved\)/);
  const profile = read('oysterun/surfaces/profile/ProfileSurface.tsx');
  assert.match(profile, /useOysterunSettingsResync\(\s*'session_profile',/);
  const hook = read('oysterun/useOysterunSettingsResync.ts');
  assert.match(hook, /subscribeOysterunAppForeground\(run\)/, 'back in the foreground');
  assert.match(hook, /subscribeOysterunHostSettingsChange/, 'Host push and reopened stream');
  const client = read('oysterun/OysterunHostClient.ts');
  assert.match(client, /emitOysterunHostSettingsChange\(\{ scope: 'all', sessionId: null \}\);/, 'a reopened stream re-reads every page');
  assert.match(client, /if \(settingsChange\) \{\s*emitOysterunHostSettingsChange\(settingsChange\);\s*return;/, 'no Sessions list read for a settings push');
});

check('G6: the Chat header and notification titles use the current Session name', () => {
  assert.match(read('app/features/room/RoomViewHeader.tsx'), /const displayName = routeCChatShell \? currentSessionName \?\? name : name;/);
  assert.match(read('app/pages/client/ClientNonUIFeatures.tsx'), /const sessionName = useOysterunCurrentHostSessionName\(\);/);
  const client = read('oysterun/OysterunHostClient.ts');
  assert.match(client, /export function getOysterunCurrentHostSessionName\(\)[\s\S]{0,400}session_rows\.find\([\s\S]{0,200}return getOysterunBootstrappedHostSessionName\(\);/);
});

console.log(`PASS P506 settings sync and rename (${cases} cases)`);
process.exit(0);
