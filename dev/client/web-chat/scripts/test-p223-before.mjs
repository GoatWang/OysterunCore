import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
const base = 'ee1bfbac5b3946ae248437a9f49a89446ae102e6';
const read = (path) => execFileSync('git', ['show', `${base}:${path}`], { encoding: 'utf8' });
const message = read('dev/client/web-chat/src/app/features/room/message/Message.tsx');
const timeline = read('dev/client/web-chat/src/app/features/room/RoomTimeline.tsx');
const failures = [];
function negative(name, fn) {
  try {
    fn();
    throw new Error('original unexpectedly passed');
  } catch (err) {
    if (err.message === 'original unexpectedly passed') throw err;
    failures.push({
      name,
      expected_failure: err.message,
      level: 'retained original source/function boundary, not browser',
    });
  }
}
negative('five ordered rows and shared short-template menu', () =>
  assert.ok(
    message.includes('Refer Message') &&
      message.includes('Copy Reference') &&
      message.includes('Go To Prompt')
  )
);
const start = message.indexOf('function buildOysterunRouteCMessageDebugInfoPayload(');
const end = message.indexOf('\ntype MessageQuickReactionsProps', start);
let builder = message
  .slice(start, end)
  .replace(
    /\n  room: Room,\n  mEvent: MatrixEvent,\n  eventId: string\n\): Record<string, string \| number> \| undefined/,
    '\n room, mEvent, eventId\n)'
  )
  .replace(/const payload: Record<string, string \| number>/, 'const payload');
const context = {
  getOysterunRouteCComposerDraftHostSessionId: () => 'source',
  getOysterunHostSessionChatFocusPath: () => '/app/sessions/source/chat?focus_event_id=%24A',
  window: { location: { origin: 'https://task.invalid' } },
  OYSTERUN_ROUTE_C_MESSAGE_DEBUG_INFO_SCHEMA: 'routec.message_debug_info.v1',
};
vm.createContext(context);
vm.runInContext(builder, context);
const selected = { getType: () => 'm.room.message', getSender: () => '@actor', getTs: () => 123 };
negative('old actual reference builder does not produce accepted short English bytes', () =>
  assert.ok(
    JSON.stringify(context.buildOysterunRouteCMessageDebugInfoPayload({}, selected, '$A')).endsWith(
      'User prompt: '
    )
  )
);
const block = timeline.slice(
  timeline.indexOf(
    '  const loadEventTimeline = useEventTimelineLoader(',
    timeline.indexOf('export function')
  ),
  timeline.indexOf(
    '\n  useLiveEventArrive(',
    timeline.indexOf(
      '  const loadEventTimeline = useEventTimelineLoader(',
      timeline.indexOf('export function')
    )
  )
);
negative('old historical error restores prior viewport instead of live bottom', () =>
  assert.ok(
    !block.includes('setTimeline(getInitialTimeline(room))') &&
      !block.includes('scrollToBottomRef.current.count += 1')
  )
);
console.log(JSON.stringify({ base, paired_negatives: failures }, null, 2));
