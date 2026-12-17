import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

// P811 unit tests:
// 1. roomFilePicker.ts: first pick() missing change/cancel does not wedge second pick();
//    second pick() cleans up the stale <input>, mounts a fresh <input type="file"> on
//    document.body, clicks it, and delivers selected files to accept(files); P712 cross-room
//    ownership protection still holds.
// 2. RoomInput.tsx: handleFiles guard logs a diagnostic warning and shows a plain-English
//    P449 OysterunNotice instead of silently dropping files (normal sendable state triggers none).
// 3. UploadCardRenderer.tsx: PreviewVideo renders src="${fileUrl}#t=0.001" with
//    preload="metadata", playsInline, and muted (while PreviewImage keeps plain src={fileUrl}).

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://p811.test/app',
  pretendToBeVisual: true,
});
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;

const { createRoomFilePicker } = await import('../src/app/features/room/roomFilePicker');

let cases = 0;
const failures: string[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
  cases += 1;
  try {
    await fn();
    console.log(`ok ${cases} - ${name}`);
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    console.error(`not ok ${cases} - ${name}\n`, err);
  }
}

await check('P811 #1: second pick() cleans stale wedged <input>, mounts fresh one, and delivers files', () => {
  const accepted: File[][] = [];
  const clicked: HTMLInputElement[] = [];
  const origClick = dom.window.HTMLInputElement.prototype.click;
  dom.window.HTMLInputElement.prototype.click = function clickSpy(this: HTMLInputElement) {
    clicked.push(this);
  };
  try {
    const picker = createRoomFilePicker((files) => accepted.push(files));
    assert.equal(document.querySelectorAll('input[type=file]').length, 0);

    // First pick() opens chooser, then iOS drops both change and cancel events.
    picker.pick();
    const firstInput = document.querySelector<HTMLInputElement>('input[type=file]')!;
    assert.ok(firstInput, 'first pick() mounts an input on document.body');
    assert.equal(firstInput.parentElement, document.body);
    assert.equal(clicked.length, 1);
    assert.equal(clicked[0], firstInput);

    // Second pick() must remove the stale first input and mount a brand-new input.
    picker.pick();
    const inputsAfterSecondPick = document.querySelectorAll<HTMLInputElement>('input[type=file]');
    assert.equal(inputsAfterSecondPick.length, 1, 'stale unfinished input is cleaned up');
    const secondInput = inputsAfterSecondPick[0];
    assert.notEqual(secondInput, firstInput, 'second pick() creates a brand-new <input>');
    assert.equal(firstInput.isConnected, false, 'stale first input is detached from DOM');
    assert.equal(secondInput.isConnected, true);
    assert.equal(clicked.length, 2);
    assert.equal(clicked[1], secondInput);

    // Even if the abandoned first input somehow fires change later, it must be ignored.
    Object.defineProperty(firstInput, 'files', {
      value: [new dom.window.File(['stale'], 'stale.jpg', { type: 'image/jpeg' })],
    });
    firstInput.dispatchEvent(new dom.window.Event('change'));
    assert.equal(accepted.length, 0, 'abandoned input must not deliver stale files');

    // Second input's change event delivers files cleanly and removes itself.
    const freshFile = new dom.window.File(['video'], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(secondInput, 'files', { value: [freshFile] });
    secondInput.dispatchEvent(new dom.window.Event('change'));
    assert.equal(secondInput.isConnected, false, 'completed input removes itself from DOM');
    assert.equal(accepted.length, 1);
    assert.deepEqual(
      accepted[0].map((f) => f.name),
      ['clip.mp4']
    );

    picker.dispose();
    assert.equal(document.querySelectorAll('input[type=file]').length, 0);
  } finally {
    dom.window.HTMLInputElement.prototype.click = origClick;
  }
});

await check('P811 #1 + P712: cross-room ownership protection stays intact when composer unmounts mid-pick', () => {
  const roomA: string[] = [];
  const roomB: string[] = [];
  const pickerA = createRoomFilePicker((files) => roomA.push(...files.map((f) => f.name)));
  pickerA.pick();
  const inputA = document.querySelector<HTMLInputElement>('input[type=file]')!;
  pickerA.dispose();

  const pickerB = createRoomFilePicker((files) => roomB.push(...files.map((f) => f.name)));
  assert.equal(inputA.isConnected, true, 'open chooser from Room A stays attached after unmount');

  Object.defineProperty(inputA, 'files', {
    value: [new dom.window.File(['a'], 'from-room-a.png', { type: 'image/png' })],
  });
  inputA.dispatchEvent(new dom.window.Event('change'));
  assert.equal(inputA.isConnected, false);
  assert.deepEqual(roomA, ['from-room-a.png']);
  assert.deepEqual(roomB, []);

  pickerB.dispose();
  assert.equal(document.querySelectorAll('input[type=file]').length, 0);
});

await check('P811 #2: RoomInput handleFiles guard logs diagnostic and shows P449 notice (silent in normal state)', () => {
  const source = readFileSync(
    new URL('../src/app/features/room/RoomInput.tsx', import.meta.url),
    'utf8'
  );
  const ast = ts.createSourceFile(
    'RoomInput.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  let handleFilesArrow: ts.ArrowFunction | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'handleFiles' &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isArrowFunction(node.initializer.arguments[0])
    ) {
      handleFilesArrow = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(handleFilesArrow, 'handleFiles callback found in RoomInput.tsx');
  const compiled = ts
    .transpileModule(`(${handleFilesArrow.getText(ast)})`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/;\s*$/, '');

  function runHandleFiles({
    running = true,
    readOnly = false,
    tombstone = false,
    maySend = true,
  }: {
    running?: boolean;
    readOnly?: boolean;
    tombstone?: boolean;
    maySend?: boolean;
  }) {
    const warnings: unknown[][] = [];
    const notices: Array<{ message: string; options: unknown }> = [];
    const selected: unknown[] = [];
    const startedUploads: unknown[] = [];
    const ctx = vm.createContext({
      draftSessionId: 'sess-1',
      roomId: '!room:oysterun.local',
      EventType: { RoomTombstone: 'm.room.tombstone' },
      getOysterunSessionDataSnapshot: () => ({
        session_rows: [{ session_id: 'sess-1', running }],
      }),
      getOysterunMatrixRoomId: () => '!room:oysterun.local',
      isOysterunCurrentChatReadOnly: () => readOnly,
      room: {
        currentState: {
          getStateEvents: () => (tombstone ? { id: 'tomb' } : null),
          maySendMessage: () => maySend,
        },
      },
      mx: { getSafeUserId: () => '@owner:oysterun.local' },
      console: { warn: (...args: unknown[]) => warnings.push(args) },
      showOysterunShellNotice: (message: string, options: unknown) =>
        notices.push({ message, options }),
      setMediaUploadNotice: () => {},
      setUploadBoard: () => {},
      safeFile: (f: unknown) => f,
      setSelectedFiles: (v: unknown) => selected.push(v),
      routeCDraftUploads: { start: (...args: unknown[]) => startedUploads.push(args) },
      createRouteCDraftTransfer: () => ({}),
    });
    const fn = vm.runInContext(compiled, ctx) as (files: unknown[]) => void;
    fn([{ name: 'photo.png' }]);
    return { warnings, notices, selected, startedUploads };
  }

  // Normal sendable state: stages files, zero warnings, zero notices.
  const ok = runHandleFiles({});
  assert.equal(ok.warnings.length, 0);
  assert.equal(ok.notices.length, 0);
  assert.equal(ok.selected.length, 1);
  assert.equal(ok.startedUploads.length, 1);

  // Stopped session guard: warns + shows P449 error notice, does not stage.
  const stopped = runHandleFiles({ running: false });
  assert.equal(stopped.warnings.length, 1);
  assert.equal(stopped.notices.length, 1);
  assert.equal(stopped.notices[0].message, "Can't attach files while this Session is stopped.");
  assert.equal((stopped.notices[0].options as { error?: boolean })?.error, true);
  assert.equal(stopped.selected.length, 0);

  // Read-only / permission guard: warns + shows P449 error notice, does not stage.
  const ro = runHandleFiles({ readOnly: true });
  assert.equal(ro.warnings.length, 1);
  assert.equal(ro.notices.length, 1);
  assert.equal(ro.notices[0].message, "Can't attach files to this chat right now.");
  assert.equal((ro.notices[0].options as { error?: boolean })?.error, true);
  assert.equal(ro.selected.length, 0);
});

await check('P811 #3: PreviewVideo uses #t=0.001, preload="metadata", playsInline, muted (PreviewImage unchanged)', () => {
  const source = readFileSync(
    new URL('../src/app/components/upload-card/UploadCardRenderer.tsx', import.meta.url),
    'utf8'
  );
  const videoStart = source.indexOf('function PreviewVideo(');
  const videoEnd = source.indexOf('function MediaPreview(');
  assert.ok(videoStart > 0 && videoEnd > videoStart);
  const videoBlock = source.slice(videoStart, videoEnd);
  assert.match(videoBlock, /src=\{fileUrl \? `\$\{fileUrl\}#t=0\.001` : undefined\}/);
  assert.match(videoBlock, /preload="metadata"/);
  assert.match(videoBlock, /\bplaysInline\b/);
  assert.match(videoBlock, /\bmuted\b/);

  const imageStart = source.indexOf('function PreviewImage(');
  const imageBlock = source.slice(imageStart, videoStart);
  assert.match(imageBlock, /src=\{fileUrl\}/);
  assert.doesNotMatch(imageBlock, /#t=0\.001/);
  assert.doesNotMatch(imageBlock, /preload="metadata"/);
});

dom.window.close();
console.log(`# cases ${cases}`);
console.log(`# fail ${failures.length}`);
if (failures.length > 0) process.exit(1);
console.log('PASS P811 iOS upload picker & video preview');
process.exit(0);
