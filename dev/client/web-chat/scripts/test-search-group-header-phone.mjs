// Owner walk 2026-11-04 (iPhone App): the Message Search result-group header cut
// the Session name to "P447 Lon…". On a phone the name gets its own full line,
// folder and last-active go to the second line; desktop is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => fs.readFileSync(path.resolve(here, relative), 'utf8');
const search = read('../src/oysterun/surfaces/search/OysterunMessageSearch.tsx');
const css = read('../src/oysterun/surfaces/search/OysterunMessageSearch.css');

test('the group header marks its name and folder and loads the phone layout', () => {
  assert.match(search, /import '\.\/OysterunMessageSearch\.css';/);
  assert.match(search, /<Header size="300" data-oysterun-search-group-header="true">/);
  assert.match(search, /data-oysterun-search-group-heading="true"/);
  assert.match(search, /<Text size="H4" truncate data-oysterun-search-group-name="true">\n\s+\{group\.session_name\}/);
  assert.match(search, /data-oysterun-search-group-folder="true"/);
});

test('only the phone width changes: the name is not truncated and fills the first line', () => {
  const outside = css.replace(/@media \(max-width: 599px\), \(max-height: 479px\) \{[\s\S]*\}\s*$/, '');
  assert.doesNotMatch(outside, /\{/, 'no rule outside the phone media query, so desktop is unchanged');
  const name = /\[data-oysterun-search-group-name='true'\] \{([^}]*)\}/.exec(css)[1];
  assert.match(name, /flex: 1 1 calc\(100% - 40px\);/);
  assert.match(name, /white-space: normal;/);
  assert.match(name, /text-overflow: clip;/);
  assert.match(css, /\[data-oysterun-search-group-heading='true'\] \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\[data-oysterun-search-group-header='true'\] \{[^}]*height: auto;/);
});
