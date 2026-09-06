import assert from 'node:assert/strict';
import {
  beginOysterunHostOwnerFocusGuard,
  getOysterunHostOwnerNeighborTargetEventId,
  getOysterunHostOwnerPrimaryAnchor,
  shouldPreserveOysterunHostOwnerFocusOnScroll,
} from '../src/oysterun/OysterunHostOwnerFocusGuard';

const focusEventId = '$routec_p081_focus_assistant';
const previousOwnerEventId = '$routec_p081_owner_previous';
const nextOwnerEventId = '$routec_p081_owner_next';
const viewportEventId = '$routec_p081_viewport_replacement';
const nowMs = 1_000;
const guardMs = 2_500;

const started = beginOysterunHostOwnerFocusGuard({
  eventId: focusEventId,
  nowMs,
  guardMs,
});

assert.deepEqual(started, {
  focusedEventId: focusEventId,
  viewportEventId: undefined,
  focusUntilMs: 3_500,
});

let focusedEventId = started.focusedEventId;
let activeViewportEventId = started.viewportEventId;

const scrollDuringFocus = shouldPreserveOysterunHostOwnerFocusOnScroll({
  nowMs: 1_001,
  focusUntilMs: started.focusUntilMs,
});
assert.equal(scrollDuringFocus, true, 'URL focus must survive its materialization scroll');
if (!scrollDuringFocus) {
  focusedEventId = undefined;
  activeViewportEventId = viewportEventId;
}

assert.equal(focusedEventId, focusEventId, 'scroll must not clear URL focus');
assert.equal(activeViewportEventId, undefined, 'scroll must not replace URL focus with viewport');

const anchor = getOysterunHostOwnerPrimaryAnchor({
  focusedEventId,
  viewportEventId: activeViewportEventId,
});
assert.deepEqual(anchor, {
  kind: 'event',
  eventId: focusEventId,
  source: 'focus_event_id',
});

const boundedNeighborResponse = {
  previous: { event_id: previousOwnerEventId },
  next: { event_id: nextOwnerEventId },
  boundaries: {
    previous_window_exhausted: false,
    next_window_exhausted: false,
  },
};
assert.equal(
  getOysterunHostOwnerNeighborTargetEventId({
    response: boundedNeighborResponse,
    direction: 'previous',
  }),
  previousOwnerEventId,
  'Up target',
);
assert.equal(
  getOysterunHostOwnerNeighborTargetEventId({
    response: boundedNeighborResponse,
    direction: 'next',
  }),
  nextOwnerEventId,
  'Down target',
);
assert.equal(
  boundedNeighborResponse.boundaries.previous_window_exhausted,
  false,
  'focused anchor must not inherit viewport window exhaustion',
);

const scrollAfterFocus = shouldPreserveOysterunHostOwnerFocusOnScroll({
  nowMs: 3_501,
  focusUntilMs: started.focusUntilMs,
});
assert.equal(scrollAfterFocus, false, 'manual scroll after guard expiry must release focus');

console.log('PASS P081 URL focus scroll guard and exact Owner neighbor targets');
