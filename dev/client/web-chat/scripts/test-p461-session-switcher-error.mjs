import assert from 'node:assert/strict';

import { clearRecoveredSessionSwitcherError } from '../src/oysterun/sessionSwitcherError.mjs';

const collectionError = { owner: 'collection', message: 'Could not load Sessions.' };
const activityError = { owner: 'activity', message: 'Could not load Session activity.' };

assert.equal(
  clearRecoveredSessionSwitcherError(activityError, {
    core_status: 'ready',
    decoration_status: 'ready',
  }),
  null,
  'a successful background activity refresh clears an activity error'
);
assert.equal(
  clearRecoveredSessionSwitcherError(activityError, {
    core_status: 'ready',
    decoration_status: 'failed',
  }),
  activityError,
  'an activity error stays visible while activity reads keep failing'
);
assert.equal(
  clearRecoveredSessionSwitcherError(collectionError, {
    core_status: 'failed',
    decoration_status: 'ready',
  }),
  collectionError,
  'decoration recovery does not clear a Session-list error'
);
assert.equal(
  clearRecoveredSessionSwitcherError(collectionError, {
    core_status: 'ready',
    decoration_status: 'failed',
  }),
  null,
  'core recovery clears a Session-list error independently of activity reads'
);

console.log('P461 Session switcher recovery checks passed.');
