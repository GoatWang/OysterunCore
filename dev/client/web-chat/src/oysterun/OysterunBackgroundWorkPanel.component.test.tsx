import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ScreenSize, ScreenSizeProvider } from '../app/hooks/useScreenSize';
import { OysterunBackgroundWorkPanel, formatOysterunElapsed } from './OysterunBackgroundWorkPanel';
import type { OysterunClaudeBackgroundTask, OysterunClaudeBackgroundWork } from './OysterunHostClient';
import {
  selectClaudeWorkingOnly,
  selectComposerPrimaryAction,
  selectIsResponding,
  selectPollingNeeded,
  selectPollingDelayMs,
  type OysterunMessageLifecycleRawStatus,
} from './OysterunMessageLifecycleSelectors';

// P348 R4 panel states (confirmed design v3): typing, working with Stop all, read-only expand, × marks a row
// stopped, more than 3 rows collapse, phone starts collapsed; and the lifecycle selectors (Q2 typing/Stop for
// Claude's own turn, the composer is not a Stop key while only background work runs).

const started = new Date(Date.now() - 95_000).toISOString();
const task = (id: string, kind: OysterunClaudeBackgroundTask['kind'], extra: Partial<OysterunClaudeBackgroundTask> = {}) => ({
  task_id: id,
  kind,
  description: `${kind} ${id}`,
  started_at: started,
  status: 'running' as const,
  detail: kind === 'agent'
    ? { subagent_type: 'Explore', tool_uses: 7, current: 'Reading routes.mjs', task: 'Compare the API docs with the routes.' }
    : { command: kind === 'monitor' ? 'tail -f dev.log' : 'npm run test:integration' },
  ...extra,
});
const work = (tasks: OysterunClaudeBackgroundTask[], replying = false): OysterunClaudeBackgroundWork => ({
  schema: 'oysterun.claude_background_work.v1',
  replying,
  still_working: tasks.some((t) => t.status === 'running'),
  blocks_next_message: tasks.some((t) => t.kind !== 'agent' && t.status === 'running'),
  tasks,
});

const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length) {
    const tree = mounted.pop()!;
    act(() => tree.unmount());
  }
});

function render(w: OysterunClaudeBackgroundWork, size = ScreenSize.Desktop, handlers: Partial<{ stopAll: () => void; stopTask: (id: string) => Promise<unknown>; agentName: string }> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ScreenSizeProvider value={size}>
        <OysterunBackgroundWorkPanel
          work={w}
          agentName={handlers.agentName}
          onStopAll={handlers.stopAll ?? (() => undefined)}
          onStopTask={handlers.stopTask ?? (() => Promise.resolve({ stopped: true }))}
        />
      </ScreenSizeProvider>
    );
  });
  mounted.push(tree);
  return tree;
}
const byTestId = (tree: TestRenderer.ReactTestRenderer, id: string) =>
  tree.root.findAll((node) => node.props['data-testid'] === id && typeof node.type === 'string');
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');

test('nothing to show: no panel', () => {
  const tree = render(work([]));
  assert.equal(tree.toJSON(), null);
});

test('working: "Claude is working…", Stop all, one row per task with type, description, elapsed, arrow and ×', () => {
  const stops: string[] = [];
  const tree = render(work([task('a1', 'agent'), task('b1', 'command'), task('m1', 'monitor')]), ScreenSize.Desktop, {
    stopAll: () => stops.push('all'),
  });
  assert.match(textOf(byTestId(tree, 'oysterun-p348-main-text')[0]), /Claude is working…/);
  const stopAll = byTestId(tree, 'oysterun-p348-stop-all');
  assert.equal(stopAll.length, 1);
  assert.equal(textOf(stopAll[0]), 'Stop all');
  const rows = byTestId(tree, 'oysterun-p348-task-row');
  assert.deepEqual(rows.map((row) => row.props['data-task-kind']), ['agent', 'command', 'monitor']);
  assert.match(textOf(rows[0]), /Agent.*agent a1.*1:3\d/);
  assert.equal(byTestId(tree, 'oysterun-p348-task-stop').length, 3);
  act(() => stopAll[0].props.onClick());
  assert.deepEqual(stops, ['all']);
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 0, 'rows leave at once after Stop all');
});

test('typing: Claude replies while tasks run -> "Claude is typing…" with the rows, no Stop all', () => {
  const tree = render(work([task('b1', 'command')], true));
  assert.match(textOf(byTestId(tree, 'oysterun-p348-main-text')[0]), /Claude is typing…/);
  assert.equal(byTestId(tree, 'oysterun-p348-stop-all').length, 0, 'Stop all only while working');
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 1);
});

test('one row expands at a time, read-only: command text, Monitor command, subagent type/tool uses/now/task', () => {
  const tree = render(work([task('a1', 'agent'), task('b1', 'command'), task('m1', 'monitor')]));
  const toggles = () => byTestId(tree, 'oysterun-p348-task-toggle');
  act(() => toggles()[1].props.onClick());
  let details = byTestId(tree, 'oysterun-p348-task-detail');
  assert.equal(details.length, 1);
  assert.match(textOf(details[0]), /Command.*npm run test:integration/);
  act(() => toggles()[2].props.onClick());
  details = byTestId(tree, 'oysterun-p348-task-detail');
  assert.equal(details.length, 1, 'opening another row closes the first');
  assert.match(textOf(details[0]), /Watching.*tail -f dev\.log/);
  act(() => toggles()[0].props.onClick());
  assert.match(textOf(byTestId(tree, 'oysterun-p348-task-detail')[0]), /Explore agent · 7 tool uses.*Now.*Reading routes\.mjs.*Task from Claude.*Compare the API docs/);
  assert.equal(tree.root.findAll((n) => n.type === 'input' || n.type === 'textarea').length, 0, 'read-only');
});

test('× stops only that task: its row is marked Stopped at once; a stopped row from the Host stays marked', async () => {
  const stopped: string[] = [];
  const tree = render(work([task('b1', 'command'), task('m1', 'monitor')]), ScreenSize.Desktop, {
    stopTask: (id) => { stopped.push(id); return Promise.resolve({ stopped: true }); },
  });
  await act(async () => byTestId(tree, 'oysterun-p348-task-stop')[0].props.onClick());
  assert.deepEqual(stopped, ['b1']);
  const rows = byTestId(tree, 'oysterun-p348-task-row');
  assert.equal(rows[0].props['data-task-status'], 'stopped');
  assert.match(textOf(rows[0]), /Stopped/);
  assert.equal(rows[1].props['data-task-status'], 'running');
  assert.equal(byTestId(tree, 'oysterun-p348-task-stop').length, 1, 'the stopped row has no ×');
  // The Host keeps a stopped row for about 6 s, then drops it; a finished task simply leaves the list.
  act(() => tree.update(
    <ScreenSizeProvider value={ScreenSize.Desktop}>
      <OysterunBackgroundWorkPanel work={work([task('m1', 'monitor')])} onStopAll={() => undefined} onStopTask={() => Promise.resolve()} />
    </ScreenSizeProvider>
  ));
  assert.deepEqual(byTestId(tree, 'oysterun-p348-task-row').map((row) => row.props['data-task-id']), ['m1']);
  const hostStopped = render(work([task('b9', 'command', { status: 'stopped', stopped_at: new Date().toISOString() })]));
  assert.match(textOf(byTestId(hostStopped, 'oysterun-p348-task-row')[0]), /Stopped/);
  assert.equal(byTestId(hostStopped, 'oysterun-p348-stop-all').length, 0, 'no Stop all once nothing runs');
});

test('P423 agy (no subagent stop): rows show without ×, "agy is working…" without Stop all', () => {
  const tree = render({ ...work([task('a1', 'agent'), task('a2', 'agent')]), stop_mode: 'none' }, ScreenSize.Desktop, { agentName: 'agy' });
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 2);
  assert.match(textOf(byTestId(tree, 'oysterun-p348-main-text')[0]), /agy is working…/);
  assert.equal(byTestId(tree, 'oysterun-p348-task-stop').length, 0, 'agy rows have no ×');
  assert.equal(byTestId(tree, 'oysterun-p348-stop-all').length, 0, 'agy has no Stop all');
});

test('more than 3 rows collapse to "N more" and expand', () => {
  const tree = render(work([1, 2, 3, 4, 5].map((n) => task(`b${n}`, 'command'))));
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 3);
  const more = byTestId(tree, 'oysterun-p348-more-toggle')[0];
  assert.equal(textOf(more), '2 more');
  act(() => more.props.onClick());
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 5);
});

test('phone: starts collapsed as "Claude is working… · N tasks · Stop all"; tasks toggle expands; type is icon only', () => {
  const tree = render(work([task('a1', 'agent'), task('b1', 'command'), task('m1', 'monitor')]), ScreenSize.Mobile);
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 0, 'collapsed by default');
  const toggle = byTestId(tree, 'oysterun-p348-mobile-toggle')[0];
  assert.equal(textOf(toggle), '3 tasks');
  assert.equal(byTestId(tree, 'oysterun-p348-stop-all').length, 1);
  act(() => toggle.props.onClick());
  const rows = byTestId(tree, 'oysterun-p348-task-row');
  assert.equal(rows.length, 3);
  const chipText = textOf(rows[0]);
  assert.match(chipText, /Agent/, 'type stays available to screen readers');
});

test('elapsed time format', () => {
  assert.equal(formatOysterunElapsed(5), '0:05');
  assert.equal(formatOysterunElapsed(615), '10:15');
  assert.equal(formatOysterunElapsed(3725), '1:02:05');
});

test('selectors: Claude replying in its own turn is responding (typing + Stop); working-only is not; polling continues', () => {
  const raw = (w?: OysterunClaudeBackgroundWork, providerActive = false): OysterunMessageLifecycleRawStatus => ({
    roomId: '!r',
    sessionId: 's',
    snapshot: w ? ({ claude_background_work: w } as never) : undefined,
    providerLifecycle: providerActive ? ({ active: true, state: 'running', display_name: 'Claude' } as never) : undefined,
  });
  const ownTurn = raw(work([], true));
  assert.equal(selectIsResponding(ownTurn), true);
  assert.equal(selectComposerPrimaryAction(ownTurn, ''), 'interrupt');
  const workingOnly = raw(work([task('b1', 'command')]), true);
  assert.equal(selectClaudeWorkingOnly(workingOnly), true);
  assert.equal(selectIsResponding(workingOnly), false, 'the composer is not a Stop key; Stop all is in the panel');
  assert.equal(selectComposerPrimaryAction(workingOnly, ''), 'send');
  assert.equal(selectPollingNeeded(workingOnly), true);
  assert.equal(selectPollingNeeded(raw(work([]))), false);
  // Other providers: no claude_background_work field, behaviour unchanged.
  assert.equal(selectIsResponding(raw(undefined, true)), true);
  assert.equal(selectIsResponding(raw(undefined, false)), false);
});

test('polling: a Claude Session keeps a slow snapshot read while idle; other providers stop as before', () => {
  const claudeIdle: OysterunMessageLifecycleRawStatus = {
    roomId: '!r',
    sessionId: 's',
    snapshot: { claude_background_work: work([]) } as never,
  };
  assert.equal(selectPollingDelayMs(claudeIdle), 3000, 'own turns and new background work show without a new message');
  const claudeWorking: OysterunMessageLifecycleRawStatus = {
    ...claudeIdle,
    snapshot: { claude_background_work: work([task('b1', 'command')]) } as never,
  };
  assert.equal(selectPollingDelayMs(claudeWorking), 1000);
  const otherIdle: OysterunMessageLifecycleRawStatus = { roomId: '!r', sessionId: 's', snapshot: {} as never };
  assert.equal(selectPollingDelayMs(otherIdle), undefined);
  const otherActive: OysterunMessageLifecycleRawStatus = {
    ...otherIdle,
    providerLifecycle: { active: true, state: 'running', display_name: 'Codex' } as never,
  };
  assert.equal(selectPollingDelayMs(otherActive), 1000);
});

test('P825 H14: rejected Stop all restores rows when original tasks are still running', async () => {
  let rejectStop!: (err: unknown) => void;
  const tree = render(work([task('b1', 'command')]), ScreenSize.Desktop, {
    stopAll: () =>
      new Promise((_resolve, reject) => {
        rejectStop = reject;
      }),
  });
  act(() => byTestId(tree, 'oysterun-p348-stop-all')[0].props.onClick());
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 0);
  await act(async () => {
    rejectStop(new TypeError('Failed to fetch'));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(byTestId(tree, 'oysterun-p348-task-row').length, 1, 'rows restored after Stop all failure');
  assert.equal(byTestId(tree, 'oysterun-p348-stop-all').length, 1, 'Stop all button restored');
});
