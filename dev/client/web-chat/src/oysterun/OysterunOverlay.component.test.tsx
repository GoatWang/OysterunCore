import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { OysterunOverlay } from './OysterunOverlay';

// The overlay is portaled to document.body (P699-B: escapes a backdrop-filter
// containing block), so it is rendered with react-dom into the test page and
// read from document.body, not from the mount node.
test('shared overlay fills one dialog with replaceable content and ordered actions', () => {
  const calls: string[] = [];
  const mount = document.createElement('div');
  mount.id = 'overlay-test-mount';
  document.body.appendChild(mount);
  const root = createRoot(mount);
  act(() => {
    root.render(
      <OysterunOverlay
        open
        title="Restart Host?"
        actions={[
          { label: 'Restart Host', kind: 'primary', onClick: () => calls.push('restart') },
          { label: 'Cancel', onClick: () => calls.push('cancel') },
        ]}
      >
        <p>The page stays signed in while the Host restarts.</p>
      </OysterunOverlay>
    );
  });
  const dialogs = document.body.querySelectorAll('[role="dialog"]');
  assert.equal(dialogs.length, 1);
  const dialog = dialogs[0];
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(mount.contains(dialog), false, 'portaled to document.body, outside the mount node');
  assert.match(dialog.textContent ?? '', /The page stays signed in while the Host restarts\./);
  const buttons = [...dialog.querySelectorAll('button')];
  assert.deepEqual(
    buttons.map((button) => button.textContent),
    ['Restart Host', 'Cancel']
  );
  act(() => buttons[0].click());
  assert.deepEqual(calls, ['restart']);
  act(() =>
    root.render(
      <OysterunOverlay open={false} title="Done">
        <p>Done</p>
      </OysterunOverlay>
    )
  );
  assert.equal(document.body.querySelectorAll('[role="dialog"]').length, 0);
  act(() => root.unmount());
  mount.remove();
});
