// P857: Android Gboard spacebar long-press left/right swipe cursor control in chat composer.
// Exercises the real AndroidDomSelectionGuard component + ime.ts helpers + slate-react 0.123.0
// inside real headless Chromium (both Android Pixel UA where IS_ANDROID=true and Desktop UA
// control where IS_ANDROID=false), plus RoomInput.tsx / Editor.tsx wiring assertions.
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dependencyRoot =
  process.env.OYSTERUN_WEB_CHAT_DEPENDENCY_ROOT ??
  new URL('../node_modules', import.meta.url).pathname;
const requireFromDependencies = createRequire(join(dependencyRoot, 'package.json'));
const { build } = requireFromDependencies('esbuild');
const { chromium } = requireFromDependencies('playwright');

const imeModulePath = new URL('../src/app/components/editor/ime.ts', import.meta.url).pathname;
const guardModulePath = new URL(
  '../src/app/components/editor/AndroidDomSelectionGuard.tsx',
  import.meta.url
).pathname;
const editorSourcePath = new URL('../src/app/components/editor/Editor.tsx', import.meta.url).pathname;
const roomInputSourcePath = new URL(
  '../src/app/features/room/RoomInput.tsx',
  import.meta.url
).pathname;

// 1. Static wiring assertions: memoized editableRef in RoomInput.tsx & guard mounted before <Editable> in Editor.tsx
{
  const roomInputSource = await readFile(roomInputSourcePath, 'utf8');
  assert.match(
    roomInputSource,
    /const handleEditableRef = useCallback\(\s*\(editable:\s*HTMLDivElement\s*\|\s*null\)\s*=>/,
    'RoomInput.tsx must memoize handleEditableRef with useCallback'
  );
  assert.match(
    roomInputSource,
    /\[editor,\s*roomId\]\s*\);/,
    'handleEditableRef must depend strictly on [editor, roomId]'
  );
  assert.match(
    roomInputSource,
    /<CustomEditor[\s\S]*?editableRef=\{handleEditableRef\}/,
    'CustomEditor must receive memoized handleEditableRef'
  );
  assert.doesNotMatch(
    roomInputSource,
    /editableRef=\{\(editable\)\s*=>/,
    'RoomInput.tsx must not pass an inline arrow editableRef'
  );

  const editorSource = await readFile(editorSourcePath, 'utf8');
  const slateIdx = editorSource.indexOf('<Slate editor={editor}');
  const guardIdx = editorSource.indexOf('<AndroidDomSelectionGuard editor={editor} />', slateIdx);
  const editableIdx = editorSource.indexOf('<Editable', slateIdx);
  assert.ok(
    slateIdx > 0 && guardIdx > slateIdx && editableIdx > guardIdx,
    'AndroidDomSelectionGuard must mount inside <Slate> before <Editable>'
  );
}

const workDir = await mkdtemp(join(tmpdir(), 'oysterun-p857-gboard-cursor-'));
const entryPath = join(workDir, 'fixture.tsx');
const bundlePath = join(workDir, 'fixture.js');
const htmlPath = join(workDir, 'index.html');

// Bundle real AndroidDomSelectionGuard.tsx + ime.ts + real slate-react 0.123.0 for Chromium.
const fixtureSource = String.raw`
  import React, { useCallback, useEffect, useMemo, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { createEditor, Descendant, Editor, Transforms } from 'slate';
  import { withHistory } from 'slate-history';
  import { Editable, ReactEditor, Slate, withReact } from 'slate-react';
  import {
    EDITOR_TO_PENDING_ACTION,
    EDITOR_TO_PENDING_DIFFS,
    IS_ANDROID,
    IS_COMPOSING,
    IS_NODE_MAP_DIRTY,
  } from 'slate-dom';
  import { AndroidDomSelectionGuard } from ${JSON.stringify(guardModulePath)};
  import {
    adoptAndroidDOMSelectionBeforeLayout,
    getSafeAndroidDOMSlateRange,
    syncAndroidDOMSelectionChange,
  } from ${JSON.stringify(imeModulePath)};

  const SAMPLE = 'Hello world testing spacebar glide cursor movement';

  const snapEvents: Array<{ activeId: string; beforeOff: number | null; toOff: number }> = [];
  const origSetBaseAndExtent = Selection.prototype.setBaseAndExtent;
  Selection.prototype.setBaseAndExtent = function (
    an: globalThis.Node,
    ao: number,
    fn: globalThis.Node,
    fo: number
  ) {
    const sel = window.getSelection();
    snapEvents.push({
      activeId: (document.activeElement as HTMLElement | null)?.id || 'none',
      beforeOff: sel?.anchorOffset ?? null,
      toOff: ao,
    });
    return origSetBaseAndExtent.apply(this, arguments as any);
  };

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  function setDomCaret(editor: Editor, offset: number, dispatchEvent = true) {
    const [node, domOff] = ReactEditor.toDOMPoint(editor as ReactEditor, { path: [0, 0], offset });
    const sel = window.getSelection()!;
    sel.collapse(node, domOff);
    if (dispatchEvent) {
      document.dispatchEvent(new Event('selectionchange'));
    }
  }

  function currentDomOffset(): number | null {
    const sel = window.getSelection();
    return sel && sel.rangeCount > 0 ? sel.anchorOffset : null;
  }

  async function run() {
    const host = document.querySelector('#app')!;
    const root = createRoot(host);

    const inlineRefCalls: Array<string> = [];
    const memoRefCalls: Array<string> = [];
    let beforeChangeCount = 0;
    let afterChangeCount = 0;
    let forceTick: (() => void) | null = null;
    let setStormActive: ((on: boolean) => void) | null = null;
    let edBeforeRef!: Editor;
    let edAfterRef!: Editor;

    function Harness() {
      const [tick, setTick] = useState(0);
      const [storm, setStorm] = useState(false);
      forceTick = () => setTick((n) => n + 1);
      setStormActive = setStorm;

      useEffect(() => {
        if (!storm) return undefined;
        const id = setInterval(() => setTick((n) => n + 1), 60);
        return () => clearInterval(id);
      }, [storm]);

      const edBefore = useMemo(() => withReact(withHistory(createEditor())), []);
      const edAfter = useMemo(() => withReact(withHistory(createEditor())), []);
      edBeforeRef = edBefore;
      edAfterRef = edAfter;

      const initBefore = useMemo<Descendant[]>(
        () => [{ type: 'paragraph', children: [{ text: SAMPLE }] } as any],
        []
      );
      const initAfter = useMemo<Descendant[]>(
        () => [{ type: 'paragraph', children: [{ text: SAMPLE }] } as any],
        []
      );

      const memoRef = useCallback((el: HTMLDivElement | null) => {
        memoRefCalls.push(el ? 'mount' : 'null');
      }, []);

      return (
        <div data-tick={tick}>
          <Slate
            editor={edBefore}
            initialValue={initBefore}
            onChange={() => {
              beforeChangeCount += 1;
            }}
          >
            <Editable
              id="p857-before"
              ref={(el) => {
                inlineRefCalls.push(el ? 'mount' : 'null');
              }}
            />
          </Slate>
          <Slate
            editor={edAfter}
            initialValue={initAfter}
            onChange={() => {
              afterChangeCount += 1;
            }}
          >
            <AndroidDomSelectionGuard editor={edAfter} />
            <Editable id="p857-after" ref={memoRef} />
          </Slate>
        </div>
      );
    }

    root.render(<Harness />);
    await sleep(60);

    // 1. editableRef stability across 10 parent re-renders
    inlineRefCalls.length = 0;
    memoRefCalls.length = 0;
    for (let i = 0; i < 10; i += 1) {
      forceTick!();
      await sleep(5);
    }
    const refStability = {
      inline_null_calls: inlineRefCalls.filter((x) => x === 'null').length,
      memo_null_calls: memoRefCalls.filter((x) => x === 'null').length,
    };

    // 2. Desktop no-op check (when IS_ANDROID === false)
    if (!IS_ANDROID) {
      const elAfter = document.querySelector('#p857-after') as HTMLElement;
      elAfter.focus();
      Transforms.select(edAfterRef, { path: [0, 0], offset: 10 });
      await sleep(30);
      setDomCaret(edAfterRef, 20, false);
      const adoptRes = adoptAndroidDOMSelectionBeforeLayout(
        edAfterRef,
        edAfterRef.selection,
        false
      );
      const syncRes = syncAndroidDOMSelectionChange(edAfterRef, false);
      document.querySelector('#result')!.textContent = JSON.stringify({
        is_android: IS_ANDROID,
        refStability,
        desktop_noop: {
          adopted: adoptRes.adopted,
          synced: syncRes,
          slate_offset_unchanged: edAfterRef.selection?.anchor.offset === 10,
        },
      });
      document.body.dataset.complete = 'true';
      root.unmount();
      return;
    }

    // 3. Android BEFORE vs AFTER under 60ms re-render storm + Gboard 65ms relative spacebar glide
    const elBefore = document.querySelector('#p857-before') as HTMLElement;
    const elAfter = document.querySelector('#p857-after') as HTMLElement;

    const runGlide = async (el: HTMLElement, ed: Editor, id: string) => {
      el.focus();
      Transforms.select(ed, { path: [0, 0], offset: 50 });
      await sleep(30);
      setDomCaret(ed, 50, true);
      await sleep(30);
      snapEvents.length = 0;
      setStormActive!(true);

      // Left glide: 12 relative steps of -2 chars every 65ms (50 -> 26)
      const leftTrace: number[] = [];
      let leftSnapBacks = 0;
      for (let step = 0; step < 12; step += 1) {
        const cur = currentDomOffset() ?? 50;
        const target = Math.max(0, cur - 2);
        // Simulate Chromium sub-frame update + selectionchange
        setDomCaret(ed, target, false);
        forceTick!();
        await sleep(10);
        const afterLayout = currentDomOffset() ?? target;
        if (afterLayout > target) leftSnapBacks += 1;
        document.dispatchEvent(new Event('selectionchange'));
        await sleep(55);
        leftTrace.push(currentDomOffset() ?? -1);
      }

      // Right glide: 7 relative steps of +2 chars every 65ms (26 -> 40)
      const rightTrace: number[] = [];
      let rightSnapBacks = 0;
      for (let step = 0; step < 7; step += 1) {
        const cur = currentDomOffset() ?? 26;
        const target = Math.min(SAMPLE.length, cur + 2);
        setDomCaret(ed, target, false);
        forceTick!();
        await sleep(10);
        const afterLayout = currentDomOffset() ?? target;
        if (afterLayout < target) rightSnapBacks += 1;
        document.dispatchEvent(new Event('selectionchange'));
        await sleep(55);
        rightTrace.push(currentDomOffset() ?? -1);
      }

      setStormActive!(false);
      await sleep(20);
      return {
        id,
        left_end_dom: leftTrace[leftTrace.length - 1],
        left_snap_backs: leftSnapBacks,
        right_end_dom: rightTrace[rightTrace.length - 1],
        right_snap_backs: rightSnapBacks,
        snap_event_count: snapEvents.length,
        final_slate_offset: ed.selection?.anchor.offset ?? null,
        final_dom_offset: currentDomOffset(),
      };
    };

    const beforeGlide = await runGlide(elBefore, edBeforeRef, 'p857-before');
    const afterGlide = await runGlide(elAfter, edAfterRef, 'p857-after');

    // 4. Silent layout adoption triggers onChange when selectionchange follows even across extra ticks
    elAfter.focus();
    Transforms.select(edAfterRef, { path: [0, 0], offset: 15 });
    await sleep(30);
    const changesBeforeSilent = afterChangeCount;
    setDomCaret(edAfterRef, 11, false);
    forceTick!();
    await sleep(10);
    forceTick!();
    await sleep(20);
    const offsetAfterSilentLayout = edAfterRef.selection?.anchor.offset ?? null;
    document.dispatchEvent(new Event('selectionchange'));
    await sleep(20);
    const changesAfterFollowupSelectionChange = afterChangeCount - changesBeforeSilent;

    // 5. IME composing & pending-diff / pending-action / dirty-node-map guardrails
    elAfter.focus();
    Transforms.select(edAfterRef, { path: [0, 0], offset: 20 });
    await sleep(20);
    setDomCaret(edAfterRef, 14, false);

    IS_COMPOSING.set(edAfterRef, true);
    const guardComposing = {
      range: getSafeAndroidDOMSlateRange(edAfterRef),
      adopt: adoptAndroidDOMSelectionBeforeLayout(edAfterRef, edAfterRef.selection, true).adopted,
      sync: syncAndroidDOMSelectionChange(edAfterRef, true),
    };
    IS_COMPOSING.set(edAfterRef, false);

    IS_NODE_MAP_DIRTY.set(edAfterRef, true);
    const guardDirty = {
      range: getSafeAndroidDOMSlateRange(edAfterRef),
      sync: syncAndroidDOMSelectionChange(edAfterRef, true),
    };
    IS_NODE_MAP_DIRTY.set(edAfterRef, false);

    EDITOR_TO_PENDING_ACTION.set(edAfterRef, (() => {}) as any);
    const guardPendingAction = {
      range: getSafeAndroidDOMSlateRange(edAfterRef),
      sync: syncAndroidDOMSelectionChange(edAfterRef, true),
    };
    EDITOR_TO_PENDING_ACTION.delete(edAfterRef);

    EDITOR_TO_PENDING_DIFFS.set(edAfterRef, [
      { id: 1, path: [0, 0], diff: { start: 0, end: 0, text: '' } },
    ]);
    const guardPendingDiffs = {
      range: getSafeAndroidDOMSlateRange(edAfterRef),
      sync: syncAndroidDOMSelectionChange(edAfterRef, true),
    };
    EDITOR_TO_PENDING_DIFFS.delete(edAfterRef);

    // After Zhuyin / P598 commit clears guards -> immediate glide succeeds
    const afterGuardsClearedSync = syncAndroidDOMSelectionChange(edAfterRef, true);
    const afterGuardsOffset = edAfterRef.selection?.anchor.offset ?? null;

    // 6. Programmatic Transforms.select / content-mutation paths (P843 Voice insert, same-offset
    // replacement, @/ autocomplete insert, undo/redo, draft restore)
    elAfter.focus();
    Transforms.select(edAfterRef, { path: [0, 0], offset: 5 });
    await sleep(25);
    // Same-offset content replacement ("Hello" -> "Aloha", caret stays at offset 5)
    Transforms.select(edAfterRef, {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 5 },
    });
    Transforms.insertText(edAfterRef, 'Aloha');
    forceTick!();
    await sleep(30);
    const sameOffsetReplaceDomOffset = currentDomOffset();
    const sameOffsetReplaceSlateOffset = edAfterRef.selection?.anchor.offset ?? null;
    const sameOffsetReplaceText = Editor.string(edAfterRef, []);

    // Voice insert at offset 5 -> moves caret to 11 even though DOM was still at 5 before render
    Transforms.insertText(edAfterRef, ' VOICE');
    forceTick!();
    await sleep(30);
    const voiceDomOffset = currentDomOffset();
    const voiceSlateOffset = edAfterRef.selection?.anchor.offset ?? null;

    // Autocomplete replacement (replace " VOICE" -> " @skill ")
    Transforms.select(edAfterRef, {
      anchor: { path: [0, 0], offset: 5 },
      focus: { path: [0, 0], offset: 11 },
    });
    Transforms.delete(edAfterRef);
    Transforms.insertText(edAfterRef, ' @skill ');
    Transforms.collapse(edAfterRef, { edge: 'end' });
    forceTick!();
    await sleep(30);
    const autoDomOffset = currentDomOffset();
    const autoSlateOffset = edAfterRef.selection?.anchor.offset ?? null;

    // Undo / Redo
    edAfterRef.undo();
    forceTick!();
    await sleep(30);
    const undoText = Editor.string(edAfterRef, []);
    const undoDomOffset = currentDomOffset();
    const undoSlateOffset = edAfterRef.selection?.anchor.offset ?? null;

    edAfterRef.redo();
    forceTick!();
    await sleep(30);
    const redoText = Editor.string(edAfterRef, []);
    const redoDomOffset = currentDomOffset();
    const redoSlateOffset = edAfterRef.selection?.anchor.offset ?? null;

    // Draft restore
    Transforms.select(edAfterRef, {
      anchor: Editor.start(edAfterRef, []),
      focus: Editor.end(edAfterRef, []),
    });
    Transforms.delete(edAfterRef);
    Transforms.insertText(edAfterRef, 'Restored draft text');
    Transforms.select(edAfterRef, Editor.end(edAfterRef, []));
    forceTick!();
    await sleep(30);
    const draftDomOffset = currentDomOffset();
    const draftSlateOffset = edAfterRef.selection?.anchor.offset ?? null;

    // 7. Unfocused editor is untouched
    elAfter.blur();
    await sleep(15);
    const unfocusedRange = getSafeAndroidDOMSlateRange(edAfterRef);

    document.querySelector('#result')!.textContent = JSON.stringify({
      is_android: IS_ANDROID,
      refStability,
      beforeGlide,
      afterGlide,
      silentAdoption: {
        offsetAfterSilentLayout,
        changesAfterFollowupSelectionChange,
      },
      guards: {
        guardComposing,
        guardDirty,
        guardPendingAction,
        guardPendingDiffs,
        afterGuardsClearedSync,
        afterGuardsOffset,
      },
      programmatic: {
        sameOffsetReplaceText,
        sameOffsetReplaceDomOffset,
        sameOffsetReplaceSlateOffset,
        voiceDomOffset,
        voiceSlateOffset,
        autoDomOffset,
        autoSlateOffset,
        undoText,
        undoDomOffset,
        undoSlateOffset,
        redoText,
        redoDomOffset,
        redoSlateOffset,
        draftDomOffset,
        draftSlateOffset,
        unfocusedRange,
      },
    });
    document.body.dataset.complete = 'true';
    root.unmount();
  }

  run().catch((error) => {
    document.querySelector('#result')!.textContent = JSON.stringify({
      harness_error: { name: error.name, message: error.message, stack: String(error.stack) },
    });
    document.body.dataset.complete = 'true';
  });
`;

await writeFile(entryPath, fixtureSource);
await writeFile(
  htmlPath,
  '<!doctype html><html><body><div id="app"></div><pre id="result"></pre><script type="module" src="/fixture.js"></script></body></html>'
);

await build({
  entryPoints: [entryPath],
  bundle: true,
  outfile: bundlePath,
  platform: 'browser',
  format: 'esm',
  nodePaths: [dependencyRoot],
});

const server = createServer(async (request, response) => {
  const filePath = request.url === '/fixture.js' ? bundlePath : htmlPath;
  response.setHeader(
    'content-type',
    request.url === '/fixture.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8'
  );
  response.end(await readFile(filePath));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.equal(typeof address, 'object');

async function runInChromium({ label, userAgent }) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ userAgent });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.body?.dataset.complete === 'true', null, {
      timeout: 20_000,
    });
    const raw = await page.locator('#result').textContent();
    assert.ok(raw, `Missing receipt from Chromium (${label})`);
    const receipt = JSON.parse(raw);
    assert.deepEqual(pageErrors, [], `Unexpected pageerror (${label}): ${pageErrors.join('\n')}`);
    assert.equal(
      receipt.harness_error,
      undefined,
      `Harness error (${label}): ${JSON.stringify(receipt.harness_error)}`
    );
    await context.close();
    return receipt;
  } finally {
    await browser.close();
  }
}

try {
  // Run 1: Real Android Pixel UA (IS_ANDROID === true)
  const androidReceipt = await runInChromium({
    label: 'android',
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro XL) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
  });
  console.log('ANDROID_RECEIPT', JSON.stringify(androidReceipt, null, 2));

  assert.equal(androidReceipt.is_android, true, 'Android UA must trigger slate-dom IS_ANDROID=true');
  assert.equal(
    androidReceipt.refStability.inline_null_calls,
    10,
    'inline editableRef triggers callbackRef(null) on every render'
  );
  assert.equal(
    androidReceipt.refStability.memo_null_calls,
    0,
    'memoized editableRef triggers 0 callbackRef(null) teardowns'
  );

  // Before/After glide under 60ms re-render storm
  assert.ok(
    androidReceipt.beforeGlide.left_snap_backs > 0,
    'unpatched BEFORE must reproduce snap-backs under 60ms re-render storm'
  );
  assert.equal(androidReceipt.afterGlide.left_snap_backs, 0, 'AFTER left glide must have 0 snap-backs');
  assert.equal(androidReceipt.afterGlide.left_end_dom, 26, 'AFTER left glide 50 -> 26 (-24 chars)');
  assert.equal(androidReceipt.afterGlide.right_snap_backs, 0, 'AFTER right glide must have 0 snap-backs');
  assert.equal(androidReceipt.afterGlide.right_end_dom, 40, 'AFTER right glide 26 -> 40 (+14 chars)');
  assert.equal(androidReceipt.afterGlide.snap_event_count, 0, 'AFTER glide triggers 0 setBaseAndExtent snaps');
  assert.equal(
    androidReceipt.afterGlide.final_slate_offset,
    androidReceipt.afterGlide.final_dom_offset
  );

  // Silent layout adoption + followup selectionchange sync
  assert.equal(androidReceipt.silentAdoption.offsetAfterSilentLayout, 11);
  assert.ok(
    androidReceipt.silentAdoption.changesAfterFollowupSelectionChange >= 1,
    'onChange must still fire after silent layout adoption'
  );

  // IME composing & P598 pending-diff / pending-action / dirty-node-map guardrails
  assert.equal(androidReceipt.guards.guardComposing.range, null);
  assert.equal(androidReceipt.guards.guardComposing.adopt, false);
  assert.equal(androidReceipt.guards.guardComposing.sync, false);
  assert.equal(androidReceipt.guards.guardDirty.range, null);
  assert.equal(androidReceipt.guards.guardDirty.sync, false);
  assert.equal(androidReceipt.guards.guardPendingAction.range, null);
  assert.equal(androidReceipt.guards.guardPendingAction.sync, false);
  assert.equal(androidReceipt.guards.guardPendingDiffs.range, null);
  assert.equal(androidReceipt.guards.guardPendingDiffs.sync, false);
  assert.equal(androidReceipt.guards.afterGuardsClearedSync, true);
  assert.equal(androidReceipt.guards.afterGuardsOffset, 14);

  // Programmatic Transforms.select & content-mutation preservation
  assert.ok(androidReceipt.programmatic.sameOffsetReplaceText.startsWith('Aloha '));
  assert.equal(androidReceipt.programmatic.sameOffsetReplaceSlateOffset, 5);
  assert.equal(androidReceipt.programmatic.sameOffsetReplaceDomOffset, 5);
  assert.equal(androidReceipt.programmatic.voiceSlateOffset, 11);
  assert.equal(androidReceipt.programmatic.voiceDomOffset, 11);
  assert.equal(androidReceipt.programmatic.autoSlateOffset, 13);
  assert.equal(androidReceipt.programmatic.autoDomOffset, 13);
  assert.equal(
    androidReceipt.programmatic.undoDomOffset,
    androidReceipt.programmatic.undoSlateOffset
  );
  assert.equal(
    androidReceipt.programmatic.redoDomOffset,
    androidReceipt.programmatic.redoSlateOffset
  );
  assert.ok(androidReceipt.programmatic.redoText.includes('@skill'));
  assert.equal(androidReceipt.programmatic.draftSlateOffset, 'Restored draft text'.length);
  assert.equal(androidReceipt.programmatic.draftDomOffset, 'Restored draft text'.length);
  assert.equal(androidReceipt.programmatic.unfocusedRange, null);

  // Run 2: Desktop UA control (IS_ANDROID === false)
  const desktopReceipt = await runInChromium({
    label: 'desktop',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  });
  console.log('DESKTOP_RECEIPT', JSON.stringify(desktopReceipt, null, 2));
  assert.equal(desktopReceipt.is_android, false, 'Desktop UA must keep IS_ANDROID=false');
  assert.equal(desktopReceipt.desktop_noop.adopted, false);
  assert.equal(desktopReceipt.desktop_noop.synced, false);
  assert.equal(desktopReceipt.desktop_noop.slate_offset_unchanged, true);

  console.log('P857 Android Gboard cursor Chromium regression PASS');
} finally {
  server.close();
  await rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
