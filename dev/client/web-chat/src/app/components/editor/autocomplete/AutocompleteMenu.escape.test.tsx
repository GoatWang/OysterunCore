import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AutocompleteMenu } from './AutocompleteMenu';

test('Escape closes composer autocomplete and stops the global fallback', async () => {
  let closed = 0;
  let stopped = 0;
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <AutocompleteMenu headerContent="Matches" requestClose={() => (closed += 1)}>
        <button type="button">Candidate</button>
      </AutocompleteMenu>
    );
  });
  const menu = tree!.root.findByProps({
    'data-oysterun-routec-autocomplete-focus-owner': 'editor',
  });
  act(() => {
    menu.props.onKeyDown({
      key: 'Escape',
      stopPropagation: () => {
        stopped += 1;
      },
    });
  });
  assert.equal(closed, 1);
  assert.equal(stopped, 1);
  tree!.unmount();
});
