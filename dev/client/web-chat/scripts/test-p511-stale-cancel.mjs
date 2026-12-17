import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P511 (proposal 20261112_0): the per-message "Cancel queued delivery" button is
// shown only while that message is still queued, from the newest Host proof; an
// interrupt, a control outcome, the message starting or a later turn hides it.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;
const read = (path) => readFileSync(`${src}${path}`, 'utf8');

const built = await esbuild.build({
  stdin: {
    contents: `export * from '${src}oysterun/OysterunMessageLifecycleSelectors.ts';`,
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { reconcileOysterunHost2CancelControls: reconcile, isOysterunCancelControlRenderStatus } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

const proof = (eventId, extra = {}) => ({
  host2_receipt_target_event_id: eventId,
  matrix_server_event_id: eventId,
  host2_intake_state: 'host2_queued',
  cancelable: true,
  agent_turn_started: false,
  ...extra,
});
const started = (eventId) =>
  proof(eventId, { host2_intake_state: 'agent_turn_started', cancelable: false, agent_turn_started: true });
const answered = (eventId, p) => ({ eventId, answered: true, proof: p });
const shown = (state) => Boolean(state) && isOysterunCancelControlRenderStatus(state.status);

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('queued message shows Cancel; once it starts the Cancel goes', () => {
  const ready = [];
  let state = reconcile({}, ['$m2'], [answered('$m2', proof('$m2'))], (id) => ready.push(id));
  assert.equal(state.$m2.status, 'ready');
  assert.deepEqual(ready, ['$m2'], 'shown once');
  state = reconcile(state, ['$m2'], [answered('$m2', proof('$m2'))], (id) => ready.push(id));
  assert.deepEqual(ready, ['$m2'], 'not recorded again while it stays');
  state = reconcile(state, ['$m2'], [answered('$m2', started('$m2'))]);
  assert.equal(shown(state.$m2), false);
});

check('interrupted or no longer queued: hidden, also after an earlier failed click', () => {
  for (const before of ['ready', 'error', 'too_late']) {
    const current = { $m1: { status: before, proof: proof('$m1') } };
    const interrupted = proof('$m1', { host2_intake_state: 'interrupted', cancelable: false });
    const state = reconcile(current, ['$m1'], [answered('$m1', interrupted)]);
    assert.equal(shown(state.$m1), false, `${before} -> interrupted`);
  }
  const delivered = proof('$m1', { provider_delivery_claimed: true, cancelable: false });
  assert.equal(shown(reconcile({ $m1: { status: 'ready', proof: proof('$m1') } }, ['$m1'], [answered('$m1', delivered)]).$m1), false);
});

check('a message that is no longer a candidate loses its Cancel at once', () => {
  const current = { $old: { status: 'ready', proof: proof('$old') }, $new: { status: 'ready', proof: proof('$new') } };
  const state = reconcile(current, ['$new'], []);
  assert.equal(state.$old, undefined);
  assert.equal(state.$new.status, 'ready');
  assert.deepEqual(reconcile(current, [], []), {}, 'no candidates: nothing shown');
});

check('no answer from the Host keeps what the page shows', () => {
  const current = { $m2: { status: 'ready', proof: proof('$m2') } };
  const state = reconcile(current, ['$m2'], [{ eventId: '$m2', answered: false }]);
  assert.equal(state.$m2, current.$m2);
});

check("the user's own cancel: in progress stays, accepted shows Canceled, then a started proof hides it", () => {
  const canceling = { $m2: { status: 'canceling', proof: proof('$m2') } };
  assert.equal(reconcile(canceling, [], [answered('$m2', started('$m2'))]).$m2.status, 'canceling');
  const accepted = { $m2: { status: 'accepted', proof: proof('$m2') } };
  const canceled = proof('$m2', { host2_intake_state: 'canceled', cancelable: false, cancel_outcome: 'accepted' });
  assert.equal(reconcile(accepted, ['$m2'], [answered('$m2', canceled)]).$m2.status, 'accepted');
  assert.equal(reconcile(accepted, ['$m2'], [answered('$m2', proof('$m2'))]).$m2.status, 'accepted', 'not back to Cancel');
  assert.equal(shown(reconcile(accepted, ['$m2'], [answered('$m2', started('$m2'))]).$m2), false);
});

check('polling: each read has its own deadline and a wake key re-reads at once', () => {
  const cache = read('oysterun/OysterunMessageLifecycleCache.ts');
  assert.match(cache, /const OYSTERUN_HOST2_CANCEL_READ_DEADLINE_MS = 10_000;/);
  assert.match(cache, /Promise\.race\(\[read, deadline\]\)/);
  assert.match(cache, /\}, \[roomId, candidateEventIdsKey, relatedPollingAllowed, wakeKey\]\);/);
  assert.doesNotMatch(cache, /existingState\.status === 'ready'/, 'no ready entry is kept without a proof');
  const timeline = read('app/features/room/RoomTimeline.tsx');
  assert.match(timeline, /new Set\(\['control\.outcome', 'session_lifecycle'\]\)/);
  assert.match(timeline, /wakeKey: oysterunHost2CancelWakeKey,/);
  assert.match(timeline, /routeCRespondingState\.providerLifecycleState \?\? ''/);
});

console.log(`PASS P511 stale Cancel (${cases} cases)`);
process.exit(0);
