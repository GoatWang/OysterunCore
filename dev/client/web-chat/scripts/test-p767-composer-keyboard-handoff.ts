import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { holdKeyboardForComposer, releaseComposerKeyboardStandIn } from '../src/oysterun/OysterunComposerKeyboardHandoff';

const dom = new JSDOM('<body><div id="frame" data-oysterun-editor-frame=""><input id="anchor"></div><input id="other"><input id="loose"></body>');
const doc = dom.window.document;
const anchor = doc.getElementById('anchor')!;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
const owner = { current: null as HTMLTextAreaElement | null };
let touch = false;
dom.window.matchMedia = () => ({ matches: touch } as MediaQueryList);
holdKeyboardForComposer(owner, anchor);
assert.equal(doc.querySelector('textarea'), null);
touch = true;
holdKeyboardForComposer(owner, anchor);
const first = doc.querySelector('textarea')!;
assert.ok(first);
assert.equal(doc.activeElement, first);
// WF-WEB W4: the stand-in is the composer frame's own last child, out of layout, so iOS Safari scrolls the
// composer above the keyboard when it takes focus; never a fixed field on the body.
assert.equal(first.parentElement, doc.getElementById('frame'));
assert.equal(first.parentElement?.lastElementChild, first);
assert.equal(first.style.position, 'absolute');
assert.equal(first.style.top, '');
// Safari does not reveal a fully transparent or 1px field: keep it opaque with transparent paint, one line tall.
assert.equal(first.style.opacity, '');
assert.equal(first.style.color, 'transparent');
assert.equal(first.style.caretColor, 'transparent');
assert.equal(first.style.width, '16px');
assert.equal(first.style.height, '24px');
assert.equal(first.dispatchEvent(new dom.window.Event('beforeinput', { cancelable: true })), false);
first.value = 'uncommitted input';
first.dispatchEvent(new dom.window.Event('input'));
assert.equal(first.value, '');
anchor.focus();
assert.equal(first.isConnected, false);
assert.equal(doc.activeElement, anchor);
releaseComposerKeyboardStandIn(owner);
assert.equal(owner.current, null);
// Cleanup is local to the recording composer, even when two rooms overlap.
const other = { current: null as HTMLTextAreaElement | null };
holdKeyboardForComposer(owner, anchor);
holdKeyboardForComposer(other, anchor);
releaseComposerKeyboardStandIn(owner);
assert.equal(doc.activeElement, other.current);
assert.equal(other.current?.isConnected, true);
releaseComposerKeyboardStandIn(other);
assert.equal(doc.querySelector('textarea'), null);
// An editable outside a composer frame gets no stand-in.
holdKeyboardForComposer(owner, doc.getElementById('loose'));
assert.equal(owner.current, null);
assert.equal(doc.querySelector('textarea'), null);
dom.window.close();

// Guard the RoomInput wiring for Stop, Cancel and both asynchronous failure paths.
const room = readFileSync(new URL('../src/app/features/room/RoomInput.tsx', import.meta.url), 'utf8');
const cancel = room.slice(room.indexOf('const cancelVoiceInput ='), room.indexOf('}, [clearVoiceInputFocusRequest]);', room.indexOf('const cancelVoiceInput =')));
const finalize = room.slice(room.indexOf('const finalizeVoiceInput ='), room.indexOf('voiceInputFinalizeRef.current = (action'));
const recovery = room.slice(room.indexOf('const recoverVoiceInput ='), room.indexOf('recoverVoiceRef.current = recoverVoiceInput;'));
assert.match(cancel, /releaseComposerKeyboardStandIn\(voiceKeyboardStandIn\)/);
assert.match(finalize, /action === 'append' && reason === 'user'\)\s*holdKeyboardForComposer/);
assert.ok(finalize.indexOf('holdKeyboardForComposer') < finalize.indexOf('await recording.stop'));
assert.match(finalize, /catch \(error\) \{\s*if \(voiceKeyboardStandIn.current === heldKeyboard\)\s*releaseComposerKeyboardStandIn/);
assert.match(recovery, /catch \(error\) \{\s*if \(!current\(\)\) return;\s*releaseComposerKeyboardStandIn/);
