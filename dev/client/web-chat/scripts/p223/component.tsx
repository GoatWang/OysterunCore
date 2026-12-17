import assert from 'node:assert/strict';
import { MatrixEvent } from 'matrix-js-sdk/lib/models/event.js';
import React from 'react';
import FocusTrap from 'focus-trap-react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { createEditor, Editor, Node, Transforms } from 'slate';
import { Slate, Editable, withReact, ReactEditor } from 'slate-react';
import { withHistory } from 'slate-history';
import { MenuItem, Text } from 'folds';
import {
  messageRenderKey,
  formatMessageReference,
  classifyPromptRelation,
  committedMessageId,
  messageReferenceSkill,
  MESSAGE_REFERENCE_INSTRUCTION,
} from '../../src/oysterun/OysterunMessageReference';
import {
  insertMessageReference,
  ReferenceComposerProvider,
  useReferenceComposer,
} from '../../src/oysterun/OysterunReferenceComposer';
import {
  focusOysterunComposerForTouchWeb,
  holdKeyboardForComposer,
  releaseComposerKeyboardStandIn,
} from '../../src/oysterun/OysterunComposerKeyboardHandoff';
import { MessageReferenceMenu } from '../../src/app/features/room/message/MessageReferenceMenu';
import { navigateSourcePrompt, resolveSourcePromptTarget } from '../../src/oysterun/OysterunSourcePromptNavigation';

export async function run() {
  let passed = 0;
  const check = async (name: string, run: () => unknown) => {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  };
  const lines = (editor: Editor) => editor.children.map((block) => Node.string(block)).join('\n');
  const make = (text: string) => {
    const editor = withReact(withHistory(createEditor()));
    editor.children = [{ type: 'paragraph', children: [{ text }] }] as any;
    Transforms.select(editor, { path: [0, 0], offset: text.length });
    return editor;
  };
  const ref = formatMessageReference('https://task.invalid', 'source-session', '$A', '.codex/skills/Oysterun');
  const relation = (id: string, content: any = {}, userPrompt = false, extra: any = {}) =>
    classifyPromptRelation({
      id,
      content,
      userPrompt,
      status: null,
      redacted: false,
      roomId: '!room',
      sessionId: 'source-session',
      ...extra,
    });
  await check('exact short template, trailing space, safe encoding and exclusions', () => {
    assert.equal(
      ref,
      `@.codex/skills/Oysterun/modules/oysterun-session-chat/SKILL.md\n${MESSAGE_REFERENCE_INSTRUCTION}\n[Referenced message](https://task.invalid/app/sessions/source-session/chat?focus_event_id=%24A)\n\nUser prompt:\n`
    );
    // P353 (Owner Q5a): the skill path follows the Host-supplied folder of the Session's provider.
    for (const root of ['.claude/skills/Oysterun', '.codex/skills/Oysterun', '.grok/skills/Oysterun'])
      assert.ok(
        formatMessageReference('https://task.invalid', 's', '$A', root).startsWith(
          `@${root}/modules/oysterun-session-chat/SKILL.md\n`
        )
      );
    assert.equal(
      messageReferenceSkill('.grok/skills/Oysterun/'),
      '@.grok/skills/Oysterun/modules/oysterun-session-chat/SKILL.md'
    );
    for (const root of [undefined, '', '/abs/skills/Oysterun', '../skills/Oysterun', 'a b'])
      assert.throws(() => formatMessageReference('https://task.invalid', 's', '$A', root));
    assert.ok(ref.endsWith('User prompt:\n'));
    assert.ok(!ref.includes('```'));
    assert.ok(!ref.includes('routec.message_debug_info'));
    const encoded = formatMessageReference('http://127.0.0.1:12223', 's/a)', '$a)', '.codex/skills/Oysterun');
    assert.ok(encoded.includes('s%2Fa%29'));
    assert.ok(encoded.includes('%24a%29'));
    for (const origin of ['https://u:p@task.invalid', 'file:///x', 'https://task.invalid/path'])
      assert.throws(() => formatMessageReference(origin, 's', '$A', '.codex/skills/Oysterun'));
    assert.throws(() => formatMessageReference('https://task.invalid', 's', '~local', '.codex/skills/Oysterun'));
    assert.equal(committedMessageId('$A', 'sending'), undefined);
  });
  await check('A B A-reply A-reply A-complete B-reply B-complete exact relations', () => {
    const seq = [
      ['$A', '', true, '$A'],
      ['$B', '', true, '$B'],
      ['$a1', '$A', false, '$A'],
      ['$a2', '$A', false, '$A'],
      ['$ac', '$A', false, '$A'],
      ['$b1', '$B', false, '$B'],
      ['$bc', '$B', false, '$B'],
    ];
    for (const [id, source, user, target] of seq)
      assert.deepEqual(
        relation(
          String(id),
          source
            ? {
                'org.oysterun.semantic.v1': {
                  semantic_type: 'message.assistant',
                  source_user_event_id: source,
                },
              }
            : {},
          Boolean(user)
        ),
        { kind: 'exact', eventId: target }
      );
    for (const type of [
      'thinking.reasoning',
      'tool.call',
      'tool.result',
      'tool.failure',
      'turn.completed',
      'turn.failure',
      'control.request',
      'control.outcome',
    ]) {
      assert.equal(
        relation('$x', {
          'org.oysterun.semantic.v1': { semantic_type: type, source_user_event_id: '$A' },
        }).kind,
        'exact'
      );
      assert.equal(
        relation('$x', { 'org.oysterun.semantic.v1': { semantic_type: type } }).kind,
        'defect'
      );
    }
    assert.equal(
      relation('$cb', {
        'org.oysterun.semantic.v1': {
          semantic_type: 'message.user',
          delivery_kind: 'callback_result',
          source_user_event_id: '$A',
          target_result_event_id: '$OTHER',
        },
      }).kind,
      'exact'
    );
    assert.equal(
      relation('$cb', {
        'org.oysterun.semantic.v1': {
          semantic_type: 'message.user',
          delivery_kind: 'callback_result',
          target_result_event_id: '$OTHER',
        },
      }).kind,
      'defect'
    );
  });
  await check('actual SDK echo commit and redaction do not fabricate source metadata', () => {
    const event = new MatrixEvent({
      event_id: '~client',
      room_id: '!room',
      type: 'm.room.message',
      sender: '@user',
      content: { msgtype: 'm.text', body: 'draft' },
    });
    event.status = 'sending' as any;
    assert.equal(committedMessageId(event.getId(), event.status), undefined);
    event.event.event_id = '$committed';
    event.status = 'sent' as any;
    assert.equal(committedMessageId(event.getId(), event.status), '$committed');
    const output = new MatrixEvent({
      event_id: '$output',
      room_id: '!room',
      type: 'm.room.message',
      sender: '@provider',
      content: {
        msgtype: 'm.text',
        body: 'private original',
        'org.oysterun.semantic.v1': {
          semantic_type: 'message.assistant',
          source_user_event_id: '$A',
        },
      },
    });
    assert.equal(relation(output.getId()!, output.getContent()).kind, 'exact');
    output.makeRedacted(
      new MatrixEvent({
        event_id: '$redaction',
        type: 'm.room.redaction',
        room_id: '!room',
        content: {},
      }),
      {} as any
    );
    assert.ok(output.isRedacted());
    assert.equal(output.getContent()['org.oysterun.semantic.v1'], undefined);
    assert.equal(
      relation(output.getId()!, output.getContent(), false, { redacted: true }).kind,
      'unavailable'
    );
  });
  await check(
    'promptless/defect/legacy/redacted/precommit remain distinct, binding enforced',
    () => {
      assert.equal(
        relation('$s', { 'org.oysterun.semantic.v1': { semantic_type: 'session_lifecycle' } }).kind,
        'promptless'
      );
      assert.equal(
        relation('$p', {
          'org.oysterun.semantic.v1': {
            semantic_type: 'session_lifecycle',
            provider_turn_id: 'turn',
          },
        }).kind,
        'defect'
      );
      assert.equal(relation('$legacy').kind, 'unavailable');
      assert.equal(relation('$r', {}, true, { redacted: true }).kind, 'unavailable');
      assert.equal(relation('~local', {}, true).kind, 'precommit');
      assert.equal(
        relation('$x', {
          'org.oysterun.semantic.v1': {
            semantic_type: 'message.assistant',
            source_user_event_id: '$A',
            matrix_room_id: '!other',
          },
        }).kind,
        'defect'
      );
    }
  );
  await check('actual Slate middle/selection/empty insertion preserves draft and caret', () => {
    for (const [draft, offset] of [
      ['', 0],
      ['prefixsuffix', 6],
    ] as const) {
      const editor = make(draft);
      const at = { anchor: { path: [0, 0], offset }, focus: { path: [0, 0], offset } };
      insertMessageReference(editor, ref, at);
      const expected = draft ? `${ref}prefixsuffix` : ref;
      // P513: one block per line; the caret starts the line after `User prompt:`.
      assert.equal(lines(editor), expected);
      assert.deepEqual(editor.selection?.anchor, {
        path: [ref.split('\n').length - 1, 0],
        offset: 0,
      });
      editor.undo();
      assert.equal(lines(editor), draft);
    }
    const editor = make('ABC');
    insertMessageReference(editor, ref, {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 2 },
    });
    assert.equal(lines(editor), `${ref}ABC`);
    const repeated = make('');
    insertMessageReference(repeated, ref);
    insertMessageReference(repeated, ref);
    assert.equal(lines(repeated), `${ref}${ref}`);
  });
  await check('actual Slate failure leaves exact draft, selection and history', () => {
    const editor = make('untouched');
    const before = JSON.stringify({
      children: editor.children,
      selection: editor.selection,
      history: editor.history,
    });
    const original = editor.apply;
    let throws = true;
    editor.apply = (op) => {
      original(op);
      if (throws) {
        throws = false;
        throw new Error('injected operation failure');
      }
    };
    assert.throws(() => insertMessageReference(editor, ref));
    assert.equal(
      JSON.stringify({
        children: editor.children,
        selection: editor.selection,
        history: editor.history,
      }),
      before
    );
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let closes = 0;
  let clipboard = '';
  let clipboardFails = false;
  let captures: any;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (clipboardFails) throw new Error('denied');
        clipboard = text;
      },
    },
  });
  Object.defineProperty(window, 'isSecureContext', { value: true });
  document.execCommand = () => false;
  const editor = make('draft');
  function Capture() {
    captures = useReferenceComposer();
    return null;
  }
  const render = (reference?: string, r = relation('$A', {}, true), body = 'selected body') =>
    act(async () => {
      root.render(
        <ReferenceComposerProvider editor={editor}>
          <Capture />
          <Slate editor={editor} initialValue={editor.children}>
            <Editable data-testid="editor" />
          </Slate>
          <div data-oysterun-routec-copy-root="message-menu">
            <MessageReferenceMenu
              pin={
                <MenuItem size="300" radii="300" disabled={!reference}>
                  <Text>Pin Message</Text>
                </MenuItem>
              }
              reference={reference}
              body={body}
              relation={r}
              onClose={() => {
                closes += 1;
              }}
              onPrompt={async (id) => id === '$A'}
            />
          </div>
        </ReferenceComposerProvider>
      );
    });
  const buttons = () => Array.from(host.querySelectorAll('button'));
  const click = async (index: number) => {
    await act(async () => {
      buttons()[index].click();
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      (globalThis as any).flushP223Frames();
    });
  };
  await check('actual SDK remote echo preserves the local-send React key without granting a local reference identity', async () => {
    const event = new MatrixEvent({ event_id: '~local', room_id: '!task', type: 'm.room.message', content: { body: 'draft' } });
    event.setTxnId('task-send-transaction');
    const localKey = messageRenderKey(event, true);
    assert.equal(committedMessageId(event.getId()), undefined);
    event.handleRemoteEcho({ event_id: '$server', room_id: '!task', type: 'm.room.message', content: { body: 'draft' } });
    assert.equal(messageRenderKey(event, true), localKey);
    assert.equal(messageRenderKey(event, false), '$server');
    assert.equal(committedMessageId(event.getId(), event.status), '$server');
  });
  await check('real React+folds DOM five rows precommit -> commit in place', async () => {
    await render(undefined, relation('~local', {}, true));
    const originals = buttons();
    assert.deepEqual(
      originals.map((b) => b.textContent),
      ['Pin Message', 'Refer Message', 'Copy Message', 'Copy Reference', 'Go To Prompt']
    );
    assert.deepEqual(
      originals.map((b) => b.disabled),
      [true, true, false, true, true]
    );
    await click(2);
    assert.equal(clipboard, 'selected body');
    await render(ref);
    assert.equal(buttons().length, 5);
    for (let i = 0; i < 5; i++) assert.equal(buttons()[i], originals[i]);
    assert.ok(buttons().every((b) => !b.disabled));
  });
  await check(
    'visible copy uses exact formatter and leaves actual Slate draft/caret unchanged on failure',
    async () => {
      const before = JSON.stringify({ children: editor.children, selection: editor.selection });
      await click(3);
      assert.equal(clipboard, ref);
      assert.equal(
        JSON.stringify({ children: editor.children, selection: editor.selection }),
        before
      );
      clipboardFails = true;
      await click(3);
      assert.equal(clipboard, ref, 'failed clipboard write leaves the last successful value intact');
      assert.equal(
        JSON.stringify({ children: editor.children, selection: editor.selection }),
        before
      );
      clipboardFails = false;
    }
  );
  await check(
    'real component Refer insertion/focus no auto-send, promptless vs defect fifth row',
    async () => {
      Transforms.select(editor, { path: [0, 0], offset: 2 });
      captures.capture();
      await click(1);
      assert.equal(lines(editor), `${ref}draft`);
      assert.ok(ReactEditor.isFocused(editor));
      await render(
        ref,
        relation('$s', { 'org.oysterun.semantic.v1': { semantic_type: 'session_lifecycle' } })
      );
      assert.equal(buttons()[4].textContent, 'No originating prompt');
      assert.ok(buttons()[4].disabled);
      await render(
        ref,
        relation('$d', { 'org.oysterun.semantic.v1': { semantic_type: 'message.assistant' } })
      );
      assert.equal(buttons()[4].textContent, 'Go To Prompt');
      assert.ok(host.querySelector('[role=alert]')?.textContent?.includes('relation missing'));
    }
  );
  await check(
    'controlled exact historical promise preserves view until success and restores failure/timeout',
    async () => {
      const original = {
        timeline: ['A', 'B'],
        range: [1, 2],
        viewport: 42,
        live: false,
        draft: 'draft',
      };
      let state: any = original;
      let resolve: any;
      const pending = new Promise((r) => {
        resolve = r;
      });
      const result = navigateSourcePrompt({
        capture: () => state,
        load: () => pending,
        apply: (target) => {
          state = target;
        },
        restore: (prior) => {
          state = prior;
        },
        current: () => true,
      });
      assert.equal(state, original);
      resolve({ timeline: ['exact A'], focus: '$A' });
      assert.ok(await result);
      assert.equal(state.focus, '$A');
      for (const load of [() => Promise.reject(new Error('403')), () => new Promise(() => {})]) {
        state = original;
        assert.equal(
          await navigateSourcePrompt({
            capture: () => state,
            load,
            apply: () => {
              throw Error('must not apply');
            },
            restore: (prior) => {
              state = prior;
            },
            current: () => true,
            timeoutMs: 5,
          }),
          false
        );
        assert.deepEqual(state, original);
      }
    }
  );
  await check('failed historical load preserves newer live/viewport state and apply failure rolls back only its fresh snapshot', async () => {
    const original = { timeline: ['old'], viewport: 42 };
    const newer = { timeline: ['old', 'new live event'], viewport: 84 };
    let state = original;
    let reject: (reason: Error) => void = () => {};
    const load = new Promise<string>((_, fail) => { reject = fail; });
    const result = navigateSourcePrompt({
      capture: () => state,
      load: () => load,
      apply: () => { state = original; },
      restore: (prior) => { state = prior; },
      current: () => true,
    });
    state = newer;
    reject(new Error('forbidden'));
    assert.equal(await result, false);
    assert.equal(state, newer, 'a read failure must not overwrite newer legitimate state');
    const applied = navigateSourcePrompt({
      capture: () => state,
      load: async () => 'exact target',
      apply: () => { state = original; throw new Error('apply failed'); },
      restore: (prior) => { state = prior; },
      current: () => true,
    });
    assert.equal(await applied, false);
    assert.equal(state, newer, 'failed mutation restores the current pre-apply snapshot');
  });
  await check('room switch/stale exact load cannot replace or restore newer view', async () => {
    let current = true,
      mutations = 0,
      resolve: any;
    const load = new Promise((r) => {
      resolve = r;
    });
    const result = navigateSourcePrompt({
      capture: () => 0,
      load: () => load,
      apply: () => {
        mutations++;
      },
      restore: () => {
        mutations++;
      },
      current: () => current,
    });
    current = false;
    resolve('old-room');
    assert.equal(await result, false);
    assert.equal(mutations, 0);
  });
  await check('P345 Go To Prompt accepts the callback result that started the turn; menu and click share one rule', async () => {
    const ns = 'org.oysterun.semantic.v1';
    const ev = (id: string, sender: string, content: any, room = '!room') =>
      new MatrixEvent({ event_id: id, room_id: room, type: 'm.room.message', sender, content });
    const typed = ev('$typed', '@me', { msgtype: 'm.text', body: 'Delegate this to a Claude Session' });
    const callback = ev('$cb', '@host', {
      msgtype: 'm.text',
      body: 'The standalone site is finished and running at ...',
      // Host shape (callback-host-integration.mjs): no source_user_event_id on the callback message itself.
      [ns]: { semantic_type: 'message.user', delivery_kind: 'callback_result', matrix_room_id: '!room', host_session_id: 'source-session' },
    });
    const cross = ev('$cross', '@host', { msgtype: 'm.text', body: '[Request from the Claude session]', [ns]: { semantic_type: 'message.user', delivery_kind: 'cross_session' } });
    const sched = ev('$sched', '@host', { msgtype: 'm.text', body: 'Scheduled run', [ns]: { semantic_type: 'message.user', delivery_kind: 'scheduler_run' } });
    const reply = ev('$reply', '@provider', { msgtype: 'm.text', body: 'Migration complete', [ns]: { semantic_type: 'message.assistant', source_user_event_id: '$cb' } });
    const foreign = ev('$foreign', '@host', { msgtype: 'm.text', body: 'x', [ns]: { semantic_type: 'message.user' } }, '!other');
    const loaded = [typed, callback, cross, sched, reply, foreign];
    const timelines = [{ getEvents: () => loaded }];
    const isUserText = (event: MatrixEvent) =>
      event.getSender() === '@me' && !event.getContent()[ns] && event.getContent().msgtype === 'm.text';
    const accept = (evtId: string, tl: { getEvents(): MatrixEvent[] }[] = timelines) => {
      try {
        resolveSourcePromptTarget({ linkedTimelines: tl, index: 0, evtId, roomId: '!room', isUserText });
        return true;
      } catch (err) {
        assert.equal((err as Error).message, 'Original prompt unavailable');
        return false;
      }
    };
    // Every provider row of a callback-started turn: the menu enables Go To Prompt and the click lands on $cb.
    for (const type of ['message.assistant', 'thinking.reasoning', 'tool.call', 'tool.result', 'turn.completed']) {
      const rel = relation('$row', { [ns]: { semantic_type: type, source_user_event_id: '$cb' } });
      assert.deepEqual(rel, { kind: 'exact', eventId: '$cb' }, type);
      assert.equal(accept(rel.kind === 'exact' ? rel.eventId : ''), true, type);
    }
    // Regression targets still accepted: typed prompt, cross_session, scheduler_run.
    for (const id of ['$typed', '$cross', '$sched']) assert.equal(accept(id), true, id);
    // Still refused: an assistant message, another room's event, an event not found, a redacted prompt.
    for (const id of ['$reply', '$foreign', '$missing']) assert.equal(accept(id), false, id);
    const redacted = ev('$red', '@me', { msgtype: 'm.text', body: 'gone' });
    (redacted as any).isRedacted = () => true;
    assert.equal(accept('$red', [{ getEvents: () => [redacted] }]), false);
    assert.throws(() => resolveSourcePromptTarget({ linkedTimelines: timelines, index: undefined, evtId: '$cb', roomId: '!room', isUserText }));
    // Same judgment: every row whose menu relation is its own exact self is accepted by the click.
    for (const event of loaded.filter((e) => e.getRoomId() === '!room')) {
      const rel = classifyPromptRelation({ id: event.getId(), status: null, content: event.getContent(), userPrompt: isUserText(event), redacted: false, roomId: '!room', sessionId: 'source-session' });
      if (rel.kind === 'exact' && rel.eventId === event.getId()) assert.equal(accept(event.getId()!), true, event.getId());
    }
    // D1-A: the callback message's own fifth row is unchanged (its relation stays the existing defect text).
    assert.deepEqual(
      classifyPromptRelation({ id: '$cb', status: null, content: callback.getContent(), userPrompt: false, redacted: false, roomId: '!room', sessionId: 'source-session' }),
      { kind: 'defect', reason: 'Original prompt relation missing or invalid' }
    );
    // Target outside the loaded window: the history load supplies it, then it is accepted and applied.
    let state = 'live view';
    const ok = await navigateSourcePrompt({
      capture: () => state,
      load: async () => {
        const window = [{ getEvents: () => [typed] }];
        if (!window[0].getEvents().some((e) => e.getId() === '$cb')) {
          const history = [{ getEvents: () => [callback, reply] }];
          resolveSourcePromptTarget({ linkedTimelines: history, index: 0, evtId: '$cb', roomId: '!room', isUserText });
          return 'focused $cb';
        }
        return 'unexpected';
      },
      apply: (target) => { state = target; },
      restore: (prior) => { state = prior; },
      current: () => true,
    });
    assert.equal(ok, true);
    assert.equal(state, 'focused $cb');
    // A refused target leaves the view untouched and reports failure (menu shows Original prompt unavailable).
    state = 'live view';
    const refused = await navigateSourcePrompt({
      capture: () => state,
      load: async () => resolveSourcePromptTarget({ linkedTimelines: timelines, index: 0, evtId: '$reply', roomId: '!room', isUserText }),
      apply: () => { state = 'moved'; },
      restore: (prior) => { state = prior; },
      current: () => true,
    });
    assert.equal(refused, false);
    assert.equal(state, 'live view');
  });
  await check('touch Refer closes the trap and focuses the editor during the click', async () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    window.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' } as MediaQueryList);
    const touchEditor = make('draft');
    function TouchMenu() {
      const [open, setOpen] = React.useState(true);
      return <ReferenceComposerProvider editor={touchEditor}>
        <Slate editor={touchEditor} initialValue={touchEditor.children}>
          <Editable />
        </Slate>
        {open && <FocusTrap focusTrapOptions={{ initialFocus: false, returnFocusOnDeactivate: false,
          fallbackFocus: '#p767-menu', tabbableOptions: { displayCheck: 'none' } }}>
          <div id="p767-menu" tabIndex={-1}><MessageReferenceMenu pin={null} body="body"
            reference={ref} relation={relation('$A', {}, true)}
            onClose={() => setOpen(false)} onPrompt={async () => false} /></div>
        </FocusTrap>}
      </ReferenceComposerProvider>;
    }
    await act(async () => root.render(<TouchMenu />));
    const button = host.querySelector<HTMLButtonElement>('[data-oysterun-message-operation="refer_message"]')!;
    const editable = host.querySelector<HTMLElement>('[contenteditable=true]')!;
    button.focus();
    await act(async () => {
      button.click();
      assert.equal(host.querySelector('#p767-menu'), null);
      assert.equal(document.activeElement, editable);
    });
    assert.equal(lines(touchEditor), ref + 'draft');
  });
  await check('voice Stop hands focus from the stand-in to the committed Slate selection', async () => {
    const editor = make('Voice transcript ready');
    const owner = { current: null as HTMLTextAreaElement | null };
    const render = (readOnly: boolean) => (
      <div data-oysterun-editor-frame="">
        <Slate editor={editor} initialValue={editor.children}>
          <Editable readOnly={readOnly} />
        </Slate>
      </div>
    );
    await act(async () => root.render(render(true)));
    const editable = ReactEditor.toDOMNode(editor, editor);
    holdKeyboardForComposer(owner, editable);
    assert.ok(owner.current);
    assert.equal(document.activeElement, owner.current);
    assert.equal(owner.current.parentElement, editable.closest('[data-oysterun-editor-frame]'));
    await act(async () => root.render(render(false)));
    await act(async () => {
      assert.ok(focusOysterunComposerForTouchWeb(editor, editor.selection));
      releaseComposerKeyboardStandIn(owner);
    });
    assert.equal(document.activeElement, editable);
    assert.equal(document.getSelection()?.focusOffset, 'Voice transcript ready'.length);
    assert.equal(host.ownerDocument.querySelector('[data-oysterun-composer-keyboard-stand-in]'), null);
  });
  await act(async () => root.unmount());
  host.remove();
  console.log(
    JSON.stringify({
      checks: passed,
      level: 'actual Slate/React/folds DOM plus pure/controlled promises; no browser/Host runtime',
    })
  );
}
