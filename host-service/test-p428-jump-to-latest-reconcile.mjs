// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// P428: exercise the shared at-bottom reconciliation in a real Chrome scroll fixture and verify that
// RoomTimeline wires every wake-up named by the accepted RCA to that one strict geometry decision.
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const roomTimelineSource = readFileSync(
  path.join(
    repoRoot,
    "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
  ),
  "utf8"
);
const contentFollowSource = readFileSync(
  path.join(
    repoRoot,
    "dev/client/web-chat/src/oysterun/OysterunContentBottomFollow.ts"
  ),
  "utf8"
);
const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

test("P428 RoomTimeline has one flag-only reconciler and all accepted wake-ups", () => {
  assert.equal(
    roomTimelineSource.match(/const reconcileAtBottom =/g)?.length,
    1
  );
  const reconcileStart = roomTimelineSource.indexOf(
    "const reconcileAtBottom ="
  );
  const reconcileEnd = roomTimelineSource.indexOf(
    "const lastScrollTopRef",
    reconcileStart
  );
  const reconcileBlock = roomTimelineSource.slice(reconcileStart, reconcileEnd);
  assert.ok(reconcileBlock.includes("window.requestAnimationFrame"));
  assert.ok(
    reconcileBlock.includes("!atBottomRef.current && readerAtBottomNow()")
  );
  assert.ok(reconcileBlock.includes("setAtBottom(true)"));
  assert.ok(
    !reconcileBlock.includes("scrollToBottom("),
    "reconciliation never scrolls"
  );

  assert.equal(
    roomTimelineSource.match(/setAtBottom\(false\);\s+reconcileAtBottom\(\);/g)
      ?.length,
    7,
    "every existing false writer schedules the shared reconciliation (P398 adds the two jumps to a message)"
  );
  assert.ok(
    roomTimelineSource.includes("scrollElement.scrollTop >= previousScrollTop")
  );
  assert.ok(
    roomTimelineSource.includes(
      "[eventsLength, liveTimelineLinked, rangeAtEnd, reconcileAtBottom, timeline.range]"
    )
  );
  assert.ok(
    roomTimelineSource.includes(
      "if (targetEntry?.isIntersecting && atLiveEndRef.current) {\n          reconcileAtBottom();"
    )
  );
  assert.ok(
    !roomTimelineSource.includes(
      "if (targetEntry?.isIntersecting && atLiveEndRef.current) {\n          setAtBottom(true);"
    )
  );
  assert.ok(
    roomTimelineSource.includes(
      "scrollToBottom(scrollElement);\n        }\n        reconcileAtBottom();"
    )
  );
  assert.ok(
    roomTimelineSource.includes(
      "if (scrollElement && atBottomRef.current) scrollToBottom(scrollElement);\n        reconcileAtBottom();"
    )
  );
  assert.ok(roomTimelineSource.includes("afterResize: reconcileAtBottom,"));
  assert.ok(contentFollowSource.includes("state.afterResize?.();"));
  assert.ok(roomTimelineSource.includes("oysterunScrollLeavesBottom({"));
  assert.ok(roomTimelineSource.includes("OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX"));
});

const fixture = `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  #scroll { width: 375px; height: 500px; overflow-y: auto; }
  #content { height: 2500px; position: relative; }
  #anchor { position: absolute; left: 0; right: 0; bottom: 0; height: 1px; }
  #pill { position: fixed; bottom: 16px; display: none; }
</style></head><body><div id="scroll"><div id="content"><div id="anchor"></div></div></div><button id="pill">Jump to Latest</button>
<script>
  const FOLLOW = 160;
  const scroll = document.getElementById('scroll');
  const content = document.getElementById('content');
  const pill = document.getElementById('pill');
  let atBottom = true;
  let liveTimelineLinked = true;
  let rangeAtEnd = true;
  let eventsLength = 50;
  let pendingLiveBottomTransaction = false;
  let previousScrollTop;
  let reconcileFrame;
  const transitions = [];
  const distance = () => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
  const paint = () => { pill.style.display = atBottom ? 'none' : 'block'; };
  const setAtBottom = (value) => {
    if (value !== atBottom) transitions.push({ value, distance: distance() });
    atBottom = value;
    paint();
  };
  const readerAtBottomNow = () => {
    if (atBottom && pendingLiveBottomTransaction) return true;
    if (!liveTimelineLinked || !rangeAtEnd) return false;
    return distance() <= FOLLOW;
  };
  const reconcileAtBottom = () => {
    if (reconcileFrame !== undefined) return;
    reconcileFrame = requestAnimationFrame(() => {
      reconcileFrame = undefined;
      if (!atBottom && readerAtBottomNow()) setAtBottom(true);
    });
  };
  const setAway = () => { setAtBottom(false); reconcileAtBottom(); };
  const onScroll = () => {
    const current = scroll.scrollTop;
    if (atBottom && previousScrollTop !== undefined && current < previousScrollTop && distance() > FOLLOW) {
      setAway();
    }
    if (previousScrollTop !== undefined && current >= previousScrollTop) reconcileAtBottom();
    previousScrollTop = current;
  };
  scroll.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp') scroll.scrollTop -= 40;
    if (event.key === 'End') scroll.scrollTop = scroll.scrollHeight;
  });
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const setDistance = async (value) => { scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight - value; await frame(); };
  const reset = async () => {
    liveTimelineLinked = true;
    rangeAtEnd = true;
    pendingLiveBottomTransaction = false;
    content.style.height = '2500px';
    scroll.scrollTop = scroll.scrollHeight;
    previousScrollTop = scroll.scrollTop;
    setAtBottom(true);
    transitions.length = 0;
    await frame();
  };
  const observerWake = (intersecting) => {
    if (!intersecting) setAway();
    if (intersecting && liveTimelineLinked && rangeAtEnd) reconcileAtBottom();
  };
  const liveRangeWake = () => reconcileAtBottom();
  const resizeWake = () => {
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    reconcileAtBottom();
  };
  const addLiveEvent = async (height = 120) => {
    const before = scroll.scrollTop;
    if (atBottom && distance() > FOLLOW) setAway();
    if (!atBottom) rangeAtEnd = false;
    content.style.height = (content.offsetHeight + height) + 'px';
    if (atBottom) {
      pendingLiveBottomTransaction = true;
      scroll.scrollTop = scroll.scrollHeight;
      pendingLiveBottomTransaction = false;
    }
    await frame();
    return { before, after: scroll.scrollTop };
  };
  const commitLiveEnd = async () => { rangeAtEnd = true; eventsLength += 1; liveRangeWake(); await frame(); };
  const goToPrompt = async ({ live, distanceFromBottom }) => {
    await setDistance(distanceFromBottom);
    liveTimelineLinked = live;
    rangeAtEnd = live;
    setAway();
    await frame();
  };
  const restoreReadingPosition = async (distanceFromBottom) => {
    await setDistance(distanceFromBottom);
    setAway();
    reconcileAtBottom();
    await frame();
  };
  const smoothUp = async () => {
    const values = [40, 90, 140, 170, 220, 300, 400];
    for (const value of values) {
      scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight - value;
      if (value === 220) await addLiveEvent(80);
      await frame();
    }
  };
  window.P428 = {
    reset, frame, setDistance, observerWake, liveRangeWake, resizeWake, addLiveEvent, commitLiveEnd,
    goToPrompt, restoreReadingPosition, smoothUp,
    setLive: async (value) => { liveTimelineLinked = value; liveRangeWake(); await frame(); },
    state: () => ({ atBottom, pill: pill.style.display !== 'none', distance: distance(), scrollTop: scroll.scrollTop, transitions: [...transitions] }),
  };
  reset();
</script></body></html>`;

const browser = await chromium.launch({
  headless: true,
  executablePath: existsSync(chromePath) ? chromePath : undefined,
});
test.after(() => browser.close());

const open = async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.setContent(fixture);
  await page.evaluate(() => window.P428.reset());
  return page;
};

for (const distanceFromBottom of [200, 300]) {
  test(`P428 A: returning from ${distanceFromBottom} px clears the pill`, async () => {
    const page = await open();
    await page.evaluate(
      (distance) => window.P428.setDistance(distance),
      distanceFromBottom
    );
    assert.deepEqual(
      await page.evaluate(() => window.P428.state().atBottom),
      false
    );
    await page.evaluate(() => window.P428.setDistance(0));
    const state = await page.evaluate(() => window.P428.state());
    assert.equal(state.atBottom, true);
    assert.equal(state.pill, false);
    await page.close();
  });
}

test("P428 keyboard: five ArrowUp presses then End clears the pill", async () => {
  const page = await open();
  await page.locator("#scroll").focus();
  for (let index = 0; index < 5; index += 1)
    await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => window.P428.state().atBottom === false);
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), false);
  await page.keyboard.press("End");
  await page.waitForFunction(() => window.P428.state().pill === false);
  assert.equal(await page.evaluate(() => window.P428.state().pill), false);
  await page.close();
});

test("P428 Go To Prompt: a near live target reconciles; an older page remains away", async () => {
  const page = await open();
  await page.evaluate(() =>
    window.P428.goToPrompt({ live: true, distanceFromBottom: 120 })
  );
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), true);
  await page.evaluate(() => window.P428.reset());
  await page.evaluate(() =>
    window.P428.goToPrompt({ live: false, distanceFromBottom: 0 })
  );
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), false);
  await page.close();
});

test("P428 B: an early intersect wake is recovered by the later live-range commit", async () => {
  const page = await open();
  await page.evaluate(() => window.P428.setDistance(800));
  await page.evaluate(() => window.P428.addLiveEvent());
  await page.evaluate(() => window.P428.setDistance(0));
  await page.evaluate(() => {
    window.P428.observerWake(true);
  });
  await page.evaluate(() => window.P428.frame());
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), false);
  await page.evaluate(() => window.P428.commitLiveEnd());
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), true);
  await page.close();
});

for (const distanceFromBottom of [170, 1500]) {
  test(`P428 reader protection: a live event does not move a reader ${distanceFromBottom} px up`, async () => {
    const page = await open();
    await page.evaluate(
      (distance) => window.P428.setDistance(distance),
      distanceFromBottom
    );
    const before = await page.evaluate(() => window.P428.state().scrollTop);
    await page.evaluate(() => window.P428.addLiveEvent());
    const state = await page.evaluate(() => window.P428.state());
    assert.equal(state.atBottom, false);
    assert.equal(state.pill, true);
    assert.equal(state.scrollTop, before);
    await page.close();
  });
}

test("P428 an upward smooth-scroll path never restores true or follows a live event", async () => {
  const page = await open();
  await page.evaluate(() => window.P428.smoothUp());
  const state = await page.evaluate(() => window.P428.state());
  const firstFalse = state.transitions.findIndex(
    (entry) => entry.value === false
  );
  assert.ok(firstFalse >= 0);
  assert.ok(
    state.transitions
      .slice(firstFalse + 1)
      .every((entry) => entry.value === false)
  );
  assert.equal(state.atBottom, false);
  assert.ok(state.distance >= 400);
  await page.close();
});

test("P428 a detached timeline stays away at distance zero and reconciles after relink", async () => {
  const page = await open();
  await page.evaluate(() =>
    window.P428.goToPrompt({ live: false, distanceFromBottom: 0 })
  );
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), false);
  await page.evaluate(() => window.P428.setLive(true));
  await page.evaluate(() => window.P428.commitLiveEnd());
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), true);
  await page.close();
});

test("P428 reading restore uses the same 160 px geometry", async () => {
  const page = await open();
  await page.evaluate(() => window.P428.restoreReadingPosition(170));
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), false);
  await page.evaluate(() => window.P428.reset());
  await page.evaluate(() => window.P428.restoreReadingPosition(160));
  assert.equal(await page.evaluate(() => window.P428.state().atBottom), true);
  await page.close();
});
