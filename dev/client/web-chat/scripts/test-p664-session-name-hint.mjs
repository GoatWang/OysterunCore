import assert from 'node:assert/strict';
import { generatedSessionName } from '../src/oysterun/sessionIdentity.js';
const names = Array.from({ length: 20 }, () => generatedSessionName('/tmp/2027_ItalyTrip'));
for (const name of names) assert.match(name, /^2027-italytrip-[a-z0-9]{5}$/);
assert.ok(new Set(names).size > 1);
