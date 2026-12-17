import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import React, { useEffect, useRef, useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const read = (path) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const source = read('app/pages/client/ClientRoot.tsx');
const ast = ts.createSourceFile(
  'ClientRoot.tsx',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let boundary, opening;
function walk(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'RouteCRoomEntryTimelineBoundary')
    boundary = node.getText(ast);
  if (
    ts.isJsxOpeningElement(node) &&
    node.tagName.getText(ast) === 'RouteCRoomEntryTimelineBoundary'
  )
    opening = node.getText(ast);
  ts.forEachChild(node, walk);
}
walk(ast);
assert.ok(boundary && opening);
// Preserve the actual production call-site attributes (especially its React key).
const wrapper = `function Tree({room, enabled=true, children}) { const boundMatrixRoom=room; const hostSessionId=enabled?'session':undefined; return (${opening}{children}</RouteCRoomEntryTimelineBoundary>); }`;
const loaderSource = read('app/components/ServerConfigsLoader.tsx');
const loaderAst = ts.createSourceFile(
  'Loader.tsx',
  loaderSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let load;
function findLoad(node) {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(loaderAst) === 'useCallback' &&
    node.arguments[0]?.getText(loaderAst).includes('mx.getCapabilities')
  )
    load = node.arguments[0].getText(loaderAst);
  ts.forEachChild(node, findLoad);
}
findLoad(loaderAst);
assert.ok(load);
const events = { TimelineReset: 'reset', TimelineRefresh: 'refresh' };
function room(id) {
  const value = new EventEmitter();
  value.roomId = id;
  value.timeline = {};
  value.getUnfilteredTimelineSet = () => ({ getLiveTimeline: () => value.timeline });
  return value;
}
function harness() {
  let ownedRebuild = false;
  const counts = { mounts: 0, unmounts: 0, capabilities: 0, upload: 0, auth: 0 };
  const context = {
    React,
    useEffect,
    useRef,
    useState,
    RoomEvent: events,
    isOysterunLiveTimelineRebuildInProgress: () => ownedRebuild,
    mx: {
      getCapabilities: async () => {
        counts.capabilities++;
        return {};
      },
      getMediaConfig: async () => {
        counts.upload++;
        return {};
      },
      getAuthMetadata: async () => {
        counts.auth++;
        return {};
      },
    },
    // Since P712 the loader reads the upload policy through readMediaPolicy(mx); one call = one getMediaConfig read.
    readMediaPolicy: (client) => client.getMediaConfig(),
    promiseFulfilledResult: (r) => (r.status === 'fulfilled' ? r.value : undefined),
    validateAuthMetadata: (x) => x,
    console,
  };
  vm.createContext(context);
  vm.runInContext(
    ts.transpileModule(boundary + '\n' + wrapper + '\nvar load=' + load, {
      compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context
  );
  function Chat() {
    useEffect(() => {
      counts.mounts++;
      void context.load();
      return () => {
        counts.unmounts++;
      };
    }, []);
    return null;
  }
  let renderer;
  return {
    counts,
    async show(r, enabled = true) {
      await act(async () => {
        const tree = React.createElement(
          context.Tree,
          { room: r, enabled },
          React.createElement(Chat)
        );
        if (renderer) renderer.update(tree);
        else renderer = TestRenderer.create(tree);
      });
    },
    async reset(r, { owned = false, replace = true, event = 'reset' } = {}) {
      ownedRebuild = owned;
      await act(async () => {
        if (replace) r.timeline = {};
        r.emit(event);
      });
      ownedRebuild = false;
    },
    async close() {
      await act(async () => renderer.unmount());
    },
  };
}
test('full open and A/B/A/B switches each mount once and run actual loader reads once', async () => {
  const h = harness(),
    a = room('A'),
    b = room('B');
  for (const [index, r] of [a, b, a, b].entries()) {
    await h.show(r);
    assert.equal(h.counts.mounts, index + 1);
    assert.equal(h.counts.capabilities, index + 1);
    assert.equal(h.counts.upload, index + 1);
    assert.equal(h.counts.auth, index + 1);
  }
  await h.close();
  assert.equal(a.listenerCount('reset'), 0);
  assert.equal(b.listenerCount('reset'), 0);
});
test('real same-room reset remounts, duplicate reset/refresh does not', async () => {
  const h = harness(),
    a = room('A');
  await h.show(a);
  await h.reset(a);
  assert.equal(h.counts.mounts, 2);
  await h.reset(a, { replace: false });
  await h.reset(a, { replace: false, event: 'refresh' });
  assert.equal(h.counts.mounts, 2);
  await h.reset(a, { event: 'refresh' });
  assert.equal(h.counts.mounts, 3);
  await h.close();
});
test('P330 owned live rebuild keeps current Chat, next independent reset still rebuilds', async () => {
  const h = harness(),
    a = room('A');
  await h.show(a);
  await h.reset(a, { owned: true });
  assert.equal(h.counts.mounts, 1);
  await h.reset(a, { replace: false, event: 'refresh' });
  assert.equal(h.counts.mounts, 1);
  await h.reset(a);
  assert.equal(h.counts.mounts, 2);
  await h.close();
});
test('same-room rerender does not remount or repeat reads', async () => {
  const h = harness(),
    a = room('A');
  await h.show(a);
  await h.show(a);
  assert.equal(h.counts.mounts, 1);
  assert.equal(h.counts.upload, 1);
  await h.close();
});
