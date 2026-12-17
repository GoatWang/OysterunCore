import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// P591 (Owner 2026-11-17, OOM option 2): the existing restore-failure places say why in plain words: the row tag says
// "Out of memory" only when the Host confirmed it (Linux), "Suspected out of memory" otherwise; other failures keep
// "Restore failed". Host Preferences shows readable reasons instead of the Host's codes.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;
const read = (path) => readFileSync(`${src}${path}`, 'utf8');
const built = await esbuild.build({
  stdin: { contents: `export * from '${src}oysterun/OysterunRestoreFailureText.ts';`, resolveDir: src, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { oysterunRestoreFailureTag: tag, oysterunRestoreFailureReason: reason } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);
const OOM = 'provider_runtime_exited_suspected_out_of_memory';
let cases = 0;
const check = (name, fn) => { cases += 1; fn(); console.log(`PASS ${name}`); };

check('row tag: confirmed out of memory, suspected out of memory, other failures', () => {
  assert.equal(tag(OOM, true), 'Out of memory');
  assert.equal(tag(OOM, false), 'Suspected out of memory');
  assert.equal(tag(OOM), 'Suspected out of memory', 'macOS / unreadable counter: no confirmation field');
  assert.equal(tag('provider_runtime_restore_failed', true), 'Restore failed');
  assert.equal(tag(null), 'Restore failed');
});

check('Preferences reason: readable words, never the raw out-of-memory code', () => {
  assert.equal(reason(OOM, true), 'Out of memory');
  assert.equal(reason(OOM, false), 'Suspected out of memory');
  assert.equal(reason('provider_sign_in_required'), 'The provider needs you to sign in again');
  assert.equal(reason('provider_runtime_exited'), 'The provider could not resume this Session');
  assert.equal(reason('some_new_code'), 'some_new_code', 'an unknown code stays visible');
});

check('the two existing places use it; no new control', () => {
  for (const path of ['oysterun/OysterunSessionSwitcher.tsx', 'oysterun/surfaces/sessions/FolderSessionsSurface.tsx']) {
    const text = read(path);
    assert.match(text, /oysterunRestoreFailureTag\(row\.restore_failed_reason, row\.restore_failed_oom_confirmed\)/, path);
    assert.doesNotMatch(text, />\s*Restore failed\s*</, `${path}: no fixed "Restore failed" text left`);
  }
  const prefs = read('oysterun/surfaces/settings/HostPreferencesSurface.tsx');
  assert.match(prefs, /oysterunRestoreFailureReason\(entry\.reason, entry\.oom_confirmed\)/);
  assert.doesNotMatch(prefs, /\$\{entry\.reason\}/);
});

console.log(`P591 restore failure wording ${cases}/${cases} PASS`);
