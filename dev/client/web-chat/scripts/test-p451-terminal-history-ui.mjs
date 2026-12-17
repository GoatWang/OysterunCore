import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(
  join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.tsx'),
  'utf8'
);
const css = readFileSync(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.css'), 'utf8');

assert.doesNotMatch(source, /Terminals on this Host/);
assert.doesNotMatch(source, /terminal-close-confirmation/);
assert.doesNotMatch(source, />Restart</);
assert.match(source, /process_running/);
assert.match(source, /terminal-tab-row/);
assert.match(source, /terminal-tab-close/);
assert.match(source, /No terminals open/);
assert.match(source, /New terminal \(limit reached\)/);
assert.match(source, /connectFailureMessage \|\| TERMINAL_CONNECT_ERROR/);
assert.ok(source.indexOf('className="terminal-screen"') < source.indexOf('{failureVisible ?'));
assert.ok(source.indexOf('{failureVisible ?') < source.indexOf(': emptyVisible ?'));
assert.match(source, /Sized by another device/);
assert.doesNotMatch(source, /window\.confirm/);
assert.match(source, /createNew \? \{ create_new: true \} : terminalRetryStartBody\(\)/);
assert.match(source, /AbortController/);
assert.match(source, /setConnection\('connecting'\)[\s\S]*requestAnimationFrame\(\(\) => \{[\s\S]*connect\(selected, false, true\)/);
assert.match(source, /TERMINAL_CONNECT_TIMEOUT_MS/);
assert.match(source, /connectDeadlineRef\.current = terminalConnectionDeadline\(Date\.now\(\)\)/);
assert.match(source, /terminalConnectionRemaining\(connectDeadlineRef\.current, Date\.now\(\)\)/);
assert.match(source, /terminalReconnectDelay/);
assert.match(source, /if \(!current && items\[0\]\)/);
assert.match(source, /subscribeOysterunSessionCollectionChange/);
assert.doesNotMatch(source, /setInterval\(sync/);
assert.match(source, /remaining\[closedIndex\]/);
assert.match(source, /box\.style\.overflow = 'auto'/);
assert.doesNotMatch(source, /element\.style\.marginTop = `-\$\{overflow\}px`/);
assert.match(source, /className="terminal-card" hidden=\{!screenVisible\}/);
assert.match(source, /termRef\.current\?\.reset\(\)/);
assert.match(css, /\.terminal-screen\s*\{[\s\S]*overflow:\s*hidden/);
assert.match(css, /\.terminal-card\[hidden\]\s*\{\s*display:\s*none/);

const compiled = transformSync(source, { loader: 'tsx', jsx: 'automatic', target: 'es2022' });
assert.match(compiled.code, /terminal-tab-row/);
console.log('ok - P460 terminal tabs and failure state compile');
