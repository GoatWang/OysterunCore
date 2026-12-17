import assert from 'node:assert/strict';
import test from 'node:test';
import { unregisterLegacySiteWorker } from '../src/oysterun/unregisterLegacySiteWorker.js';

const origin = 'https://host.example';
const scope = origin + '/sites/';
const legacy = { scriptURL: origin + '/app/chat-assets/site-worker.js' };
const other = { scriptURL: legacy.scriptURL + '?v=2' };

for (const [name, registration, expected] of [
  ['active legacy worker', { scope, active: legacy }, 1],
  ['waiting legacy worker', { scope, waiting: legacy }, 1],
  ['installing legacy worker', { scope, installing: legacy }, 1],
  ['no registration', undefined, 0],
  ['empty registration', { scope }, 0],
  ['covering root scope', { scope: origin + '/', active: legacy }, 0],
  ['different script URL', { scope, active: other }, 0],
  ['replacement installing', { scope, active: legacy, installing: other }, 0],
]) {
  test(name, async () => {
    let removed = 0;
    const serviceWorkers = {
      async getRegistration(url) {
        assert.equal(url, scope);
        return registration && { ...registration, unregister: async () => { removed += 1; } };
      },
    };
    await unregisterLegacySiteWorker(serviceWorkers, origin);
    assert.equal(removed, expected);
  });
}
