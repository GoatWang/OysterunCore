import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', 'p496-palette-search-test.mjs');

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/shortcutPalette.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const { filterShortcutSessions } = await import(
  `${pathToFileURL(compiled).href}?p496=${Date.now()}`
);

const row = (session_id, session_name, overrides = {}) => ({
  session_id,
  session_name,
  tags: [],
  agent_folder: '/agents/default',
  runtime: 'codex',
  model: 'gpt-6.1-sol',
  ...overrides,
});

// Deliberately put competing name matches first so every ranking level is observable.
const rows = [
  row('feed0000-1111-2222-3333-000000000001', 'Walk Return'),
  row('beef0000-1111-2222-3333-000000000002', 'Night Walk B Notes'),
  row('cafe0000-1111-2222-3333-000000000003', 'Walk Beta'),
  row('abcd1200-1111-2222-3333-000000000004', 'Walk B'),
  row('d00d0000-1111-2222-3333-000000000005', 'Walk Work D', {
    tags: ['walk-work'],
    agent_folder: '/agents/shared-work',
  }),
  row('c0de0000-1111-2222-3333-000000000006', 'Walk Work C', {
    tags: ['walk-work'],
    agent_folder: '/agents/shared-work',
  }),
  row('f00d0000-1111-2222-3333-000000000007', 'Provider Sample', {
    runtime: 'grok',
    model: 'grok-code-fast-1',
  }),
  row('1234abcd-1111-2222-3333-000000000008', 'Folder Sample', {
    agent_folder: '/agents/oyster-team',
  }),
  row('9876abcd-1111-2222-3333-000000000009', 'Tag Sample', { tags: ['billing'] }),
  row('7654abcd-1111-2222-3333-000000000010', 'Other Session'),
];

const ids = (query) => filterShortcutSessions(rows, query).map(({ session_id }) => session_id);
const names = (query) => filterShortcutSessions(rows, query).map(({ session_name }) => session_name);

assert.deepEqual(names(''), rows.map(({ session_name }) => session_name), 'empty keeps current order');
assert.deepEqual(names('Walk B').slice(0, 3), ['Walk B', 'Walk Beta', 'Night Walk B Notes']);
assert.equal(names('Walk B')[0], 'Walk B', 'full name equality ranks first');
assert.deepEqual(names('Return'), ['Walk Return'], 'part of a name still matches');
assert.deepEqual(names('walk work c').slice(0, 2), ['Walk Work C', 'Walk Work D']);
assert.deepEqual(names('billing'), ['Tag Sample'], 'tag matches');
assert.deepEqual(names('oyster-team'), ['Folder Sample'], 'folder matches');
assert.deepEqual(names('agents'), [], 'a parent-directory word does not match as a folder name');
assert.deepEqual(names('users'), [], 'a common ancestor directory does not match');
assert.deepEqual(names('grok fast'), ['Provider Sample'], 'provider and model match word by word');
assert.deepEqual(ids('abcd'), ['abcd1200-1111-2222-3333-000000000004'], '4-char ID prefix matches');
assert.deepEqual(ids('abcd12'), ['abcd1200-1111-2222-3333-000000000004'], 'longer ID prefix matches');
assert.deepEqual(ids('cd1'), [], 'middle ID fragment never matches');
assert.deepEqual(ids('abc'), [], 'ID prefixes shorter than four characters never match');
assert.deepEqual(names('no-such-session'), [], 'no match is empty');

// Typing and deleting recompute from the complete input without disturbing the source order.
assert.equal(names('W')[0], 'Walk Return');
assert.equal(names('Walk')[0], 'Walk Return');
assert.equal(names('Walk B')[0], 'Walk B');
assert.equal(names('Walk')[0], 'Walk Return', 'deleting restores the earlier result/order');
assert.deepEqual(names(''), rows.map(({ session_name }) => session_name), 'deleting all restores empty');

const palette = readFileSync(path.join(webChat, 'src/oysterun/OysterunShortcutPalette.tsx'), 'utf8');
assert.match(palette, /mode === 'sessions' && next\.startsWith\('>'\)/, 'typing > enters commands');
assert.match(palette, /mode === 'commands' && !next\.startsWith\('>'\)/, 'deleting > returns to Sessions');
assert.match(palette, /if \(event\.key === 'ArrowDown' \|\| event\.key === 'ArrowUp'\)/);
assert.match(palette, /if \(event\.key === 'Enter'\)/);
assert.match(palette, /if \(event\.key === 'Escape'\)/);

console.log('PASS P496 Session palette matching, ranking, transitions, and unchanged command mode');
