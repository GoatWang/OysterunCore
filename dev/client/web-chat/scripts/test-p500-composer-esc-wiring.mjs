import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// P500 correction 1 (Verifier 1 F1): the composer takes Esc for a / query only while the command menu is shown.
// The decision itself is tested in CommandAutocomplete.component.test.tsx; this checks RoomInput uses it.
const roomInput = await readFile(new URL('../src/app/features/room/RoomInput.tsx', import.meta.url), 'utf8');
const escape = roomInput.slice(roomInput.indexOf("if (isKeyHotkey('escape', evt))"));
assert.match(roomInput, /onRouteCMenuVisibleChange=\{handleRouteCCommandMenuVisible\}/, 'RoomInput receives the menu report');
assert.match(
  escape.slice(0, 400),
  /routeCComposerTakesEscape\(autocompleteQuery, routeCCommandMenuVisibleRef\.current\)/,
  'the Esc branch asks whether to take Esc'
);
console.log('P500 composer Esc wiring PASS');
