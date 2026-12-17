import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { OysterunShortcutPalette } from './OysterunShortcutPalette';

Object.assign(globalThis, {
  document: { body: {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});

const rows = [
  {
    kind: 'running' as const,
    session_id: 'a',
    session_name: 'Current',
    tags: ['web'],
    agent_folder: '/work/web',
    runtime: 'codex',
    model: 'gpt-6',
    started_at: null,
    last_active_at: null,
    matrix_room_id: 'room-a',
    running: true,
    resume_supported: false,
    resume_unavailable_reason: null,
    restore_failed: false,
    restore_failed_reason: null,
    manual_start_supported: false,
    manual_start_setup_reason: null,
    agent_id: 'agent-a',
  },
  {
    kind: 'running' as const,
    session_id: 'b',
    session_name: 'Billing API',
    tags: ['backend'],
    agent_folder: '/work/payments',
    runtime: 'grok',
    model: 'grok-code-fast-1',
    started_at: null,
    last_active_at: null,
    matrix_room_id: 'room-b',
    running: true,
    resume_supported: false,
    resume_unavailable_reason: null,
    restore_failed: false,
    restore_failed_reason: null,
    manual_start_supported: false,
    manual_start_setup_reason: null,
    agent_id: 'agent-b',
  },
];

const commands = [
  { id: 'start-session' as const, label: 'Start Session…', glyph: '+' },
  { id: 'stop-session' as const, label: 'Stop Session', glyph: '⏻', danger: true },
];

const noOp = () => undefined;

test('Quick Open preselects the next Session and Enter switches it', async () => {
  let selected = '';
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunShortcutPalette
        mode="sessions"
        commands={commands}
        sessions={rows}
        currentSessionId="a"
        onModeChange={noOp}
        onClose={noOp}
        onCancelConfirmation={noOp}
        onSelectSession={(row) => {
          selected = row.session_id;
        }}
        onRunCommand={noOp}
        onConfirm={noOp}
      />
    );
  });
  const options = tree!.root.findAll((node) => node.props.role === 'option');
  assert.equal(options[0].props['aria-selected'], false);
  assert.equal(options[1].props['aria-selected'], true);
  await act(async () => {
    tree!.root.findByProps({ 'aria-label': 'Search Sessions' }).props.onKeyDown({
      nativeEvent: { isComposing: false },
      key: 'Enter',
      preventDefault: noOp,
    });
  });
  assert.equal(selected, 'b');
  tree!.unmount();
});

test('deleting the command prefix returns to Session search', async () => {
  let mode = '';
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunShortcutPalette
        mode="commands"
        commands={commands}
        sessions={rows}
        currentSessionId="a"
        onModeChange={(next) => {
          mode = next;
        }}
        onClose={noOp}
        onCancelConfirmation={noOp}
        onSelectSession={noOp}
        onRunCommand={noOp}
        onConfirm={noOp}
      />
    );
  });
  await act(async () => {
    tree!.root.findByProps({ 'aria-label': 'Search commands' }).props.onChange({
      currentTarget: { value: '' },
    });
  });
  assert.equal(mode, 'sessions');
  tree!.unmount();
});

test('Escape closes the ordinary Cmd+P search input', async () => {
  let closed = 0;
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunShortcutPalette
        mode="sessions"
        commands={commands}
        sessions={rows}
        currentSessionId="a"
        onModeChange={noOp}
        onClose={() => {
          closed += 1;
        }}
        onCancelConfirmation={noOp}
        onSelectSession={noOp}
        onRunCommand={noOp}
        onConfirm={noOp}
      />
    );
  });
  await act(async () => {
    tree!.root.findByProps({ 'aria-label': 'Search Sessions' }).props.onKeyDown({
      nativeEvent: { isComposing: false },
      key: 'Escape',
      preventDefault: noOp,
    });
  });
  assert.equal(closed, 1);
  tree!.unmount();
});

test('lifecycle confirmation requires Enter; Escape cancels', async () => {
  let confirmed = 0;
  let canceled = 0;
  let tree: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunShortcutPalette
        mode="commands"
        commands={commands}
        sessions={rows}
        currentSessionId="a"
        confirmation={{ action: 'stop-session', sessionName: 'Current' }}
        onModeChange={noOp}
        onClose={noOp}
        onCancelConfirmation={() => {
          canceled += 1;
        }}
        onSelectSession={noOp}
        onRunCommand={noOp}
        onConfirm={() => {
          confirmed += 1;
        }}
      />
    );
  });
  const confirmationInput = tree!.root.find(
    (node) => node.type === 'input' && node.props['aria-label'] === 'Stop “Current”?'
  );
  await act(async () => {
    confirmationInput.props.onKeyDown({
      nativeEvent: { isComposing: false },
      key: 'Enter',
      preventDefault: noOp,
    });
  });
  assert.equal(confirmed, 1);
  await act(async () => {
    confirmationInput.props.onKeyDown({
      nativeEvent: { isComposing: false },
      key: 'Escape',
      preventDefault: noOp,
    });
  });
  assert.equal(canceled, 1);
  tree!.unmount();
});

const row = (id: string, name: string, tags: string[], runtime: string) => ({
  ...rows[0],
  session_id: id,
  session_name: name,
  tags,
  runtime,
  agent_folder: `/work/${id}`,
  matrix_room_id: `room-${id}`,
  agent_id: `agent-${id}`,
});
// Sidebar order: untagged first, then each Tag group in order of first appearance.
const grouped = [
  row('u', 'Scratch', [], 'claude'),
  row('w1', 'Web Claude', ['Web'], 'claude'),
  row('w2', 'Web Codex', ['Web'], 'codex'),
  row('o1', 'Ops Grok', ['Ops'], 'grok'),
];

function renderSessions(sessions: typeof rows, extra: Record<string, unknown> = {}) {
  let tree: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShortcutPalette
        mode="sessions"
        commands={commands}
        sessions={sessions}
        currentSessionId="w1"
        onModeChange={noOp}
        onClose={noOp}
        onCancelConfirmation={noOp}
        onSelectSession={noOp}
        onRunCommand={noOp}
        onConfirm={noOp}
        {...extra}
      />
    );
  });
  return tree!;
}
const searchInput = (tree: TestRenderer.ReactTestRenderer, label = 'Search Sessions') =>
  tree.root.findByProps({ 'aria-label': label });
const type = (tree: TestRenderer.ReactTestRenderer, value: string, label?: string) =>
  act(() => {
    searchInput(tree, label).props.onChange({ currentTarget: { value } });
  });
const press = (tree: TestRenderer.ReactTestRenderer, key: string, label?: string) =>
  act(() => {
    searchInput(tree, label).props.onKeyDown({ nativeEvent: { isComposing: false }, key, preventDefault: noOp });
  });
// The row's first text is its Session name (the old glyph row started with ◉).
const titleOf = (node: TestRenderer.ReactTestInstance) =>
  node
    .findAll((child) => child.type === 'span' && typeof child.children?.[0] === 'string')
    .map((child) => String(child.children[0]))
    .filter((text) => text !== '◉')[0];
const optionTitles = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((node) => node.props.role === 'option' && typeof node.type === 'string').map(titleOf);
const selectedTitle = (tree: TestRenderer.ReactTestRenderer) =>
  titleOf(tree.root.find((n) => n.props.role === 'option' && typeof n.type === 'string' && n.props['aria-selected'] === true));
const headings = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((node) => typeof node.type === 'string' && node.props['data-oysterun-shortcut-session-group'] !== undefined)
    .map((node) => `${node.props['data-oysterun-shortcut-session-group']} ${node.findAll((c) => c.type === 'span')[1].children[0]}`);

test('C23 item 2: text typed while the Session list loads is kept when it arrives', () => {
  const tree = renderSessions([]);
  type(tree, 'web cod');
  act(() => tree.update(
    <OysterunShortcutPalette mode="sessions" commands={commands} sessions={grouped} currentSessionId="w1"
      onModeChange={noOp} onClose={noOp} onCancelConfirmation={noOp} onSelectSession={noOp} onRunCommand={noOp} onConfirm={noOp} />
  ));
  assert.equal(searchInput(tree).props.value, 'web cod');
  assert.deepEqual(optionTitles(tree), ['Web Codex']);
  tree.unmount();
});

test('a Session update while the palette is open keeps the typed text and the selection', () => {
  const tree = renderSessions(grouped);
  type(tree, 'web');
  press(tree, 'ArrowDown');
  assert.equal(selectedTitle(tree), 'Web Codex');
  // Another Session's activity: a new list, reordered.
  const reordered = [grouped[0], grouped[2], grouped[1], grouped[3]].map((r) => ({ ...r }));
  act(() => tree.update(
    <OysterunShortcutPalette mode="sessions" commands={commands} sessions={reordered} currentSessionId="w1"
      onModeChange={noOp} onClose={noOp} onCancelConfirmation={noOp} onSelectSession={noOp} onRunCommand={noOp} onConfirm={noOp} />
  ));
  assert.equal(searchInput(tree).props.value, 'web');
  assert.equal(selectedTitle(tree), 'Web Codex');
  tree.unmount();
});

test('Cmd+Shift+P keeps its typed command search when Sessions change', () => {
  const props = { commands, currentSessionId: 'w1', onModeChange: noOp, onClose: noOp, onCancelConfirmation: noOp,
    onSelectSession: noOp, onRunCommand: noOp, onConfirm: noOp };
  let tree: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<OysterunShortcutPalette mode="commands" sessions={[]} {...props} />); });
  type(tree!, '>sto', 'Search commands');
  act(() => tree!.update(<OysterunShortcutPalette mode="commands" sessions={grouped} {...props} />));
  assert.equal(searchInput(tree!, 'Search commands').props.value, '>sto');
  tree!.unmount();
});

test('design 1 (Owner Q1 A): Tag groups with counts, provider avatars, no Tag chips; arrows skip headings; search keeps matching groups', () => {
  const tree = renderSessions(grouped);
  // Untagged first without a heading, then the sidebar's groups with their counts.
  assert.deepEqual(optionTitles(tree), ['Scratch', 'Web Claude', 'Web Codex', 'Ops Grok']);
  assert.deepEqual(headings(tree), ['Web 2', 'Ops 1']);
  const avatars = tree.root.findAll((node) => node.type === 'img').map((node) => node.props.alt);
  assert.deepEqual(avatars, ['Claude', 'Claude', 'Codex', 'Grok']);
  assert.equal(tree.root.findAll((node) => node.props['aria-label'] === 'Running' && typeof node.type === 'string').length, 4);
  // No Tag chip on any row; only Current remains.
  const pills = tree.root
    .findAll((node) => node.type === 'span' && typeof node.children?.[0] === 'string')
    .map((node) => node.children[0]);
  assert.equal(pills.filter((text) => text === 'Ops' || text === 'Web').length, 2, 'Tag names appear only in the two headings');
  assert.ok(pills.includes('Current'));
  // Opening selects the Session after the current one; arrows move between Sessions only.
  assert.equal(selectedTitle(tree), 'Web Codex');
  press(tree, 'ArrowDown');
  assert.equal(selectedTitle(tree), 'Ops Grok', 'skips the Ops heading');
  press(tree, 'ArrowDown');
  assert.equal(selectedTitle(tree), 'Scratch', 'wraps to the first Session');
  press(tree, 'ArrowUp');
  assert.equal(selectedTitle(tree), 'Ops Grok');
  // Searching keeps groups: only groups with matches, counts are matches.
  type(tree, 'claude');
  assert.deepEqual(optionTitles(tree), ['Scratch', 'Web Claude']);
  assert.deepEqual(headings(tree), ['Web 1']);
  assert.equal(selectedTitle(tree), 'Scratch');
  tree.unmount();
});
