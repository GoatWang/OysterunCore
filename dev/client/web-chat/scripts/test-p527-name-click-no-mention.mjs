import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// P527 (Owner 2026-11-14): clicking a sender name above a message no longer inserts an @mention into the composer;
// the name is plain text. Other mention paths (typing @, Refer Message, Session Reference) are unchanged. The click
// itself is checked in a real browser on a task Host; this test pins that no name click path is wired.
const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const message = read('src/app/features/room/message/Message.tsx');
const timeline = read('src/app/features/room/RoomTimeline.tsx');

test('the sender name is plain text: no button, no click handler', () => {
  const name = message.slice(message.indexOf('<Username'), message.indexOf('</Username>'));
  assert.ok(name.length > 0, 'Message renders the sender name');
  assert.doesNotMatch(name, /as="button"/, 'not a button');
  assert.doesNotMatch(name, /onClick=/, 'no click action');
  assert.match(name, /data-user-id=\{senderId\}/);
});

test('no name click inserts a mention anywhere in the timeline', () => {
  assert.doesNotMatch(message, /onUsernameClick/);
  assert.doesNotMatch(timeline, /onUsernameClick|handleUsernameClick/);
  assert.doesNotMatch(timeline, /createMentionElement/, 'the timeline no longer creates mentions');
  for (const entry of readdirSync(path.join(webChat, 'src'), { recursive: true })) {
    if (!/\.(tsx?|mjs|js)$/.test(entry)) continue;
    assert.doesNotMatch(read(path.join('src', entry)), /onUsernameClick/, entry);
  }
});

test('the composer @ autocomplete is still wired (other mention paths unchanged)', () => {
  assert.match(read('src/app/features/room/RoomInput.tsx'), /createMentionElement|MentionAutocomplete|UserMentionAutocomplete/);
});
