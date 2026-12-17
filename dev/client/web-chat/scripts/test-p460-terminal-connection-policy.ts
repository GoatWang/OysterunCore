import assert from 'node:assert/strict';
import {
  RECONNECT_DELAYS_MS,
  TERMINAL_CONNECT_ERROR,
  TERMINAL_CONNECT_TIMEOUT_MS,
  terminalConnectionDeadline,
  terminalConnectionRemaining,
  terminalReconnectDelay,
  terminalRetryStartBody,
} from '../src/oysterun/surfaces/terminal/terminalConnectionPolicy.ts';

const deadline = terminalConnectionDeadline(1_000);
assert.equal(deadline, 36_000);
assert.equal(terminalConnectionRemaining(deadline, deadline), 0);
assert.equal(TERMINAL_CONNECT_ERROR, 'Could not connect to this terminal.');

// /terminal/start never answers: its AbortController uses the same single 35 s budget.
assert.equal(TERMINAL_CONNECT_TIMEOUT_MS, 35_000);

// A WebSocket that never finishes its handshake, and an open socket that sends no
// seed/content, both exhaust the same deadline rather than starting another 35 s timer.
assert.equal(terminalConnectionRemaining(deadline, 35_999), 1);
assert.equal(terminalReconnectDelay(deadline, 36_000, 0), null);

// Fast handshake failures may retry cheaply, but their delays remain inside the
// original deadline. Worst case is one budget, never 5 × 35 s plus delays.
let now = 1_000;
for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt += 1) {
  const delay = terminalReconnectDelay(deadline, now, attempt);
  assert.notEqual(delay, null);
  now += delay!;
}
assert(now <= deadline);

// Host built the shell but its reply was lost: Retry asks for the existing active
// terminal, so /terminal/list remains at one rather than creating a second shell.
assert.deepEqual(terminalRetryStartBody(), { create_new: false });

console.log('ok - P460 terminal connection policy covers start, handshake, content timeout and reply-lost retry');
