import assert from 'node:assert/strict';
import test from 'node:test';

import { oysterunActionMenuAccessibility } from './actionMenuAccessibility';
import { folderSessionResumeAction } from './surfaces/sessions/FolderSessionsSurface';

test('P553 message and Chat action triggers have stable accessible names', () => {
  assert.deepEqual(oysterunActionMenuAccessibility('message'), { 'aria-label': 'Message actions' });
  assert.deepEqual(oysterunActionMenuAccessibility('chat'), { 'aria-label': 'Chat actions' });
});

test('P553 tapping unavailable Resume reveals the complete reason without resuming', () => {
  const reason = 'No conversation to resume: this Session was stopped before its first message.';
  const shown: string[] = [];
  let resumed = 0;
  folderSessionResumeAction({
    supported: false,
    reason,
    onResume: () => resumed += 1,
    showReason: (text) => shown.push(text),
  });
  assert.equal(resumed, 0);
  assert.deepEqual(shown, [reason]);
});

test('P553 available Resume still performs the original action', () => {
  let resumed = 0;
  folderSessionResumeAction({
    supported: true,
    reason: 'unused',
    onResume: () => resumed += 1,
    showReason: () => assert.fail('available Resume must not show a reason'),
  });
  assert.equal(resumed, 1);
});
