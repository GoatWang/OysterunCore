import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(
  new URL("../dev/client/web-chat/src/app/features/room/RoomInput.tsx", import.meta.url),
  "utf8",
);
const renderer = await readFile(
  new URL("../dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx", import.meta.url),
  "utf8",
);
const timeline = await readFile(
  new URL("../dev/client/web-chat/src/app/features/room/RoomTimeline.tsx", import.meta.url),
  "utf8",
);
const terminalCardStyle = await readFile(
  new URL("../dev/client/web-chat/src/oysterun/OysterunTerminalCardStyle.ts", import.meta.url),
  "utf8",
);
const optimistic = await import(
  new URL("../dev/client/web-chat/src/oysterun/OysterunTerminalOptimistic.mjs", import.meta.url)
);

// Owner 2026-11-08: no full-width optimistic row above the composer; the running indicator is
// the real timeline card. The optimistic entry still tracks the request for its error notice.
test("single-bang commands track the request but draw no optimistic row", () => {
  const begin = source.indexOf(
    "beginOysterunOptimisticTerminal({ requestId, roomId, command: terminalCommand })",
  );
  const request = source.indexOf("runOysterunHostTerminalCommand({", begin);
  assert.ok(begin >= 0 && request > begin);
  assert.doesNotMatch(timeline, /data-oysterun-terminal-command-feedback/);
  assert.doesNotMatch(timeline, /Terminal Command Started/);
  assert.doesNotMatch(timeline, /getOysterunOptimisticTerminalEntries|subscribeOysterunOptimisticTerminal/);
  assert.match(renderer, /const toolBoxStyle = oysterunTerminalCardStyle/);
  assert.match(renderer, /\.\.\.oysterunTerminalCodeStyle/);
  assert.match(terminalCardStyle, /border: '1px solid rgba\(148, 163, 184, 0\.35\)'/);
});

test("a failed request restores only an otherwise empty composer and uses the existing shell notice", () => {
  assert.match(source, /const restoredToDraft = isLatestRequest && sameComposer && !composerHasNewText;[\s\S]*if \(restoredToDraft\) \{/);
  assert.match(source, /Transforms\.insertText\(editor, submittedCommand/);
  assert.match(source, /Your newer draft was kept\./);
  assert.match(source, /Couldn't run that command/);
  assert.match(source, /Couldn't run "\$\{terminalCommand\}"/);
  assert.match(source, /composerLifecycleRef\.current\.active && getOysterunMatrixRoomId\(\) === roomId/);
  assert.match(source, /showOysterunShellNotice\(message, \{[\s\S]*error: true,[\s\S]*dedupeKey: `terminal-command-error:\$\{roomId\}`/);
  assert.match(source, /resolveOysterunShellNotice\(`terminal-command-error:\$\{roomId\}`\)/);
  assert.match(source, /terminalErrorRestoreTextRef\.current === composerText/);
  assert.match(source, /terminalErrorRestoreTextRef\.current = undefined;[\s\S]*resolveOysterunShellNotice\(`terminal-command-error:\$\{roomId\}`\)/);
  assert.doesNotMatch(timeline, /Terminal Command Error/);
  assert.doesNotMatch(timeline, /entry\.message/);
});

test("HTTP success keeps feedback until matching Matrix truth syncs", () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "r1", roomId: "room", command: "sleep 20" });
  optimistic.acceptOysterunOptimisticTerminal("r1", { roomId: "room", execId: "exec-1" }, 1000);
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room").length, 1);
  assert.equal(optimistic.acknowledgeOysterunOptimisticTerminal("room", "exec-1"), true);
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room").length, 0);
  assert.match(source, /acceptOysterunOptimisticTerminal\([\s\S]*?requestId,[\s\S]*?execId: response\.terminal_exec_id/);
  assert.match(renderer, /semanticType === 'terminal\.command\.started'.*<Spinner/s);
  // Verifier 2026-11-08: the started card is never hidden for an optimistic entry.
  assert.doesNotMatch(renderer, /optimisticEntry/);
  assert.match(renderer, /if \(isOysterunTerminalCardHidden\(\{ semanticType, resultVisible \}\)\) return null;/);
  assert.match(renderer, /watchOysterunOptimisticTerminalAck\(roomId, payload\.terminal_exec_id\)/);
  assert.match(renderer, /OYSTERUN_TERMINAL_RESULT_VISIBLE_EVENT/);
  assert.match(renderer, /data-oysterun-terminal-semantic-type="terminal\.command\.result"/);
});

test("a real card mounted before HTTP success rechecks when the exec identity arrives", () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "late-http", roomId: "room", command: "sleep 20" });

  // The semantic card is already mounted, but cannot correlate until the response supplies its exec ID.
  const unsubscribe = optimistic.watchOysterunOptimisticTerminalAck("room", "exec-late-http");
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room").length, 1);

  optimistic.acceptOysterunOptimisticTerminal(
    "late-http",
    { roomId: "room", execId: "exec-late-http" },
    1000,
  );
  assert.equal(
    optimistic.getOysterunOptimisticTerminalEntries("room").length,
    0,
    "acceptance must reach the already-mounted semantic card",
  );
  unsubscribe();
  optimistic.resetOysterunOptimisticTerminalForTests();
});

test("a started card stays visible while its optimistic entry exists, until the result shows", () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "held", roomId: "room", command: "sleep 2" });
  optimistic.acceptOysterunOptimisticTerminal("held", { roomId: "room", execId: "exec-held" }, 1000);
  assert.ok(optimistic.findOysterunOptimisticTerminal("room", "exec-held"));
  assert.equal(optimistic.isOysterunTerminalCardHidden({ semanticType: "terminal.command.started", resultVisible: false }), false);
  assert.equal(optimistic.isOysterunTerminalCardHidden({ semanticType: "terminal.command.started", resultVisible: true }), true);
  assert.equal(optimistic.isOysterunTerminalCardHidden({ semanticType: "terminal.command.result", resultVisible: true }), false);
  const unsubscribe = optimistic.watchOysterunOptimisticTerminalAck("room", "exec-held");
  assert.equal(optimistic.findOysterunOptimisticTerminal("room", "exec-held"), undefined, "mounting the card acknowledges");
  unsubscribe();
  optimistic.resetOysterunOptimisticTerminalForTests();
});

test("missing Matrix sync ends the spinner and reports through the caller", async () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "r2", roomId: "room", command: "slow" });
  let message;
  optimistic.acceptOysterunOptimisticTerminal(
    "r2",
    { roomId: "room", execId: "exec-2" },
    5,
    (next) => { message = next; },
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room").length, 0);
  assert.match(message, /did not sync/);
  optimistic.resetOysterunOptimisticTerminalForTests();
});

test("Matrix acknowledgement requires the exact room and exec identity", () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "r3", roomId: "room-a", command: "pwd" });
  optimistic.beginOysterunOptimisticTerminal({ requestId: "r4", roomId: "room-a", command: "pwd" });
  optimistic.beginOysterunOptimisticTerminal({ requestId: "r5", roomId: "room-b", command: "pwd" });
  optimistic.acceptOysterunOptimisticTerminal("r3", { roomId: "room-a", execId: "exec-old" }, 1000);
  optimistic.acceptOysterunOptimisticTerminal("r4", { roomId: "room-a", execId: "exec-new" }, 1000);
  optimistic.acceptOysterunOptimisticTerminal("r5", { roomId: "room-b", execId: "exec-old" }, 1000);

  assert.equal(optimistic.acknowledgeOysterunOptimisticTerminal("room-a", "history-exec"), false);
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room-a").length, 2);
  assert.equal(optimistic.acknowledgeOysterunOptimisticTerminal("room-a", "exec-old"), true);
  assert.deepEqual(
    optimistic.getOysterunOptimisticTerminalEntries("room-a").map((entry) => entry.requestId),
    ["r4"],
  );
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room-b").length, 1);
  optimistic.resetOysterunOptimisticTerminalForTests();
});

test("the next send clears a retained terminal error", () => {
  optimistic.resetOysterunOptimisticTerminalForTests();
  optimistic.beginOysterunOptimisticTerminal({ requestId: "failed", roomId: "room", command: "false" });
  optimistic.failOysterunOptimisticTerminal("failed", "failed and restored");
  assert.equal(optimistic.getOysterunOptimisticTerminalEntries("room").length, 0);
  optimistic.beginOysterunOptimisticTerminal({ requestId: "next", roomId: "room", command: "pwd" });
  assert.deepEqual(
    optimistic.getOysterunOptimisticTerminalEntries("room").map((entry) => entry.requestId),
    ["next"],
  );
  assert.match(source, /if \(plainText === ''\) return false;[\s\S]*resolveOysterunShellNotice\(`terminal-command-error:\$\{roomId\}`\)/);
  optimistic.resetOysterunOptimisticTerminalForTests();
});

test("a started row whose result is in the timeline is left out entirely", () => {
  const started = { semantic_type: "terminal.command.started", terminal_exec_id: "exec-a" };
  const result = { semantic_type: "terminal.command.result", terminal_exec_id: "exec-a" };
  const running = { semantic_type: "terminal.command.started", terminal_exec_id: "exec-b" };
  const finished = optimistic.collectOysterunReplacedTerminalStarts([started, undefined, result, running]);
  assert.equal(optimistic.isOysterunReplacedTerminalStart(started, finished), true);
  assert.equal(optimistic.isOysterunReplacedTerminalStart(running, finished), false, "a running command keeps its row");
  assert.equal(optimistic.isOysterunReplacedTerminalStart(result, finished), false, "the result row always shows");
  assert.equal(optimistic.isOysterunReplacedTerminalStart(undefined, finished), false);
  // The timeline applies it before rendering the row, so neither avatar nor menu remain.
  assert.match(timeline, /isOysterunReplacedTerminalStart\(\s*getOysterunEventSemanticPayload\(mEvent\),\s*oysterunFinishedTerminalExecIds/);
});

test("a message starting with ![ is Markdown, never a terminal command", async () => {
  const bang = await import(
    new URL("../dev/client/web-chat/src/oysterun/OysterunBangCommand.mjs", import.meta.url)
  );
  const { telegramBridgeTestHooks } = await import("./telegram-bridge.mjs");
  const cases = [
    // [composer text after trim, terminal command or undefined, interrupt]
    ["![alt](/dev/fs/root/photo.png)", undefined, false],
    ["![", undefined, false],
    ["![alt]", undefined, false],
    ["!ls", "ls", false],
    ["!  ls -la", "ls -la", false],
    ["![ -f x ]", undefined, false],
    ["! [ -f x ] && echo yes", "[ -f x ] && echo yes", false],
    ["!!", undefined, true],
    ["!!stop", undefined, true],
    ["!![alt](x)", undefined, true],
    ["!", undefined, false],
    ["hello ![alt](x)", undefined, false],
  ];
  for (const [text, command, interrupt] of cases) {
    assert.equal(bang.getOysterunSingleBangTerminalCommand(text), command, text);
    assert.equal(bang.isOysterunBangBangInterruptCommand(text), interrupt, text);
  }
  const classify = telegramBridgeTestHooks.classifyTelegramInput;
  assert.deepEqual(classify("  ![alt](x)"), { kind: "chat", text: "![alt](x)" });
  assert.deepEqual(classify("!["), { kind: "chat", text: "![" });
  assert.deepEqual(classify("!ls"), { kind: "terminal_command", text: "ls" });
  assert.deepEqual(classify("!! stop"), { kind: "interrupt_then_chat", text: "stop" });
  // The composer uses the shared rule, so a leading ![ never reaches the terminal route.
  assert.match(source, /from '..\/..\/..\/oysterun\/OysterunBangCommand\.mjs'/);
  assert.doesNotMatch(source, /function getOysterunSingleBangTerminalCommand/);
});
