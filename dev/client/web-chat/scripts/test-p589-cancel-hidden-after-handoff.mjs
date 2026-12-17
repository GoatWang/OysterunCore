import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P589 (Owner 2026-11-17 Q2): the per-message Cancel shows only while the message is still in the Host queue. Once the
// Host has handed it to the provider the button disappears (no new text or state; Stop ends the answer). A Cancel
// clicked in that same instant that the Host answers "too late" also just removes the button; only a real withdraw shows
// the existing "Canceled".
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
const {
  reconcileOysterunHost2CancelControls: reconcile,
  isOysterunCancelControlRenderStatus: rendered,
  isOysterunHost2CancelableProof: cancelable,
  resolveOysterunHost2CancelClick: resolveClick,
} = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

// The Host's proof right after hand-off: still host2_queued and cancelable (it waits for turn.started), but claimed.
const proof = (extra = {}) => ({
  host2_receipt_target_event_id: '$m',
  matrix_server_event_id: '$m',
  host2_intake_state: 'host2_queued',
  cancelable: true,
  agent_turn_started: false,
  provider_delivery_claimed: false,
  ...extra,
});
const handedOff = proof({ provider_delivery_claimed: true, provider_delivery_attempted: true });

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('queued in the Host: Cancel shows', () => {
  assert.equal(cancelable(proof(), '$m'), true);
  assert.equal(reconcile({}, ['$m'], [{ eventId: '$m', answered: true, proof: proof() }]).$m.status, 'ready');
});

check('handed to the provider: Cancel disappears, even though the intake still says cancelable', () => {
  assert.equal(cancelable(handedOff, '$m'), false);
  const state = reconcile({ $m: { status: 'ready', proof: proof() } }, ['$m'], [{ eventId: '$m', answered: true, proof: handedOff }]);
  assert.equal(rendered(state.$m.status), false);
});

check('a click answered "too late" removes the button; only accepted shows Canceled', () => {
  assert.equal(rendered('too_late'), false);
  assert.equal(rendered('accepted'), true);
  const message = read('app/features/room/message/Message.tsx');
  assert.doesNotMatch(message, /'Started'/, 'no "Started" label');
  assert.match(message, /if \(status === 'accepted'\) return 'Canceled';/);
  assert.match(message, /proof\.agent_turn_started === false &&\n\s+proof\.provider_delivery_claimed !== true;/);
});

check('the web Cancel goes through the Host decision shared with the iOS outbox Cancel', () => {
  const server = readFileSync(new URL('../../../../host-service/server.mjs', import.meta.url), 'utf8');
  const route = server.slice(server.indexOf('path === "/routec/matrix/host2-intake/cancel"'));
  assert.match(route.slice(0, 2000), /await sessionManager\.cancelRouteCMatrixUserEvent\(session\.id,/);
});

check('Verifier 1: a click answered HTTP 409 "too late" hides the button instead of "Cancel failed"', () => {
  // The web request helper throws on any non-2xx, with the Host payload on `data`.
  const tooLate = Object.assign(new Error('Route C Host request failed 409: Route C Host2 intake was already handed to the provider.'), {
    status: 409,
    data: { proof: { ...handedOff, cancel_outcome: 'too_late_to_cancel' } },
  });
  const resolved = resolveClick({ error: tooLate });
  assert.equal(resolved.status, 'too_late');
  assert.equal(resolved.proof.cancel_outcome, 'too_late_to_cancel');
  assert.equal(rendered(resolved.status), false, 'no button, no text');
  const started = Object.assign(new Error('409'), {
    status: 409,
    data: { proof: proof({ host2_intake_state: 'agent_turn_started', agent_turn_started: true, cancel_outcome: 'too_late_to_cancel' }) },
  });
  assert.equal(rendered(resolveClick({ error: started }).status), false);
  // Other failures keep the existing "Cancel failed".
  for (const failure of [
    Object.assign(new Error('409 not cancelable'), { status: 409, data: { proof: proof({ cancel_outcome: 'host2_intake_not_cancelable' }) } }),
    Object.assign(new Error('500'), { status: 500, data: {} }),
    new Error('network down'),
  ]) {
    const result = resolveClick({ error: failure });
    assert.equal(result.status, 'error');
    assert.equal(result.message, failure.message);
  }
  assert.equal(resolveClick({ proof: proof({ cancel_outcome: 'accepted' }) }).status, 'accepted');
  const timeline = read('app/features/room/RoomTimeline.tsx');
  assert.match(timeline, /const resolved = resolveOysterunHost2CancelClick\(\{ error: err \}\);\n\s+if \(resolved\.status === 'too_late'\)/);
});

console.log(`P589 web Cancel hidden after hand-off ${cases}/${cases} PASS`);
