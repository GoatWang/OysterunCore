import assert from 'node:assert/strict';
import test from 'node:test';
import { formatOysterunWebsiteHandoffError } from './routeCWebsitePopup';

test('P821 H26: handoff errors use plain user-facing copy with zero internal terms', () => {
  assert.equal(
    formatOysterunWebsiteHandoffError({ status: 401 }),
    'Sign in to the Host dashboard to open this website.'
  );
  assert.equal(
    formatOysterunWebsiteHandoffError(new Error('Failed to fetch')),
    "Couldn't open this website (Failed to fetch). Check your connection and try again."
  );
  assert.equal(
    formatOysterunWebsiteHandoffError({ message: 'denied' }),
    "Couldn't open this website. denied."
  );
  assert.equal(formatOysterunWebsiteHandoffError({}), "Couldn't open this website.");
});
