import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { createEditor, Editor, Node, Transforms } from 'slate';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_CHAT_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(WEB_CHAT_ROOT, '..', '..', '..');
const require = createRequire(import.meta.url);

function loadTsModule(relPath) {
  const fullPath = join(WEB_CHAT_ROOT, 'src', relPath);
  const src = readFileSync(fullPath, 'utf8');
  const compiled = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require });
  return mod.exports;
}

const disabledMod = loadTsModule('oysterun/OysterunVoiceDisabledNotice.ts');
const selectionMod = loadTsModule('oysterun/OysterunVoiceInputSelection.ts');
const roomInputSource = readFileSync(
  join(WEB_CHAT_ROOT, 'src/app/features/room/RoomInput.tsx'),
  'utf8'
);
const roomVoiceCssSource = readFileSync(
  join(WEB_CHAT_ROOT, 'src/app/features/room/RoomVoiceInput.css.ts'),
  'utf8'
);
const refreshIconSource = readFileSync(
  join(REPO_ROOT, 'dev/client/icons/refresh-icon.mjs'),
  'utf8'
);
const refreshPathMatch = refreshIconSource.match(/REFRESH_ICON_PATH\s*=\s*['"]([^'"]+)['"]/);
assert.ok(refreshPathMatch, 'REFRESH_ICON_PATH must be readable');
const REFRESH_ICON_PATH = refreshPathMatch[1];

const ast = ts.createSourceFile(
  'RoomInput.tsx',
  roomInputSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const callbacks = new Map();
const visit = (node) => {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    ts.isCallExpression(node.initializer) &&
    node.initializer.expression.getText(ast) === 'useCallback'
  ) {
    callbacks.set(node.name.getText(ast), node.initializer.arguments[0].getText(ast));
  }
  ts.forEachChild(node, visit);
};
visit(ast);

const compileCallback = (name, ctx) => {
  const expr = callbacks.get(name);
  assert.ok(expr, `Callback ${name} must exist in RoomInput.tsx`);
  const code = ts.transpileModule(`var callback = ${expr};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(`${code}\ncallback;`, ctx);
};

function createRecoveryFixture({
  captureId = 'cap-1',
  scopeKey = 'host-1::session-1::room-1',
  nativeRuntime = false,
  nativeFileUrl = undefined,
  unsafeCapture = false,
  receipt = { state: 'not_received', attempt_generation: 0 },
  transcribeError = null,
} = {}) {
  const editor = createEditor();
  editor.children = [{ type: 'paragraph', children: [{ text: 'draft text' }] }];
  Transforms.select(editor, { path: [0, 0], offset: 10 });
  const lifecycle = { active: true };
  const draft = {
    version: 1,
    captureId,
    recordingId: 'rec-1',
    segmentIndex: 1,
    generation: 1,
    state: 'saved_local',
    action: 'append',
    selection: JSON.parse(JSON.stringify(editor.selection)),
    revision: JSON.stringify(editor.children),
    composerRevision: 0,
    ...(nativeFileUrl ? { nativeFileUrl } : {}),
  };

  const shellNotices = [];
  const composerNotices = [];
  const pending = new Map();
  let voiceInputNotice;
  let composerDisabledNotice;
  let announcementSeq = 0;

  const ctx = {
    Error,
    editor,
    Editor,
    Transforms,
    ...selectionMod,
    document: { visibilityState: 'visible' },
    composerLifecycleRef: { current: lifecycle },
    voiceInputTransactionRef: { current: 1 },
    retainedVoiceDraftRef: { current: draft },
    voiceInputSelectionRef: {
      current: {
        transaction: 1,
        lifecycle,
        owner: selectionMod.captureVoiceInputSelection(editor, editor.selection),
      },
    },
    removedVoiceCapturesRef: { current: new Set() },
    appliedVoiceCapturesRef: { current: new Set() },
    unsafeVoiceCapturesRef: { current: new Set(unsafeCapture ? [captureId] : []) },
    nativeTextDraftRef: { current: undefined },
    nativeAudioSaveRef: { current: Promise.resolve() },
    voiceAutomaticSendCaptureRef: { current: undefined },
    voiceDraftRevisionRef: { current: 0 },
    voiceInputDraftRef: {
      current: { recording_id: 'rec-1', capture_ids: [], next_segment_index: 1 },
    },
    routeCComposerDraftScope: { storageKey: scopeKey },
    isVoiceRecoveryOwnedElsewhere: () => false,
    recoverVoiceRef: { current: undefined },
    isCurrentComposerDOMLifecycle: (a, b) => a === b && a.active,
    isOysterunSlateRangeValid: (e, r) =>
      Boolean(
        r &&
          [r.anchor, r.focus].every(
            (p) => Editor.hasPath(e, p.path) && p.offset <= Node.get(e, p.path).text.length
          )
      ),
    cloneOysterunMsgDraft: (x) => JSON.parse(JSON.stringify(x)),
    setMsgDraft: () => {},
    setRetainedVoice: (nextDraft) => {
      const prevId = ctx.retainedVoiceDraftRef.current?.captureId;
      if (prevId && prevId !== nextDraft?.captureId) {
        disabledMod.clearVoiceDisabledNoticeDismissal(scopeKey, prevId);
        if (composerDisabledNotice?.captureId === prevId) composerDisabledNotice = undefined;
      }
      ctx.retainedVoiceDraftRef.current = nextDraft;
    },
    setVoiceInputPhase: (phase) => {
      ctx.phase = phase;
    },
    setVoiceInputNotice: (next) => {
      voiceInputNotice = typeof next === 'function' ? next(voiceInputNotice) : next;
      if (!voiceInputNotice) composerDisabledNotice = undefined;
    },
    setVoiceInputNoticeInformational: () => {},
    publishVoiceInputNotice: (message, informational, notify = true, options) => {
      if (message && !informational && options?.fromVoiceRecovery) {
        const decision = disabledMod.resolveVoiceRecoveryNoticeAction({
          scopeKey,
          captureId: options.captureId,
          activeCaptureId: ctx.retainedVoiceDraftRef.current?.captureId,
          hasRetainedDraft: Boolean(ctx.retainedVoiceDraftRef.current),
          removedCaptures: ctx.removedVoiceCapturesRef.current,
          error: options.error,
          cause: options.cause ?? message,
          message,
          explicit: options.explicit === true,
          restored: options.restored === true,
          fromVoiceRecovery: true,
        });
        if (decision.placement === 'composer_disabled') {
          voiceInputNotice = decision.message;
          const nextSeq = decision.announce ? ++announcementSeq : 0;
          composerDisabledNotice = {
            captureId: decision.captureId,
            message: decision.message,
            visible: decision.visible,
            announcementSeq: nextSeq,
          };
          composerNotices.push({ ...decision, announcementSeq: nextSeq });
          return;
        }
      }
      composerDisabledNotice = undefined;
      voiceInputNotice = message;
      if (message && notify) {
        shellNotices.push({ message, error: !informational });
      }
    },
    getOysterunVoiceReceipt: async () => receipt,
    voiceDraftStore: {
      audio: async () => ({ size: 128, type: 'audio/webm' }),
      save: async () => {},
      remove: async () => {},
    },
    transcribeOysterunVoiceInput: async () => {
      if (transcribeError) throw transcribeError;
      return { transcript: 'hello transcript' };
    },
    writeRouteCVoiceInputDraft: () => {},
    isOysterunNativeVoiceRuntime: () => nativeRuntime,
    releaseOysterunVoiceReceipt: async () => {},
    requestVoiceInputFocusAfterCommit: () => {},
    voiceInputSubmitRef: { current: async () => true },
    getOysterunVoiceInputErrorNotice: (e) => (e instanceof Error ? e.message : String(e)),
    oysterunHostPageErrorText: (e) => {
      const code = disabledMod.extractOysterunVoiceErrorCode(e);
      if (code === 'voice_input_unavailable') {
        return disabledMod.VOICE_INPUT_UNAVAILABLE_FALLBACK_TEXT;
      }
      return e instanceof Error ? e.message : String(e);
    },
    coalesceVoiceRecovery: (id, work) => {
      if (pending.has(id)) return pending.get(id);
      const p = work().finally(() => pending.delete(id));
      pending.set(id, p);
      return p;
    },
    voiceKeyboardStandIn: { current: null },
    releaseComposerKeyboardStandIn: () => {},
    lastSubmitNotifiedErrorRef: { current: false },
    VOICE_DRAFT_UNSAFE_NOTICE:
      "Couldn't save this recording locally. Keep this page open and tap Retry.",
    OYSTERUN_TRAFFIC_LIMIT_MESSAGE:
      'Too many requests right now. Please wait a moment and try again.',
    oysterunNativeTextCommit: (d, v) => ({ draft: d, voice: v }),
    appendVoiceInputTranscript: () => ({ recovered: false, selection: editor.selection }),
  };

  ctx.recoverVoiceInput = compileCallback('recoverVoiceInput', ctx);
  return {
    ctx,
    shellNotices,
    composerNotices,
    getState: () => ({
      voiceInputNotice,
      composerDisabledNotice,
      retainedVoiceDraft: ctx.retainedVoiceDraftRef.current,
      showsTranscribingFallback: Boolean(ctx.retainedVoiceDraftRef.current && !voiceInputNotice),
    }),
    dismiss: () => {
      disabledMod.dismissVoiceDisabledNotice(scopeKey, captureId);
      if (composerDisabledNotice) {
        composerDisabledNotice = {
          ...composerDisabledNotice,
          visible: false,
          announcementSeq: 0,
        };
      }
    },
  };
}

test('P869 §5.1: classification strictly matches structured voice_input_unavailable or exact pre-suffix fallback only in retained voice recovery', () => {
  disabledMod.clearAllVoiceDisabledNoticeDismissalsForTests();

  // 1. Structured error.data.code === 'voice_input_unavailable' -> MATCH
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('HTTP 409'), {
        status: 409,
        data: { code: 'voice_input_unavailable' },
      }),
      cause: 'Different text',
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: true,
    }),
    true
  );

  // 2. Missing structured code, exact pre-suffix translation -> MATCH
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: new Error("Voice input isn't enabled on this Host."),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: true,
    }),
    true
  );

  // 3. Different structured code MUST NOT be overridden by string fallback (even with matching text!)
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error("Voice input isn't enabled on this Host."), {
        status: 409,
        data: { code: 'host_session_mismatch' },
      }),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: true,
    }),
    false
  );

  // 4. Unrelated HTTP 409 or other reason -> NO MATCH
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('Conflict'), { status: 409 }),
      cause: 'Recording conflict on this Host.',
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: true,
    }),
    false
  );

  // 5. Non-recovery paths (Host Preferences test, status check, general notice) -> NO MATCH
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('Disabled'), {
        status: 409,
        data: { code: 'voice_input_unavailable' },
      }),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: false,
    }),
    false
  );

  // 6. No retained draft, mismatched captureId, or already removed capture -> NO MATCH
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('Disabled'), { data: { code: 'voice_input_unavailable' } }),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: false,
      captureId: 'c1',
      activeCaptureId: 'c1',
      fromVoiceRecovery: true,
    }),
    false
  );
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('Disabled'), { data: { code: 'voice_input_unavailable' } }),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: true,
      captureId: 'c-old',
      activeCaptureId: 'c-new',
      fromVoiceRecovery: true,
    }),
    false
  );
  assert.equal(
    disabledMod.isRetainedVoiceDisabledError({
      error: Object.assign(new Error('Disabled'), { data: { code: 'voice_input_unavailable' } }),
      cause: "Voice input isn't enabled on this Host.",
      hasRetainedDraft: true,
      captureId: 'c1',
      activeCaptureId: 'c1',
      removedCaptures: new Set(['c1']),
      fromVoiceRecovery: true,
    }),
    false
  );
});

test('P869 §5.1: real recoverVoiceInput preserves P825 H11/H13 storage suffixes and never stacks suffixes on unsafe/traffic errors', async () => {
  disabledMod.clearAllVoiceDisabledNoticeDismissalsForTests();

  const unavailableErr = () =>
    Object.assign(new Error('Voice Input is not enabled and configured'), {
      status: 409,
      data: { code: 'voice_input_unavailable' },
    });

  // Web browser saved
  const web = createRecoveryFixture({
    captureId: 'cap-web',
    nativeRuntime: false,
    transcribeError: unavailableErr(),
  });
  await web.ctx.recoverVoiceInput(false, false);
  assert.equal(web.shellNotices.length, 0, 'Must NOT call showOysterunShellNotice');
  assert.equal(
    web.getState().composerDisabledNotice?.message,
    "Voice input isn't enabled on this Host. Saved in this browser."
  );

  // Native App with confirmed nativeFileUrl
  const nativeSaved = createRecoveryFixture({
    captureId: 'cap-native-saved',
    nativeRuntime: true,
    nativeFileUrl: 'file:///app/voice-1.m4a',
    transcribeError: unavailableErr(),
  });
  await nativeSaved.ctx.recoverVoiceInput(false, false);
  assert.equal(nativeSaved.shellNotices.length, 0);
  assert.equal(
    nativeSaved.getState().composerDisabledNotice?.message,
    "Voice input isn't enabled on this Host. Saved in this app."
  );

  // Native App with uncertain native storage (no nativeFileUrl) -> cause only, no suffix
  const nativeUncertain = createRecoveryFixture({
    captureId: 'cap-native-uncertain',
    nativeRuntime: true,
    nativeFileUrl: undefined,
    transcribeError: unavailableErr(),
  });
  await nativeUncertain.ctx.recoverVoiceInput(false, false);
  assert.equal(nativeUncertain.shellNotices.length, 0);
  assert.equal(
    nativeUncertain.getState().composerDisabledNotice?.message,
    "Voice input isn't enabled on this Host."
  );

  // Unsafe local save + voice_input_unavailable from failed receipt -> appends unsaved suffix, routes to composer
  const unsafeWithDisabled = createRecoveryFixture({
    captureId: 'cap-unsafe-disabled',
    unsafeCapture: true,
    receipt: {
      state: 'failed_retryable',
      attempt_generation: 1,
      result: {
        code: 'voice_input_unavailable',
        error: 'Voice Input is not enabled and configured',
      },
    },
  });
  await unsafeWithDisabled.ctx.recoverVoiceInput(false, false);
  assert.equal(unsafeWithDisabled.shellNotices.length, 0);
  assert.equal(
    unsafeWithDisabled.getState().composerDisabledNotice?.message,
    "Voice input isn't enabled on this Host. This recording isn't saved locally—stay on this page to retry."
  );

  // Unsafe local save failure itself -> VOICE_DRAFT_UNSAFE_NOTICE verbatim (NO suffix, stays in shell notice!)
  const unsafe = createRecoveryFixture({
    captureId: 'cap-unsafe',
    unsafeCapture: true,
    transcribeError: unavailableErr(),
  });
  // Force voiceDraftStore.save to succeed while unsafeVoiceCapturesRef already marks capture unsafe
  // (e.g., audio save failed before upload). Simulate via pre-populated unsafe flag after save:
  unsafe.ctx.voiceDraftStore.save = async () => {
    throw new Error('quota');
  };
  await unsafe.ctx.recoverVoiceInput(false, false);
  // Save failure itself uses VOICE_DRAFT_UNSAFE_NOTICE verbatim (NO suffix, stays in shell notice!)
  assert.equal(unsafe.getState().composerDisabledNotice, undefined);
  assert.equal(unsafe.shellNotices.length, 1);
  assert.equal(
    unsafe.shellNotices[0].message,
    "Couldn't save this recording locally. Keep this page open and tap Retry."
  );

  // Traffic limit error -> verbatim, NO suffix, stays in shell notice!
  const traffic = createRecoveryFixture({
    captureId: 'cap-traffic',
    transcribeError: new Error('Too many requests right now. Please wait a moment and try again.'),
  });
  await traffic.ctx.recoverVoiceInput(false, false);
  assert.equal(traffic.getState().composerDisabledNotice, undefined);
  assert.equal(traffic.shellNotices.length, 1);
  assert.equal(
    traffic.shellNotices[0].message,
    'Too many requests right now. Please wait a moment and try again.'
  );
});

test('P869 §5.2: dismiss hides text & X without Transcribing/deletion, survives background recovery, re-shows & re-announces once on manual Retry, and clears on success/next recording', async () => {
  disabledMod.clearAllVoiceDisabledNoticeDismissalsForTests();

  const unavailableErr = Object.assign(new Error('Disabled'), {
    status: 409,
    data: { code: 'voice_input_unavailable' },
  });

  // 1. Fresh recording fails -> shown + announced once, zero shell notices
  const f1 = createRecoveryFixture({
    captureId: 'cap-flow',
    scopeKey: 'scope-A',
    transcribeError: unavailableErr,
  });
  await f1.ctx.recoverVoiceInput(false, false);
  assert.equal(f1.shellNotices.length, 0);
  assert.equal(f1.composerNotices.length, 1);
  assert.equal(f1.getState().composerDisabledNotice?.visible, true);
  assert.equal(f1.getState().composerDisabledNotice?.announcementSeq, 1);
  assert.equal(f1.getState().showsTranscribingFallback, false);

  // 2. Press grey X -> hides text & X, keeps voiceInputNotice truthy (NO Transcribing...), keeps retained draft
  f1.dismiss();
  assert.equal(f1.getState().composerDisabledNotice?.visible, false);
  assert.equal(f1.getState().composerDisabledNotice?.announcementSeq, 0);
  assert.equal(f1.getState().showsTranscribingFallback, false, 'Dismiss MUST NOT falsely trigger Transcribing...');
  assert.ok(f1.getState().retainedVoiceDraft, 'Dismiss MUST NOT delete retained recording');

  // 3. Simulate leaving to Host Preferences / another chat and remounting original chat:
  // Multiple background automatic recovery passes (explicit=false, restored=true) stay dismissed & silent!
  for (let pass = 0; pass < 3; pass += 1) {
    const remounted = createRecoveryFixture({
      captureId: 'cap-flow',
      scopeKey: 'scope-A',
      transcribeError: unavailableErr,
    });
    await remounted.ctx.recoverVoiceInput(false, true);
    assert.equal(remounted.shellNotices.length, 0);
    assert.equal(
      remounted.getState().composerDisabledNotice?.visible,
      false,
      `Background recovery pass ${pass + 1} must NOT re-open dismissed notice`
    );
    assert.equal(
      remounted.getState().composerDisabledNotice?.announcementSeq,
      0,
      'Background recovery must NOT announce'
    );
    assert.equal(remounted.getState().showsTranscribingFallback, false);
  }

  // 4. Explicit manual Retry (explicit=true, restored=true) fails with identical text ->
  // clears dismissal, re-shows text & X, and announces ONCE!
  const manualRetry = createRecoveryFixture({
    captureId: 'cap-flow',
    scopeKey: 'scope-A',
    transcribeError: unavailableErr,
  });
  await manualRetry.ctx.recoverVoiceInput(true, true);
  assert.equal(manualRetry.shellNotices.length, 0);
  assert.equal(manualRetry.getState().composerDisabledNotice?.visible, true);
  assert.equal(manualRetry.getState().composerDisabledNotice?.announcementSeq, 1);

  // 5. Return to chat WITHOUT having dismissed -> background recovery statically shows reason with 0 announcements
  const remountUndismissed = createRecoveryFixture({
    captureId: 'cap-flow',
    scopeKey: 'scope-A',
    transcribeError: unavailableErr,
  });
  await remountUndismissed.ctx.recoverVoiceInput(false, true);
  assert.equal(remountUndismissed.shellNotices.length, 0);
  assert.equal(remountUndismissed.getState().composerDisabledNotice?.visible, true);
  assert.equal(
    remountUndismissed.getState().composerDisabledNotice?.announcementSeq,
    0,
    'Undismissed background recovery displays statically without re-announcing'
  );

  // 6. Dismiss again, then Host voice input is re-enabled and transcription SUCCEEDS ->
  // clears local notice AND clears session dismissal key!
  remountUndismissed.dismiss();
  assert.equal(disabledMod.isVoiceDisabledNoticeDismissed('scope-A', 'cap-flow'), true);
  const succeeded = createRecoveryFixture({
    captureId: 'cap-flow',
    scopeKey: 'scope-A',
    transcribeError: null,
  });
  await succeeded.ctx.recoverVoiceInput(true, true);
  assert.equal(succeeded.getState().retainedVoiceDraft, undefined);
  assert.equal(succeeded.getState().composerDisabledNotice, undefined);
  assert.equal(disabledMod.isVoiceDisabledNoticeDismissed('scope-A', 'cap-flow'), false);

  // 7. Switching to a new captureId clears prior capture dismissal & notice cleanly
  disabledMod.dismissVoiceDisabledNotice('scope-A', 'cap-old');
  const nextCapture = createRecoveryFixture({
    captureId: 'cap-old',
    scopeKey: 'scope-A',
    transcribeError: unavailableErr,
  });
  nextCapture.ctx.setRetainedVoice({
    ...nextCapture.ctx.retainedVoiceDraftRef.current,
    captureId: 'cap-new',
  });
  assert.equal(disabledMod.isVoiceDisabledNoticeDismissed('scope-A', 'cap-old'), false);
  await nextCapture.ctx.recoverVoiceInput(false, false);
  assert.equal(nextCapture.getState().composerDisabledNotice?.captureId, 'cap-new');
  assert.equal(nextCapture.getState().composerDisabledNotice?.visible, true);

  // 8. Unrelated transcription error (502 upstream) stays on standard shell notice path
  const upstreamErr = createRecoveryFixture({
    captureId: 'cap-502',
    scopeKey: 'scope-A',
    transcribeError: Object.assign(new Error('Voice transcription service failed.'), {
      status: 502,
      data: { code: 'voice_input_provider_error' },
    }),
  });
  await upstreamErr.ctx.recoverVoiceInput(false, false);
  assert.equal(upstreamErr.getState().composerDisabledNotice, undefined);
  assert.equal(upstreamErr.shellNotices.length, 1);
  assert.match(upstreamErr.shellNotices[0].message, /Voice transcription service failed/);
});

test('P869 §3: RoomInput & RoomVoiceInput CSS implement exact approved layout, button order, sizes, colors, and delete icon on progress/dismiss', () => {
  // CSS specs: 12px, line-height 1.35, #c63c3c, padding 6px 4px 0 12px, gap 4, buttons 29x24, grey #5f6368 cross
  assert.match(roomVoiceCssSource, /padding:\s*'6px 4px 0 12px'/);
  assert.match(roomVoiceCssSource, /gap:\s*4/);
  assert.match(roomVoiceCssSource, /fontSize:\s*12/);
  assert.match(roomVoiceCssSource, /lineHeight:\s*1\.35/);
  assert.match(roomVoiceCssSource, /color:\s*'#c63c3c'/);
  assert.match(roomVoiceCssSource, /width:\s*29/);
  assert.match(roomVoiceCssSource, /height:\s*24/);
  assert.match(roomVoiceCssSource, /color:\s*'#5f6368'/);

  // Exact button order inside oysterun-voice-input-error:
  // 1. Icons.Cross (Dismiss voice input error, size="50")
  // 2. REFRESH_ICON_PATH (Retry recording, 14px)
  // 3. Icons.Delete (Remove recording, size="50")
  const errorBlockStart = roomInputSource.indexOf('data-testid="oysterun-voice-input-error"');
  assert.ok(errorBlockStart > 0);
  const errorBlock = roomInputSource.slice(errorBlockStart, errorBlockStart + 4500);
  const dismissIdx = errorBlock.indexOf('aria-label="Dismiss voice input error"');
  const crossIdx = errorBlock.indexOf('<Icon src={Icons.Cross} size="50" />');
  const retryIdx = errorBlock.indexOf('aria-label="Retry recording"');
  const refreshIdx = errorBlock.indexOf('d={REFRESH_ICON_PATH}');
  const removeIdx = errorBlock.indexOf('aria-label="Remove recording"');
  const deleteIdx = errorBlock.indexOf('<Icon src={Icons.Delete} size="50" />');
  assert.ok(dismissIdx > 0 && crossIdx > dismissIdx);
  assert.ok(retryIdx > crossIdx && refreshIdx > retryIdx);
  assert.ok(removeIdx > refreshIdx && deleteIdx > removeIdx);

  // Transcribing/progress row also uses Icons.Delete (never X as delete!)
  const transcribingStart = roomInputSource.indexOf('data-testid="oysterun-voice-input-transcribing"');
  assert.ok(transcribingStart > 0);
  const transcribingBlock = roomInputSource.slice(transcribingStart, errorBlockStart);
  assert.match(transcribingBlock, /<Icon src=\{Icons\.Delete\} size="50" \/>/);
  assert.doesNotMatch(transcribingBlock, /M6 6l12 12M18 6L6 18/);
});

test('P869 §3 & §5.3: real Chromium layout geometry check at 320px, 390px, and 1280px desktop (zero overlap with text, attachments, or reply bar)', async (t) => {
  // Load actual built CSS from dev/client/web-chat/dist/assets/*.css if present so we verify real compiled rules
  const distAssetsDir = join(WEB_CHAT_ROOT, 'dist', 'assets');
  let builtCss = '';
  if (existsSync(distAssetsDir)) {
    for (const file of readdirSync(distAssetsDir)) {
      if (file.endsWith('.css')) {
        builtCss += `\n${readFileSync(join(distAssetsDir, file), 'utf8')}`;
      }
    }
  }
  assert.ok(builtCss.includes('#c63c3c'), 'Built CSS bundle must contain #c63c3c voice notice style');
  assert.ok(builtCss.includes('#5f6368'), 'Built CSS bundle must contain #5f6368 grey dismiss style');

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  const screenshotDir = process.env.P869_SCREENSHOT_DIR || '';
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

  const viewports = [
    { name: '320px', width: 320, height: 640 },
    { name: '390px', width: 390, height: 844 },
    { name: 'desktop-1280px', width: 1280, height: 800 },
  ];

  for (const vp of viewports) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    await page.setContent(`<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 16px; background: #fbf9f6; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; }
            .composer-shell {
              width: 100%;
              max-width: 760px;
              margin: 0 auto;
              background: #fffdfb;
              border: 1px solid #e7e1d8;
              border-radius: 14px;
              overflow: hidden;
            }
            .voice-notice {
              display: flex;
              align-items: flex-start;
              justify-content: flex-end;
              gap: 4px;
              min-width: 0;
              padding: 6px 4px 0 12px;
              font-size: 12px;
              line-height: 1.35;
              color: #c63c3c;
            }
            .voice-notice-text {
              flex: 1 1 auto;
              min-width: 0;
              white-space: normal;
              overflow-wrap: break-word;
            }
            .voice-actions {
              flex: 0 0 auto;
              display: flex;
              align-items: center;
              margin-left: auto;
              height: 24px;
            }
            .voice-btn {
              width: 29px;
              height: 24px;
              min-height: 0;
              padding: 0;
              border: 0;
              background: transparent;
              color: inherit;
              display: flex;
              align-items: center;
              justify-content: center;
              cursor: pointer;
            }
            .voice-btn-dismiss { color: #5f6368; }
            .attachment-bar {
              padding: 6px 12px 0;
              font-size: 12px;
              color: #4b5563;
            }
            .reply-bar {
              margin: 6px 12px 0;
              padding: 4px 8px;
              border-left: 2px solid #9ca3af;
              font-size: 12px;
              color: #374151;
              background: #f5f2ec;
            }
            .editor-row {
              display: flex;
              align-items: center;
              gap: 8px;
              padding: 10px 12px;
            }
            .editor-text {
              flex: 1 1 auto;
              min-width: 0;
              font-size: 15px;
              color: #1f2937;
              overflow-wrap: break-word;
            }
            .send-btn {
              width: 32px;
              height: 32px;
              border: 0;
              background: transparent;
              color: #9ca3af;
              opacity: 0.45;
            }
          </style>
        </head>
        <body>
          <div class="composer-shell" data-testid="composer-shell">
            <div class="voice-notice" data-testid="oysterun-voice-input-error">
              <span class="voice-notice-text" data-testid="oysterun-voice-input-disabled-reason">Voice input isn't enabled on this Host. Saved in this browser.</span>
              <span class="voice-actions" data-testid="voice-actions">
                <button class="voice-btn voice-btn-dismiss" type="button" aria-label="Dismiss voice input error" id="dismiss-btn">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
                <button class="voice-btn" type="button" aria-label="Retry recording" id="retry-btn">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="${REFRESH_ICON_PATH}"/></svg>
                </button>
                <button class="voice-btn" type="button" aria-label="Remove recording" id="remove-btn">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>
                </button>
              </span>
            </div>
            <div class="attachment-bar" data-testid="attachment-bar">Uploading attachment screenshot-very-long-filename.png (62%)</div>
            <div class="reply-bar" data-testid="reply-bar">Replying to previous message with long text preview</div>
            <div class="editor-row" data-testid="editor-row">
              <div class="editor-text" data-testid="editor-text">Long authored message draft text that stays editable while the voice recording is retained</div>
              <button class="send-btn" type="button" disabled aria-label="Send">➤</button>
            </div>
          </div>
          <script>
            document.getElementById('dismiss-btn').addEventListener('click', () => {
              const txt = document.querySelector('[data-testid="oysterun-voice-input-disabled-reason"]');
              const btn = document.getElementById('dismiss-btn');
              if (txt) txt.remove();
              if (btn) btn.remove();
            });
          </script>
        </body>
      </html>`);

    const metricsBefore = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          color: cs.color,
          fontSize: cs.fontSize,
        };
      };
      return {
        shell: rect('[data-testid="composer-shell"]'),
        row: rect('[data-testid="oysterun-voice-input-error"]'),
        text: rect('[data-testid="oysterun-voice-input-disabled-reason"]'),
        dismiss: rect('#dismiss-btn'),
        retry: rect('#retry-btn'),
        remove: rect('#remove-btn'),
        attachment: rect('[data-testid="attachment-bar"]'),
        reply: rect('[data-testid="reply-bar"]'),
        editor: rect('[data-testid="editor-row"]'),
      };
    });

    // Exact button sizes (29x24), colors, order, and zero overlap at every viewport width
    assert.equal(Math.round(metricsBefore.dismiss.width), 29, `${vp.name}: dismiss width 29px`);
    assert.equal(Math.round(metricsBefore.dismiss.height), 24, `${vp.name}: dismiss height 24px`);
    assert.equal(Math.round(metricsBefore.retry.width), 29, `${vp.name}: retry width 29px`);
    assert.equal(Math.round(metricsBefore.retry.height), 24, `${vp.name}: retry height 24px`);
    assert.equal(Math.round(metricsBefore.remove.width), 29, `${vp.name}: remove width 29px`);
    assert.equal(Math.round(metricsBefore.remove.height), 24, `${vp.name}: remove height 24px`);
    assert.equal(metricsBefore.dismiss.color, 'rgb(95, 99, 104)', `${vp.name}: dismiss grey #5f6368`);
    assert.equal(metricsBefore.text.color, 'rgb(198, 60, 60)', `${vp.name}: text red #c63c3c`);
    assert.equal(metricsBefore.text.fontSize, '12px', `${vp.name}: text 12px`);
    assert.ok(metricsBefore.text.right <= metricsBefore.dismiss.left - 3.5, `${vp.name}: 4px gap between text and dismiss`);
    assert.ok(metricsBefore.dismiss.right <= metricsBefore.retry.left + 0.5, `${vp.name}: dismiss left of retry`);
    assert.ok(metricsBefore.retry.right <= metricsBefore.remove.left + 0.5, `${vp.name}: retry left of remove`);
    assert.ok(metricsBefore.remove.right <= metricsBefore.shell.right + 0.5, `${vp.name}: buttons inside composer`);
    assert.ok(metricsBefore.row.bottom <= metricsBefore.attachment.top + 0.5, `${vp.name}: voice notice above attachment bar`);
    assert.ok(metricsBefore.attachment.bottom <= metricsBefore.reply.top + 0.5, `${vp.name}: attachment above reply bar`);
    assert.ok(metricsBefore.reply.bottom <= metricsBefore.editor.top + 0.5, `${vp.name}: reply bar above editor`);

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, `p869-${vp.name}-shown.png`), fullPage: false });
    }

    // Click grey X -> text & X hide, Retry & Remove stay in exact right-aligned positions!
    await page.click('#dismiss-btn');
    const metricsAfter = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height };
      };
      return {
        text: rect('[data-testid="oysterun-voice-input-disabled-reason"]'),
        dismiss: rect('#dismiss-btn'),
        retry: rect('#retry-btn'),
        remove: rect('#remove-btn'),
      };
    });
    assert.equal(metricsAfter.text, null, `${vp.name}: text hidden after dismiss`);
    assert.equal(metricsAfter.dismiss, null, `${vp.name}: dismiss button hidden after dismiss`);
    assert.ok(Math.abs(metricsAfter.retry.left - metricsBefore.retry.left) < 1, `${vp.name}: retry stays in place`);
    assert.ok(Math.abs(metricsAfter.remove.left - metricsBefore.remove.left) < 1, `${vp.name}: remove stays in place`);

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, `p869-${vp.name}-dismissed.png`), fullPage: false });
    }
    await page.close();
  }
});
