import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createEditor, Descendant, Editor, Node, Range, Text } from 'slate';
import {
  CommandAutocomplete,
  routeCComposerTakesEscape,
  routeCDraftIsProviderCommand,
} from './CommandAutocomplete';
import { supportState } from './CommandAutocomplete.test-support';

// P513: lines are blocks, never a `\n` inside one text leaf, so the text is the block strings joined by newlines.
const composerText = (editor: Editor) => {
  for (const [leaf] of Editor.nodes(editor, { at: [], match: Text.isText }))
    assert.ok(!(leaf as Text).text.includes('\n'), JSON.stringify((leaf as Text).text));
  return editor.children.map((block) => Node.string(block)).join('\n');
};

const ROOT = '/agent/.claude/skills/Oysterun';
const SKILL = `@${ROOT}/modules/oysterun-session-chat/SKILL.md`;
const LOOP_TEXT = `${SKILL} Use the Loop commands in this skill for this Session:\n`;
const SEARCH_TEXT = `${SKILL} Use chat search in this skill to find:\n`;

type Listener = (evt: Record<string, unknown>) => void;
const keyListeners = new Set<Listener>();
(globalThis as Record<string, unknown>).window = {
  addEventListener: (type: string, fn: Listener) => type === 'keydown' && keyListeners.add(fn),
  removeEventListener: (type: string, fn: Listener) =>
    type === 'keydown' && keyListeners.delete(fn),
};

const pressKey = (key: string) => {
  const evt = { key, isComposing: false, preventDefault() {}, stopPropagation() {} };
  for (const listener of [...keyListeners]) listener(evt);
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

// The composer holds `before` + `/<typed>`; the query range is the slash token, as RoomInput builds it.
const render = async (before: string, typed: string, extra: Record<string, unknown> = {}) => {
  const editor = createEditor();
  const text = `${before}/${typed}`;
  editor.children = [{ type: 'paragraph', children: [{ text }] } as unknown as Descendant];
  const range = {
    anchor: { path: [0, 0], offset: before.length },
    focus: { path: [0, 0], offset: text.length },
  };
  editor.selection = { anchor: range.focus, focus: range.focus };
  let closed = 0;
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <CommandAutocomplete
        room={{ roomId: '!room:test' } as never}
        editor={editor}
        query={{ range, prefix: '/', text: typed }}
        requestClose={() => {
          closed += 1;
        }}
        routeCActiveTokenMode
        {...extra}
      />
    );
    await settle();
  });
  const options = () =>
    renderer.root.findAll(
      (node) =>
        node.type === 'button' &&
        node.props['data-testid'] === 'oysterun-routec-slash-command-option'
    );
  const option = (name: string) => {
    const found = options().find(
      (node) => node.props['data-oysterun-routec-slash-command'] === name
    );
    assert.ok(found, `option /${name} is shown`);
    return found;
  };
  return { editor, renderer, options, option, closed: () => closed };
};

const assertCursorAtEnd = (editor: Editor) => {
  assert.ok(editor.selection && Range.isCollapsed(editor.selection), 'cursor is collapsed');
  assert.deepEqual(
    editor.selection.anchor,
    Editor.end(editor, []),
    'cursor is after the instruction'
  );
};

const reset = (productSkillRoot: string | undefined) => {
  supportState.productSkillRoot = productSkillRoot;
  supportState.promptShortcuts = [];
  supportState.providerCommands = [];
  supportState.skillStatus = 'installed';
  supportState.promptStatus = 'ready';
  supportState.sends.length = 0;
  keyListeners.clear();
};

test('P402 /loop and /search are listed like the other skill commands; the old usage text is gone', async () => {
  reset(ROOT);
  const view = await render('', '');
  const names = view.options().map((node) => node.props['data-oysterun-routec-slash-command']);
  assert.deepEqual(names.slice(0, 3), ['loop', 'search', 'update_oysterun_skill']);
  const loop = view.option('loop');
  const search = view.option('search');
  assert.equal(loop.props['data-oysterun-routec-slash-command-insert-text'], LOOP_TEXT.trimEnd());
  assert.equal(
    search.props['data-oysterun-routec-slash-command-insert-text'],
    SEARCH_TEXT.trimEnd()
  );
  for (const node of [loop, search]) {
    assert.equal(
      node.props['data-oysterun-routec-provider-skill-helper'],
      'p88_provider_skill_helper_insert_only_visible_option_v1'
    );
  }
  const shown = JSON.stringify(view.renderer.toJSON());
  assert.ok(shown.includes('"/loop"') && shown.includes('"/search"'));
  assert.ok(shown.includes('Insert oysterun-session-chat provider skill path for a Loop.'));
  assert.ok(shown.includes('Insert oysterun-session-chat provider skill path for chat search.'));
  assert.ok(
    !shown.includes('<interval>') && !shown.includes('Create or enable an in-session Loop')
  );
});

test('P402 clicking /loop inserts the skill path and the Loop instruction, cursor after it, nothing sent', async () => {
  reset(ROOT);
  const view = await render('', 'loop');
  await act(async () => {
    view.option('loop').props.onClick();
    await settle();
  });
  assert.equal(composerText(view.editor), LOOP_TEXT);
  assertCursorAtEnd(view.editor);
  assert.equal(view.closed(), 1);
  assert.equal(supportState.sends.length, 0, 'choosing /loop sends nothing and creates no Loop');
});

test('P402 /search chosen with the keyboard inserts the search instruction after earlier text', async () => {
  reset(ROOT);
  const view = await render('Earlier words ', 'sea');
  assert.deepEqual(
    view.options().map((node) => node.props['data-oysterun-routec-slash-command']),
    ['search']
  );
  await act(async () => {
    pressKey('Enter');
    await settle();
  });
  assert.equal(composerText(view.editor), `Earlier words ${SEARCH_TEXT}`);
  assertCursorAtEnd(view.editor);
  assert.equal(supportState.sends.length, 0);
});

test('P402 the other Oysterun skill commands still insert only their skill path', async () => {
  reset(ROOT);
  for (const skillName of [
    'oysterun-sessions',
    'oysterun-session-chat',
    'oysterun-scheduler',
    'oysterun-mail',
    'oysterun-notifications',
    'oysterun-website',
    'oysterun-telegram',
  ]) {
    const commandName = `${skillName.replaceAll('-', '_')}_skill`;
    const view = await render('', commandName);
    await act(async () => {
      view.option(commandName).props.onClick();
      await settle();
    });
    assert.equal(composerText(view.editor), `@${ROOT}/modules/${skillName}/SKILL.md\n`);
    assertCursorAtEnd(view.editor);
  }
});

test('P417 provider prompt-file shortcuts keep provider-owned trailing-space behavior', async () => {
  reset(ROOT);
  supportState.promptShortcuts = [
    { name: 'review', title: 'Review', insert_path: '@/agent/.claude/prompts/review.md' },
  ];
  const view = await render('', 'review');
  await act(async () => {
    view.option('review').props.onClick();
    await settle();
  });
  assert.equal(composerText(view.editor), '@/agent/.claude/prompts/review.md ');
  assertCursorAtEnd(view.editor);
});

test('P402 without a provider skill folder /loop and /search are not offered, like the other skill commands', async () => {
  reset(undefined);
  const view = await render('', '');
  const names = view.options().map((node) => node.props['data-oysterun-routec-slash-command']);
  assert.ok(!names.includes('loop') && !names.includes('search'), JSON.stringify(names));
  assert.ok(!names.includes('oysterun_session_chat_skill'));
  assert.ok(names.includes('update_oysterun_skill'));
});

// P500: with no / menu shown (a path such as /tmp/x at the end of the draft, /zzz), no key is taken; Enter, Shift+Enter
// and touch Return reach the composer (send / newline by the P492 rules). With the menu shown, keys are unchanged.
const keyTaken = (key: string, extra: Record<string, unknown> = {}) => {
  let prevented = false;
  let stopped = false;
  const evt = {
    key,
    isComposing: false,
    ...extra,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  };
  for (const listener of [...keyListeners]) listener(evt);
  return prevented || stopped;
};
const P500_KEYS: Array<[string, string, Record<string, unknown>]> = [
  ['Enter', 'Enter', {}],
  ['Shift+Enter', 'Enter', { shiftKey: true }],
  ['Mod+Enter', 'Enter', { metaKey: true }],
  ['Tab', 'Tab', {}],
  ['ArrowUp', 'ArrowUp', {}],
  ['ArrowDown', 'ArrowDown', {}],
  ['Escape', 'Escape', {}],
];

for (const [before, typed] of [
  ['請看 ', 'tmp/x'],
  ['', 'Users/a/b.md'],
  ['請看 ', 'zzz'],
] as const) {
  test(`P500 /${typed} at the end (no command matches): no menu, no key is taken`, async () => {
    reset(ROOT);
    const view = await render(before, typed);
    assert.equal(view.options().length, 0, 'no menu');
    assert.equal(view.renderer.toJSON(), null, 'nothing rendered');
    for (const [label, key, extra] of P500_KEYS) {
      assert.equal(keyTaken(key, extra), false, `${label} reaches the composer`);
    }
    assert.equal(keyTaken('Enter', { isComposing: true }), false, 'IME composition untouched');
    assert.equal(supportState.sends.length, 0, 'the autocomplete itself sends nothing');
    assert.equal(composerText(view.editor), `${before}/${typed}`, 'draft unchanged');
  });
}

test('P500 the menu shown for / just typed and /upd keeps the keys (P492 Q2 unchanged)', async () => {
  // Moving the selection scrolls the option on the next frame; the action command sends on the next frame too.
  const globals = globalThis as Record<string, unknown>;
  const testWindow = globals.window as Record<string, unknown>;
  const hadDocument = 'document' in globals;
  testWindow.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
  if (!hadDocument) globals.document = { querySelector: () => null };
  reset(ROOT);
  const slash = await render('請看 ', '');
  assert.ok(slash.options().length > 0, 'menu for /');
  for (const [label, key, extra] of P500_KEYS.filter(([label]) => label !== 'Escape')) {
    assert.equal(keyTaken(key, extra), true, `${label} is taken by the menu`);
  }
  assert.equal(keyTaken('Enter', { isComposing: true }), false, 'IME composition untouched');
  slash.renderer.unmount();
  keyListeners.clear();

  reset(ROOT);
  const upd = await render('', 'upd');
  const names = upd.options().map((node) => node.props['data-oysterun-routec-slash-command']);
  assert.deepEqual(names, ['update_oysterun_skill']);
  await act(async () => {
    assert.equal(keyTaken('Enter'), true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await settle();
  });
  assert.equal(supportState.sends.length, 1, 'Enter on /upd runs the action command (sends)');
  await new Promise((resolve) => setTimeout(resolve, 20));
  delete testWindow.requestAnimationFrame;
  if (!hadDocument) delete globals.document;
});

test('P500 /loop with the menu shown: Enter only fills the composer (P492 Q2)', async () => {
  reset(ROOT);
  const view = await render('', 'loop');
  await act(async () => {
    assert.equal(keyTaken('Enter'), true);
    await settle();
  });
  assert.equal(composerText(view.editor), LOOP_TEXT);
  assert.equal(supportState.sends.length, 0);
});

// P500 correction 1 (Verifier 1 F1): the composer's own Esc handling also took Esc for a hidden / query. The menu now
// reports whether it is shown, and the composer takes Esc for a / query only while the menu is shown.
test('P500 the / menu reports whether it is shown; a hidden / query lets the composer leave Esc alone', async () => {
  for (const [before, typed, shown] of [
    ['請看 ', 'tmp/x', false],
    ['', 'Users/a/b.md', false],
    ['請看 ', 'zzz', false],
    ['請看 ', '', true],
    ['', 'loop', true],
  ] as const) {
    reset(ROOT);
    const reports: boolean[] = [];
    const view = await render(before, typed, { onRouteCMenuVisibleChange: (visible: boolean) => reports.push(visible) });
    assert.equal(reports[reports.length - 1], shown, `/${typed}: menu shown = ${shown}`);
    assert.equal(
      routeCComposerTakesEscape({ prefix: '/' }, reports[reports.length - 1]),
      shown,
      `/${typed}: the composer ${shown ? 'closes the menu on' : 'does not take'} Esc`
    );
    await act(async () => {
      view.renderer.unmount();
    });
    assert.equal(reports[reports.length - 1], true, 'gone with the query: back to the default');
  }
});

test('P500 the composer Esc decision: only a hidden / query is left alone', () => {
  assert.equal(routeCComposerTakesEscape(undefined, true), false, 'no query: nothing to close');
  assert.equal(routeCComposerTakesEscape({ prefix: '/' }, false), false, '/ query, menu hidden');
  assert.equal(routeCComposerTakesEscape({ prefix: '/' }, true), true, '/ query, menu shown: closes it');
  assert.equal(routeCComposerTakesEscape({ prefix: '@@' }, false), true, 'Session reference: unchanged');
  assert.equal(routeCComposerTakesEscape({ prefix: '@' }, true), true, 'other autocomplete: unchanged');
});

// P500 follow-up (Owner 2026-11-10, scope 3): a bare / lists everything, install and the status rows included; with
// text after /, install and update match like any command and the status rows are left out. No rows: no menu, no key.
const shown = (view: Awaited<ReturnType<typeof render>>) =>
  view.options().map((node) => node.props['data-oysterun-routec-slash-command'] as string);
const statusRows = (view: Awaited<ReturnType<typeof render>>) =>
  JSON.stringify(view.renderer.toJSON() ?? '').match(/Loading Oysterun commands|Oysterun commands unavailable|Oysterun skills unavailable|Oysterun skill folder is not managed|Loading prompt files|Prompt files unavailable/g) ?? [];

test('P500 follow-up: folder without the Oysterun skills: bare / shows install; /ins and /install match it; /tmp/x and /zzz show nothing', async () => {
  for (const [typed, expect] of [
    ['', ['install_oysterun_skill']],
    ['ins', ['install_oysterun_skill']],
    ['install', ['install_oysterun_skill']],
    ['tmp/x', []],
    ['zzz', []],
  ] as const) {
    reset(undefined);
    supportState.skillStatus = 'not_installed';
    const view = await render('請看 ', typed);
    assert.deepEqual(shown(view), [...expect], `/${typed}`);
    if (expect.length === 0) {
      assert.equal(view.renderer.toJSON(), null, `/${typed}: no menu`);
      assert.equal(keyTaken('Enter'), false, `/${typed}: Enter reaches the composer`);
    }
    keyListeners.clear();
  }
});

test('P500 follow-up: folder with the skills: bare / shows all; /upd and /ins match update; /tmp/x and /zzz show nothing', async () => {
  reset(ROOT);
  const all = await render('', '');
  assert.ok(shown(all).includes('update_oysterun_skill') && shown(all).includes('loop'), JSON.stringify(shown(all)));
  for (const [typed, expect] of [
    ['upd', ['update_oysterun_skill']],
    ['tmp/x', []],
    ['zzz', []],
  ] as const) {
    reset(ROOT);
    const view = await render('請看 ', typed);
    assert.deepEqual(shown(view), [...expect], `/${typed}`);
    keyListeners.clear();
  }
  // /ins matches update ("installed") and, by the unchanged matching rule, the skill commands ("Insert …").
  reset(ROOT);
  const ins = await render('請看 ', 'ins');
  assert.ok(shown(ins).includes('update_oysterun_skill'), JSON.stringify(shown(ins)));
  assert.ok(!shown(ins).includes('install_oysterun_skill'));
  keyListeners.clear();
});

for (const [label, set, row] of [
  ['skills loading', () => { supportState.skillStatus = 'loading'; }, 'Loading Oysterun commands'],
  ['skill status error', () => { supportState.skillStatus = 'error'; }, 'Oysterun commands unavailable'],
  ['provider unsupported', () => { supportState.skillStatus = 'unsupported'; }, 'Oysterun skills unavailable'],
  ['skill folder not managed', () => { supportState.skillStatus = 'unowned'; }, 'Oysterun skill folder is not managed'],
  ['prompt files loading', () => { supportState.promptStatus = 'loading'; }, 'Loading prompt files'],
  ['prompt files error', () => { supportState.promptStatus = 'error'; }, 'Prompt files unavailable'],
] as const) {
  test(`P500 follow-up: ${label}: the status row shows for a bare / only; /tmp/x shows no menu and takes no key`, async () => {
    reset(ROOT);
    set();
    const bare = await render('請看 ', '');
    assert.ok(statusRows(bare).includes(row), `bare / shows "${row}"`);
    keyListeners.clear();
    reset(ROOT);
    set();
    const path = await render('請看 ', 'tmp/x');
    assert.deepEqual(statusRows(path), [], '/tmp/x shows no status row');
    assert.equal(path.renderer.toJSON(), null, '/tmp/x: no menu');
    for (const key of ['Enter', 'Tab', 'ArrowDown']) assert.equal(keyTaken(key), false, `/tmp/x: ${key} not taken`);
    keyListeners.clear();
  });
}

// P647 Q3 B: a draft that is exactly a provider-declared command goes to the provider on Enter; the arrows still
// choose the Oysterun item, and a provider without that command (Codex) keeps the P500 behaviour.
test('P647 /loop that the provider also declares: Enter reaches the composer (sent to the provider)', async () => {
  reset(ROOT);
  supportState.providerCommands = ['loop', 'schedule', 'context'];
  const view = await render('', 'loop');
  assert.ok(view.options().length > 0, 'the menu is still shown');
  assert.equal(keyTaken('Enter'), false, 'Enter is left to the composer');
  assert.equal(composerText(view.editor), '/loop', 'draft unchanged: the composer sends /loop');
  assert.equal(keyTaken('Tab'), true, 'Tab still chooses the Oysterun item');
  view.renderer.unmount();
});

test('P647 /loop with the arrows used: Enter chooses the Oysterun item', async () => {
  const globals = globalThis as Record<string, unknown>;
  const testWindow = globals.window as Record<string, unknown>;
  const hadDocument = 'document' in globals;
  testWindow.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
  if (!hadDocument) globals.document = { querySelector: () => null };
  reset(ROOT);
  supportState.providerCommands = ['loop'];
  const view = await render('', 'loop');
  await act(async () => {
    assert.equal(keyTaken('ArrowDown'), true);
    assert.equal(keyTaken('ArrowUp'), true);
    await settle();
  });
  await act(async () => {
    assert.equal(keyTaken('Enter'), true);
    await settle();
  });
  assert.equal(composerText(view.editor), LOOP_TEXT);
  await new Promise((resolve) => setTimeout(resolve, 20));
  delete testWindow.requestAnimationFrame;
  if (!hadDocument) delete globals.document;
});

test('P647 /loop when the provider declares no /loop (Codex): Enter fills the composer as before', async () => {
  reset(ROOT);
  supportState.providerCommands = ['schedule'];
  const view = await render('', 'loop');
  await act(async () => {
    assert.equal(keyTaken('Enter'), true);
    await settle();
  });
  assert.equal(composerText(view.editor), LOOP_TEXT);
});

test('P647 the same-name decision: the whole draft must be exactly the declared command', () => {
  assert.equal(routeCDraftIsProviderCommand('/loop', ['loop']), true);
  assert.equal(routeCDraftIsProviderCommand(' /loop ', ['loop']), true);
  assert.equal(routeCDraftIsProviderCommand('/loop', []), false);
  assert.equal(routeCDraftIsProviderCommand('/lo', ['loop']), false);
  assert.equal(routeCDraftIsProviderCommand('please /loop', ['loop']), false);
  assert.equal(routeCDraftIsProviderCommand('/Loop', ['loop']), false, 'names are exact');
});

// P889: /oysterun_bug_report_skill in the composer `/` menu (no Usage, no unrequested design).
test('P889 bare / and bug-report prefixes surface strictly one built-in Bug Report row (and no Usage)', async () => {
  reset(ROOT);
  const bare = await render('', '');
  const bareNames = shown(bare);
  assert.deepEqual(bareNames, [
    'loop',
    'search',
    'update_oysterun_skill',
    'oysterun_sessions_skill',
    'oysterun_session_chat_skill',
    'oysterun_scheduler_skill',
    'oysterun_mail_skill',
    'oysterun_notifications_skill',
    'oysterun_website_skill',
    'oysterun_telegram_skill',
    'oysterun_bug_report_skill',
  ]);
  assert.equal(
    bareNames.filter((name) => name === 'oysterun_bug_report_skill').length,
    1,
    'exactly one Bug Report row'
  );
  assert.ok(!bareNames.some((name) => name.includes('usage')), 'Usage must not be added');
  keyListeners.clear();

  for (const typed of [
    'oysterun-b',
    'oysterun_b',
    'oysterun-bug-report',
    'oysterun_bug_report_skill',
  ]) {
    reset(ROOT);
    const view = await render('', typed);
    assert.deepEqual(shown(view), ['oysterun_bug_report_skill'], `/${typed} hits single row`);
    const row = view.option('oysterun_bug_report_skill');
    assert.equal(row.props['data-oysterun-routec-slash-command-source'], 'oysterun_builtin');
    assert.equal(
      row.props['data-oysterun-routec-slash-command-insert-text'],
      `@${ROOT}/modules/oysterun-bug-report/SKILL.md`
    );
    assert.equal(
      row.props['data-oysterun-routec-provider-skill-helper'],
      'p88_provider_skill_helper_insert_only_visible_option_v1'
    );
    assert.ok(JSON.stringify(view.renderer.toJSON()).includes('Insert oysterun-bug-report provider skill path.'));
    keyListeners.clear();
  }
});

test('P889 click, Enter, and Tab insert the provider-scoped Bug Report skill path with leading text preserved and zero sends', async () => {
  for (const root of [
    '.claude/skills/Oysterun',
    '.codex/skills/Oysterun',
    '.grok/skills/Oysterun',
    '.agents/skills/Oysterun',
    '/agent/.claude/skills/Oysterun',
  ]) {
    for (const [typed, pickMode] of [
      ['oysterun-b', 'click'],
      ['oysterun_b', 'Enter'],
      ['oysterun-bug-report', 'Tab'],
      ['oysterun_bug_report_skill', 'click'],
    ] as const) {
      reset(root);
      const view = await render('Please help ', typed);
      assert.deepEqual(shown(view), ['oysterun_bug_report_skill']);
      await act(async () => {
        if (pickMode === 'click') view.option('oysterun_bug_report_skill').props.onClick();
        else assert.equal(keyTaken(pickMode), true);
        await settle();
      });
      assert.equal(
        composerText(view.editor),
        `Please help @${root}/modules/oysterun-bug-report/SKILL.md\n`,
        `${root} via ${pickMode}`
      );
      assertCursorAtEnd(view.editor);
      assert.equal(view.closed(), 1);
      assert.equal(supportState.sends.length, 0, 'picking Bug Report sends zero messages/drafts/reports');
      keyListeners.clear();
    }
  }
});

test('P889 custom prompt files follow existing reserved-name and prompt-file rules', async () => {
  // Same-name reserved custom prompt (`oysterun_bug_report_skill`) is suppressed in favor of built-in.
  reset(ROOT);
  supportState.promptShortcuts = [
    {
      name: 'oysterun_bug_report_skill',
      title: 'Shadowed custom prompt',
      insert_path: '@/agent/.claude/commands/oysterun_bug_report_skill.md',
    },
    {
      name: 'oysterun-bug-report',
      title: 'Custom hyphen prompt',
      insert_path: '@/agent/.claude/commands/oysterun-bug-report.md',
    },
  ];
  const view = await render('', 'oysterun-bug-report');
  const opts = view.options();
  const builtins = opts.filter(
    (node) => node.props['data-oysterun-routec-slash-command-source'] === 'oysterun_builtin'
  );
  const prompts = opts.filter(
    (node) => node.props['data-oysterun-routec-slash-command-source'] === 'provider_prompt_file'
  );
  assert.deepEqual(
    builtins.map((node) => node.props['data-oysterun-routec-slash-command']),
    ['oysterun_bug_report_skill'],
    'exactly one built-in Bug Report row'
  );
  assert.deepEqual(
    prompts.map((node) => node.props['data-oysterun-routec-slash-command']),
    ['oysterun-bug-report'],
    'reserved underscore prompt filtered; hyphen prompt keeps existing prompt-file behavior'
  );
  await act(async () => {
    prompts[0].props.onClick();
    await settle();
  });
  assert.equal(composerText(view.editor), '@/agent/.claude/commands/oysterun-bug-report.md ');
  assert.equal(supportState.sends.length, 0);
  keyListeners.clear();
});

test('P889 unavailable skill states and missing root never surface an unusable Bug Report entry', async () => {
  const unavailableStates: Array<[string, () => void]> = [
    ['not_installed', () => { reset(undefined); supportState.skillStatus = 'not_installed'; }],
    ['loading', () => { reset(ROOT); supportState.skillStatus = 'loading'; }],
    ['error', () => { reset(ROOT); supportState.skillStatus = 'error'; }],
    ['unsupported', () => { reset(ROOT); supportState.skillStatus = 'unsupported'; }],
    ['unowned', () => { reset(ROOT); supportState.skillStatus = 'unowned'; }],
    ['installed_no_root', () => { reset(undefined); supportState.skillStatus = 'installed'; }],
  ];
  for (const [label, setup] of unavailableStates) {
    setup();
    const bare = await render('', '');
    assert.ok(
      !shown(bare).includes('oysterun_bug_report_skill'),
      `${label}: bare / must not include Bug Report`
    );
    keyListeners.clear();

    for (const typed of ['oysterun-b', 'oysterun_b', 'oysterun-bug-report', 'oysterun_bug_report_skill']) {
      setup();
      const queryView = await render('', typed);
      assert.deepEqual(shown(queryView), [], `${label} /${typed}: zero options`);
      assert.equal(queryView.renderer.toJSON(), null, `${label} /${typed}: menu hidden`);
      assert.equal(keyTaken('Enter'), false, `${label} /${typed}: Enter untouched`);
      assert.equal(keyTaken('Tab'), false, `${label} /${typed}: Tab untouched`);
      assert.equal(keyTaken('Escape'), false, `${label} /${typed}: Escape untouched`);
      keyListeners.clear();
    }
  }
});

test('P889 non-matching query hides menu without taking keys; provider command keeps P647 Enter rules', async () => {
  reset(ROOT);
  const miss = await render('Notes ', 'oysterun-bug-report-zzz');
  assert.equal(miss.renderer.toJSON(), null);
  assert.equal(keyTaken('Enter'), false);
  assert.equal(keyTaken('Escape'), false);
  assert.equal(composerText(miss.editor), 'Notes /oysterun-bug-report-zzz');
  assert.equal(supportState.sends.length, 0);
  keyListeners.clear();

  // Provider-declared `oysterun-bug-report` does not duplicate the built-in row and keeps P647 Enter pass-through.
  reset(ROOT);
  supportState.providerCommands = ['oysterun-bug-report'];
  const declared = await render('', 'oysterun-bug-report');
  assert.deepEqual(shown(declared), ['oysterun_bug_report_skill']);
  assert.equal(keyTaken('Enter'), false, 'exact provider command passes Enter through without arrow navigation');
  assert.equal(composerText(declared.editor), '/oysterun-bug-report');
  await act(async () => {
    assert.equal(keyTaken('Tab'), true, 'Tab still picks the Oysterun Bug Report skill row');
    await settle();
  });
  assert.equal(composerText(declared.editor), `@${ROOT}/modules/oysterun-bug-report/SKILL.md\n`);
  assert.equal(supportState.sends.length, 0);
  keyListeners.clear();
});
