// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const web = path.join(root, 'dev/client/web-chat');
const require = createRequire(path.join(web, 'package.json'));
const ts = require('typescript'),
  esbuild = require('esbuild');
const React = require('react'),
  { act, create } = require('react-test-renderer');
const sdk = require('matrix-js-sdk');
const { SyncAccumulator } = require('matrix-js-sdk/lib/sync-accumulator.js');
const file = path.join(web, 'src/app/features/room/RoomTimeline.tsx');
const source = fs.readFileSync(file, 'utf8');
const ast = ts.createSourceFile(
  file,
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
// Execute the actual hook and its source dependencies, without importing unrelated UI/global startup.
const declarations = new Map();
for (const statement of ast.statements) {
  if (statement.name?.text) declarations.set(statement.name.text, statement);
  if (ts.isVariableStatement(statement))
    for (const d of statement.declarationList.declarations)
      if (ts.isIdentifier(d.name)) declarations.set(d.name.text, statement);
}
const selected = new Set();
function include(name) {
  const statement = declarations.get(name);
  if (!statement || selected.has(statement)) return;
  selected.add(statement);
  function walk(node) {
    if (ts.isIdentifier(node)) include(node.text);
    ts.forEachChild(node, walk);
  }
  walk(statement);
}
include('useTimelinePagination');
const extracted =
  ast.statements
    .filter((s) => selected.has(s) || ts.isImportDeclaration(s))
    .map((s) => s.getText(ast))
    .join('\n') +
  '\nexport {useTimelinePagination};';
const emitted = ts.transpileModule(extracted, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.React,
  },
}).outputText;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'p272-hook-'));
let assertions = 0;
try {
  const output = path.join(temp, 'hook.cjs');
  await esbuild.build({
    stdin: { contents: emitted, resolveDir: path.dirname(file), loader: 'jsx' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'matrix-js-sdk', 'matrix-js-sdk/*'],
    nodePaths: [path.join(web, 'node_modules')],
    outfile: output,
    logLevel: 'silent',
  });
  const Module = require('node:module');
  const mod = new Module(output);
  mod.filename = output;
  mod.paths = Module._nodeModulePaths(web);
  mod._compile(fs.readFileSync(output, 'utf8'), output);
  const { useTimelinePagination } = mod.exports;
  const event = (id, n = 1) => ({
    event_id: id,
    type: 'm.room.message',
    sender: '@fixture:isolated',
    origin_server_ts: n,
    content: { msgtype: 'm.text', body: id },
  });
  // P330 R2-5: commits wait while a touch is active; an idle gate for the cases that do not touch.
  const idleGate = { attach: () => () => undefined, isIdle: () => true, whenIdle: () => Promise.resolve() };
  const page = (end = 'routec_s3', chunk = []) => ({
    start: 'routec_s3',
    end,
    chunk,
    state: [],
  });
  async function scenario({
    name,
    events = [event('$one'), event('$two', 2), event('$three', 3)],
    token = 'routec_s3',
    responses = [page()],
    direction = true,
    unmountBeforeResponse = false,
    gate = idleGate,
    manual = false,
  }) {
    let requests = 0,
      release;
    const mx = sdk.createClient({
      baseUrl: 'http://isolated.invalid',
      userId: '@fixture:isolated',
      fetchFn: async () => {
        requests++;
        if (unmountBeforeResponse) await new Promise((r) => (release = r));
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return new Response(JSON.stringify(response), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const room = new sdk.Room('!fixture:isolated', mx, '@fixture:isolated', {
      timelineSupport: true,
    });
    mx.store.storeRoom(room);
    await room.addLiveEvents(
      events.map((e) => new sdk.MatrixEvent({ ...e, room_id: room.roomId })),
      {}
    );
    const timeline = room.getLiveTimeline();
    timeline.setPaginationToken(token, direction ? 'b' : 'f');
    let fetchPage,
      paginate,
      state,
      renders = 0,
      anchorsHeld = 0,
      renderer;
    const holdAnchor = () => {
      anchorsHeld++;
    };
    function Probe() {
      const [value, setValue] = React.useState({
        linkedTimelines: [timeline],
        range: { start: 0, end: events.length },
      });
      state = value;
      renders++;
      fetchPage = useTimelinePagination(mx, room, value, setValue, 80, holdAnchor, () => undefined, gate);
      paginate = () => fetchPage(direction);
      return React.createElement(
        'output',
        {
          'data-placeholder':
            typeof value.linkedTimelines[0].getPaginationToken(
              direction ? 'b' : 'f'
            ) === 'string' || value.range.start !== 0,
        },
        timeline
          .getEvents()
          .map((e) => e.getId())
          .join(',')
      );
    }
    await act(async () => {
      renderer = create(React.createElement(Probe));
    });
    const initial = renderer.toJSON();
    let result;
    if (unmountBeforeResponse) {
      let promise;
      await act(async () => {
        promise = paginate();
        await Promise.resolve();
      });
      await act(async () => renderer.unmount());
      release();
      await promise;
      assert.equal(renders, 1);
      assertions++;
      return;
    }
    if (token !== null && !manual)
      await act(async () => {
        result = await paginate();
      });
    const inspect = () => ({
      rendered: renderer.toJSON(),
      token: timeline.getPaginationToken(direction ? 'b' : 'f'),
      count: timeline.getEvents().length,
      range: state.range,
      renders,
      requests,
      result,
      anchorsHeld,
    });
    return {
      name,
      initial,
      inspect,
      start() {
        return paginate();
      },
      async retry() {
        await act(async () => {
          result = await paginate();
        });
      },
      async remount() {
        await act(async () => renderer.unmount());
        await act(async () => {
          renderer = create(React.createElement(Probe));
        });
      },
      async close() {
        await act(async () => renderer.unmount());
      },
    };
  }
  // No resize, unrelated render, timers or new events are used to clear terminal placeholders.
  for (const name of [
    'first-entry',
    'long-history-end',
    'saved-sync-restore',
  ]) {
    let events =
      name === 'long-history-end'
        ? Array.from({ length: 120 }, (_, i) => event('$long' + i, i))
        : undefined;
    if (name === 'saved-sync-restore') {
      const roomId = '!saved:isolated';
      const acc = new SyncAccumulator();
      acc.accumulate({
        next_batch: 'routec_s4',
        rooms: {
          join: {
            [roomId]: {
              timeline: {
                events: [event('$saved')],
                limited: false,
                prev_batch: 'routec_s3',
              },
              state: { events: [] },
              ephemeral: { events: [] },
              account_data: { events: [] },
              unread_notifications: {},
              summary: {},
            },
          },
          invite: {},
          leave: {},
          knock: {},
        },
        account_data: { events: [] },
      });
      events = acc.getJSON(true).roomsData.join[roomId].timeline.events;
      assert.equal(events.length, 1);
    }
    const test = await scenario({ name, events });
    const x = test.inspect();
    assert.equal(test.initial.props['data-placeholder'], true);
    assert.equal(x.token, null);
    assert.equal(
      x.rendered.props['data-placeholder'],
      false,
      `${name}: terminal token must publish a render`
    );
    assert.equal(x.renders, 2);
    assert.equal(x.requests, 1);
    assert.deepEqual(
      x.result,
      { recheckVisibleEnd: true, headReached: false },
      'the terminal token arrived; the paginator re-checks an edge that no longer exists'
    );
    assert.equal(x.count, events?.length ?? 3);
    assert.equal(x.range.start, 0);
    await act(async () => {
      await Promise.resolve();
    });
    assert.equal(test.inspect().requests, 1);
    assert.equal(test.inspect().renders, 2);
    await test.remount();
    assert.equal(
      test.inspect().rendered.props['data-placeholder'],
      false,
      'same SDK room re-entry must retain terminal state'
    );
    assert.equal(test.inspect().requests, 1);
    await test.close();
    assertions++;
  }
  const error = await scenario({
    name: 'error-then-retry',
    responses: [new Error('genuine transport rejection'), page()],
  });
  assert.equal(error.inspect().rendered.props['data-placeholder'], true);
  assert.equal(error.inspect().token, 'routec_s3');
  assert.equal(error.inspect().count, 3);
  await error.retry();
  assert.equal(error.inspect().rendered.props['data-placeholder'], false);
  assert.equal(error.inspect().requests, 2);
  await error.close();
  assertions++;
  const added = await scenario({
    name: 'older-page',
    responses: [page('routec_s2', [event('$older')])],
  });
  assert.equal(added.inspect().count, 4);
  // P330: the inserted page is shown in the same commit that shifts the range (no later expansion step).
  assert.deepEqual(added.inspect().range, { start: 0, end: 4 });
  assert.deepEqual(added.inspect().result, { recheckVisibleEnd: true, headReached: false });
  assert.equal(added.inspect().anchorsHeld, 1, 'the reader position is held once for the commit');
  await added.close();
  assertions++;
  const advance = await scenario({
    name: 'empty-nonterminal-page',
    responses: [page('routec_s2'), page()],
  });
  assert.equal(advance.inspect().token, 'routec_s2');
  assert.equal(advance.inspect().rendered.props['data-placeholder'], true);
  assert.deepEqual(advance.inspect().result, { recheckVisibleEnd: true, headReached: false });
  assert.equal(advance.inspect().requests, 1);
  await advance.retry();
  assert.equal(advance.inspect().rendered.props['data-placeholder'], false);
  await advance.close();
  assertions++;
  const empty = await scenario({
    name: 'empty-room',
    events: [],
    token: null,
    responses: [],
  });
  assert.equal(empty.inspect().requests, 0);
  assert.equal(empty.inspect().rendered.props['data-placeholder'], false);
  await empty.close();
  assertions++;
  await scenario({ name: 'unmounted', unmountBeforeResponse: true });
  {
    // P330 R2-5: while a touch is active (iOS WebKit replaces a script scroll write made during a touch) the
    // page is fetched but not committed: no insert, no anchor capture, and the busy edge starts no second page.
    // When the touch has ended the page is inserted and the reader is restored once, in one commit.
    let touching = true;
    let releaseTouch;
    const gate = {
      attach: () => () => undefined,
      isIdle: () => !touching,
      whenIdle: () => (touching ? new Promise((r) => (releaseTouch = r)) : Promise.resolve()),
    };
    const touch = await scenario({
      name: 'touch-active-commit',
      responses: [page('routec_s2', [event('$older')]), page('routec_s1', [event('$oldest')])],
      gate,
      manual: true,
    });
    let first;
    await act(async () => {
      first = touch.start();
      await new Promise((r) => setTimeout(r, 30));
    });
    let x = touch.inspect();
    assert.equal(x.requests, 1, 'the page is fetched while the finger is down');
    assert.equal(x.count, 3, 'the page is not inserted while a touch is active');
    assert.equal(x.anchorsHeld, 0, 'no anchor is captured while a touch is active');
    assert.equal(x.renders, 1, 'no render while a touch is active');
    let second;
    await act(async () => {
      second = await touch.start();
    });
    assert.deepEqual(second, { recheckVisibleEnd: false, headReached: false }, 'the busy edge starts no second page');
    assert.equal(touch.inspect().requests, 1);
    await act(async () => {
      touching = false;
      releaseTouch();
      await first;
    });
    x = touch.inspect();
    assert.equal(x.count, 4, 'the page is inserted after the touch');
    assert.deepEqual(x.range, { start: 0, end: 4 });
    assert.equal(x.anchorsHeld, 1, 'the reader is restored once, in the commit after the touch');
    assert.equal(x.renders, 2);
    await touch.close();
    assertions++;
  }
  {
    // P330: the top and the bottom edge load independently. An older page held in flight while a newer page
    // commits on the same (focus) timeline must still shift the range by exactly its own events.
    let releaseOlder;
    const olderHeld = new Promise((r) => (releaseOlder = r));
    const mx = sdk.createClient({
      baseUrl: 'http://isolated.invalid',
      userId: '@fixture:isolated',
      fetchFn: async (input) => {
        const dir = new URL(String(input)).searchParams.get('dir');
        if (dir === 'b') await olderHeld;
        const body = dir === 'b'
          ? { start: 'routec_s10', end: 'routec_s8', chunk: [event('$e9', 9), event('$e8', 8)] }
          : { start: 'routec_s14', end: 'routec_s16', chunk: [event('$e14', 14), event('$e15', 15)] };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    const room = new sdk.Room('!fixture:isolated', mx, '@fixture:isolated', { timelineSupport: true });
    mx.store.storeRoom(room);
    const set = room.getUnfilteredTimelineSet();
    const island = set.addTimeline();
    set.addEventsToTimeline(
      [event('$e13', 13), event('$e12', 12), event('$e11', 11), event('$e10', 10)].map((e) => new sdk.MatrixEvent({ ...e, room_id: room.roomId })),
      true, false, island, 'routec_s10'
    );
    island.setPaginationToken('routec_s14', 'f');
    let state; let fetchPage; let rowsByRender = [];
    function Probe() {
      const [value, setValue] = React.useState({ linkedTimelines: [island], range: { start: 0, end: 4 } });
      state = value;
      fetchPage = useTimelinePagination(mx, room, value, setValue, 80, () => undefined, () => undefined, idleGate);
      const ids = value.linkedTimelines.flatMap((t) => t.getEvents().map((e) => e.getId()));
      rowsByRender.push(ids.slice(value.range.start, value.range.end));
      return null;
    }
    let renderer;
    await act(async () => { renderer = create(React.createElement(Probe)); });
    let older;
    await act(async () => { older = fetchPage(true); await Promise.resolve(); });
    await act(async () => { await fetchPage(false); });
    await act(async () => { releaseOlder(); await older; });
    const ids = island.getEvents().map((e) => e.getId());
    assert.deepEqual(ids, ['$e8', '$e9', '$e10', '$e11', '$e12', '$e13', '$e14', '$e15']);
    assert.deepEqual(state.range, { start: 0, end: 8 });
    for (const rows of rowsByRender) {
      assert.ok(rows.includes('$e10') && rows.includes('$e13'), `every render keeps the original rows: ${rows}`);
    }
    await act(async () => renderer.unmount());
    assertions++;
  }
  console.log(
    `PASS P272 ${assertions} actual hook + SDK + renderer cases; Node ${process.version}, React ${React.version}`
  );
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
