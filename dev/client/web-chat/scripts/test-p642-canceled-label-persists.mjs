import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P642 (Owner 2026-11-23 decision A): a canceled queued message (text or any attachment) keeps "Canceled" after its
// turn ends, after a reload and after re-entering the Session, and the button is never clickable again. The label
// comes from the Host's durable cancel outcome in the room timeline, not from the intake polling, which clears its
// controls when the turn ends and starts empty after a reload.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const root = new URL('../', import.meta.url).pathname;
const src = `${root}src/`;
const built = await esbuild.build({
  stdin: {
    contents: `export * from '${src}oysterun/OysterunMessageLifecycleSelectors.ts';`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const {
  collectOysterunAcceptedCancelControls: collect,
  isOysterunCancelControlRenderStatus,
  reconcileOysterunHost2CancelControls,
} = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const { buildCancelOutcomeSemantic } = await import(
  new URL('../../../../host-service/routec-host2-intake-state.mjs', import.meta.url)
);

const SEMANTIC = 'org.oysterun.semantic.v1';
const TARGET = '$routec_9a3ee13cc1bfdc211379400caa28bcf60f22a1b0';
const record = {
  source_user_event_id: TARGET,
  server_event_id: TARGET,
  host_session_id: '8d412f51-cff8-489f-a343-416b5ae54fea',
  matrix_room_id: '!oysterun-routec-8d412f51-cff8-489f-a343-416b5ae54fea:oysterun.local',
  host2_intake_state: 'canceled',
  agent_turn_started: false,
};
const outcomePayload = (outcome) =>
  buildCancelOutcomeSemantic({ record, controlRequestId: 'routec_cancel_p642', outcome })[SEMANTIC];
// What a turn end (polling not allowed) and a reload or re-entry (fresh page state) leave in the polling state.
const afterTurnEnd = {};
const afterReloadPoll = reconcileOysterunHost2CancelControls({}, [TARGET], [
  {
    eventId: TARGET,
    answered: true,
    proof: { ...collect([outcomePayload('accepted')])[TARGET].proof, marker: 'host_proof' },
  },
]);
// The timeline's render rule (RoomTimeline.tsx): the durable outcome first, then the polling state.
const renderState = (timelineControls, pollingControls) =>
  timelineControls[TARGET] ?? pollingControls[TARGET];

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check("the Host's accepted cancel outcome marks its target message Canceled", () => {
  const controls = collect([undefined, outcomePayload('accepted')]);
  assert.deepEqual(Object.keys(controls), [TARGET]);
  const { status, proof } = controls[TARGET];
  assert.equal(status, 'accepted');
  assert.equal(isOysterunCancelControlRenderStatus(status), true);
  assert.equal(proof.host2_receipt_target_event_id, TARGET);
  assert.equal(proof.cancelable, false);
  assert.equal(proof.cancel_outcome, 'accepted');
  assert.equal(proof.host_session_id, record.host_session_id);
});

check('too-late or other outcomes and other control outcomes mark nothing', () => {
  assert.deepEqual(collect([outcomePayload('too_late_to_cancel')]), {});
  assert.deepEqual(collect([{ ...outcomePayload('accepted'), control_kind: 'interrupt' }]), {});
  assert.deepEqual(collect([{ ...outcomePayload('accepted'), target_user_event_id: null }]), {});
});

check('turn end: the polling state is cleared and the label stays Canceled', () => {
  assert.equal(renderState({}, afterTurnEnd), undefined);
  assert.equal(renderState(collect([outcomePayload('accepted')]), afterTurnEnd).status, 'accepted');
});

check('reload or re-enter: fresh polling maps the proof to hidden and the label stays Canceled', () => {
  assert.equal(afterReloadPoll[TARGET].status, 'hidden');
  assert.equal(renderState(collect([outcomePayload('accepted')]), afterReloadPoll).status, 'accepted');
});

check('the timeline and the message use these rules; Canceled is not clickable', () => {
  const timeline = readFileSync(`${src}app/features/room/RoomTimeline.tsx`, 'utf8');
  assert.match(timeline, /collectOysterunAcceptedCancelControls\(\s*oysterunTimelineSemanticPayloads\s*\)/);
  assert.match(
    timeline,
    /oysterunAcceptedCancelControlsByEventId\[mEventId\] \?\? oysterunCancelControlsByEventId\[mEventId\]/
  );
  const message = readFileSync(`${src}app/features/room/message/Message.tsx`, 'utf8');
  assert.match(message, /const disabled = status !== 'ready';/);
  assert.match(message, /if \(status === 'accepted'\) return 'Canceled';/);
});

console.log(`p642 canceled label persists: ${cases} cases passed`);
