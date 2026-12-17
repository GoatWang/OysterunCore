import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const fixture = mkdtempSync(join(root, 'node_modules/.p460-mirror-'));
try {
  const outfile = join(fixture, 'input.cjs');
  await build({ entryPoints: [join(root, 'src/oysterun/surfaces/terminal/terminalInput.ts')], outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const { textAddedToMirror, textCutByKeypress, InsertTextRecovery } = createRequire(import.meta.url)(outfile);
  assert.equal(textCutByKeypress({ type: 'keypress', charCode: 0x1f602, key: '😂' }), '😂', 'a keypress above U+FFFF is sent whole');
  assert.equal(textCutByKeypress({ type: 'keypress', charCode: 0x2764, key: '❤\ufe0f' }), '❤\ufe0f', 'a heart keeps its selector');
  for (const [charCode, key] of [[0x61, 'a'], [0xe9, 'é'], [0xff0c, '，'], [0x2764, '❤']]) {
    assert.equal(textCutByKeypress({ type: 'keypress', charCode, key }), null, 'ASCII, accents and full-width stay with xterm.js');
  }
  assert.equal(textCutByKeypress({ type: 'keydown', charCode: 0, key: '😂' }), null);
  const recovery = new InsertTextRecovery(() => 0);
  recovery.dataSent('😂');
  assert.equal(recovery.alreadySent('insertText', '😂', false), true, 'the input event of a sent emoji sends nothing');
  recovery.dataSent('❤');
  assert.equal(recovery.missing('insertText', '❤\ufe0f', false), '\ufe0f', 'a heart gets only its variation selector');
  assert.equal(recovery.missing('insertText', '❤\ufe0f', false), '❤\ufe0f', 'one send answers one input');
  recovery.dataSent('👍');
  assert.equal(recovery.missing('insertText', '👍🏽', false), '🏽', 'a skin tone follows its emoji');
  recovery.dataSent('a');
  assert.equal(recovery.missing('insertText', 'ab', false), 'ab', 'ASCII keeps its exact match');
  const rows = '% echo KEEPABC\nsecond row\n% ';
  assert.equal(textAddedToMirror('', ''), '');
  assert.equal(textAddedToMirror('你', ''), '你', 'with no rows the field is all typed text');
  assert.equal(textAddedToMirror(rows, rows), '', 'rows arriving are not typing');
  assert.equal(textAddedToMirror('', rows), '', 'rows leaving are not a delete');
  assert.equal(textAddedToMirror(rows.slice(0, 5), rows), '', 'a shorter field sends nothing');
  assert.equal(textAddedToMirror(`${rows}你好`, rows), '你好', 'composition after the rows');
  assert.equal(textAddedToMirror(`% echo你好 KEEPABC\nsecond row\n% `, rows), '你好', 'composition with the caret among the rows');
  assert.equal(textAddedToMirror(`你${rows}`, rows), '你', 'composition before the rows');
  assert.equal(textAddedToMirror(`${rows}${rows}`, rows), rows, 'only a real paste of the same text can add it');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
const surface = readFileSync(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.tsx'), 'utf8');
assert.match(surface, /event\.key === 'Backspace' && !composing\)[\s\S]*?return;/, 'a held delete keeps inert field text so iOS repeats');
assert.match(surface, /event\.keyCode === 229[\s\S]*?setField\('', ''\)/, 'IME composition starts from a genuinely empty field');
assert.doesNotMatch(surface, /COMPOSITION_STUCK|endStuckComposition|watchComposition/, 'elapsed time never terminates a slow composition');
assert.match(surface, /addEventListener\('blur', onCompositionBlur\)/, 'only an explicit blur may clear an unended composition');
assert.match(surface, /keyboardOpenRef\.current[\s\S]*HELD_DELETE_FAST_EXTRA/, 'delete acceleration applies only to the on-screen keyboard');
assert.match(surface, /Object\.defineProperty\(textarea, 'value'[\s\S]*textAddedToMirror\(fieldValue\(\), mirrorText\)/, 'xterm.js reads the field through the mirror filter');
assert.doesNotMatch(surface, /textarea\.value = value/, 'the rows are written only through setField');
assert.match(surface, /const endMirror = [\s\S]*classList\.remove\('terminal-input-selected'\)/, 'ending the rows ends the selection colour');
assert.match(surface, /!onHandle && event\.cancelable\) event\.preventDefault\(\)/, 'a swipe with a selection open does not pan the page');
assert.match(surface, /container\.scrollLeft \+= scrollX - point\.clientX/, 'a sideways swipe moves a wider follower');
console.log('PASS P460 xterm.js never reads the mirrored rows as input');
