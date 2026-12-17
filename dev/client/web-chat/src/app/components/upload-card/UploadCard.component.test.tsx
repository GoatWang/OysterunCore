import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { CompactUploadCardProgress } from './UploadCard';

// Owner walk 2026-11-08 (option A): the upload card shows a spinner left of the progress
// bar while the upload runs; other users of the compact progress are unchanged.
const spinnerIndex = (tree: TestRenderer.ReactTestRenderer) => {
  const row = tree.root.findAll((node) => typeof node.type !== 'string' || node.props?.['data-oysterun-upload-busy-spinner'] === 'true');
  return row.findIndex((node) => node.props?.['data-oysterun-upload-busy-spinner'] === 'true');
};

test('a running upload shows the spinner before the percentage and the bar', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CompactUploadCardProgress sentBytes={5} totalBytes={10} busy />);
  });
  const spinners = tree.root.findAll((node) => node.props?.['data-oysterun-upload-busy-spinner'] === 'true');
  assert.equal(spinners.length > 0, true, 'spinner shown');
  const json = JSON.stringify(tree.toJSON());
  assert.ok(json.indexOf('data-oysterun-upload-busy-spinner') < json.indexOf('50%'), 'spinner is left of the progress');
  assert.ok(spinnerIndex(tree) >= 0);
});

test('without busy the compact progress has no spinner', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CompactUploadCardProgress sentBytes={5} totalBytes={10} />);
  });
  assert.equal(tree.root.findAll((node) => node.props?.['data-oysterun-upload-busy-spinner'] === 'true').length, 0);
});
