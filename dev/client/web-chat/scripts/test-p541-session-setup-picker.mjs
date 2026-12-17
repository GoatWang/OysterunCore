import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

// P541: the Session Setup runtime picker offers an Antigravity CLI that needs an
// update (its reason is shown, Start stays disabled), and nothing else that is
// not installed; an update-required Grok stays hidden as before P541.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');

const built = await esbuild.build({
  entryPoints: [path.join(webChat, 'src/oysterun/surfaces/sessions/sessionSetupProviderPicker.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const picker = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

const providers = [
  { id: 'claude', installation: { state: 'installed' } },
  { id: 'codex', installation: { state: 'installed' } },
  { id: 'xai', installation: { state: 'update_required' } },
  { id: 'agy', installation: { state: 'update_required' } },
  { id: 'opencode', installation: { state: 'not_installed' } },
];
const installed = (provider) => provider.installation?.state === 'installed';

test('a new Session offers installed providers and an update-required agy, not an update-required Grok', () => {
  const offered = picker.sessionSetupPickerProviders(providers, { resume: false, selectedId: 'codex', installed });
  assert.deepEqual(offered.map((provider) => provider.id), ['claude', 'codex', 'agy']);
});

test('only agy counts as update-required for the picker', () => {
  assert.equal(picker.agyUpdateRequired(providers[3]), true);
  assert.equal(picker.agyUpdateRequired(providers[2]), false, 'Grok keeps its earlier behaviour');
  assert.equal(picker.agyUpdateRequired({ id: 'agy', installation: { state: 'installed' } }), false);
});

test('resume keeps only the Session provider, whatever its state', () => {
  const offered = picker.sessionSetupPickerProviders(providers, { resume: true, selectedId: 'xai', installed });
  assert.deepEqual(offered.map((provider) => provider.id), ['xai']);
});
