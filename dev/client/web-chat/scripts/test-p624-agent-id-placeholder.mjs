import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { folderAgentId } from '../src/oysterun/sessionIdentity.js';

const source = readFileSync(new URL('../src/oysterun/surfaces/sessions/SessionSetupSurface.tsx', import.meta.url), 'utf8');
assert.doesNotMatch(source, /id="create-agent-id"/);
assert.equal(folderAgentId('/tmp/2027_ItalyTrip/'), '2027-italytrip');
assert.equal(folderAgentId('/tmp/---'), 'agent');
