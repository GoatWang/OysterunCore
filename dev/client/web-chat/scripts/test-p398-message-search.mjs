// P398 part C: the Message Search page across all Sessions (final draft
// p398-final-draft-20261028 sections 1, 2 and 4; Owner Q9 A, Q11 A).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(relative) {
  const file = path.join(src, relative);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    Date,
    URLSearchParams,
    Map,
    Number,
    RangeError,
    Error,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    window: { setTimeout, clearTimeout },
    encodeURIComponent,
    decodeURIComponent,
  });
  return module.exports;
}

const state = load('oysterun/surfaces/search/messageSearchState.ts');
const paths = load('oysterun/messageSearchPaths.ts');
const backgroundSearch = load('oysterun/surfaces/search/backgroundMessageSearch.ts');

test('Managed slow search polls short requests until a result after the 12 second request window', async () => {
  let elapsed = 0;
  let reads = 0;
  const result = await backgroundSearch.collectBackgroundSearch({
    initial: { contract: 'oysterun.background_message_search.v1', job_id: 'job-1', state: 'running', poll_after_ms: 5_000 },
    wait: async (delay) => { elapsed += delay; },
    read: async () => {
      reads += 1;
      return reads < 4
        ? { contract: 'oysterun.background_message_search.v1', job_id: 'job-1', state: 'running', poll_after_ms: 5_000 }
        : { contract: 'oysterun.background_message_search.v1', job_id: 'job-1', state: 'complete', result: { groups: [7] } };
    },
    cancel: () => assert.fail('completed search must not cancel'),
  });
  assert.equal(elapsed, 20_000);
  assert.deepEqual(plain(result), { groups: [7] });
});

test('leaving the page cancels the Host job and clears the background state', async () => {
  const controller = new AbortController();
  const cancelled = [];
  const states = [];
  const pending = backgroundSearch.collectBackgroundSearch({
    initial: { contract: 'oysterun.background_message_search.v1', job_id: 'job-2', state: 'running' },
    signal: controller.signal,
    wait: (_delay, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true })),
    read: async () => assert.fail('an aborted wait must not poll again'),
    cancel: (jobId) => cancelled.push(jobId),
    onBackground: (active) => states.push(active),
  });
  controller.abort();
  await assert.rejects(pending, /stopped/);
  assert.deepEqual(cancelled, ['job-2']);
  assert.deepEqual(states, [true, false]);
});

test('date filters start in the device time zone', () => {
  const now = new Date(2026, 10, 1, 15, 30);
  const today = new Date(2026, 10, 1).getTime();
  assert.equal(state.searchSinceMs('', now), null);
  assert.equal(state.searchSinceMs('today', now), today);
  assert.equal(state.searchSinceMs('7d', now), today - 6 * 86_400_000);
  assert.equal(state.searchSinceMs('30d', now), today - 29 * 86_400_000);
  assert.equal(state.searchSinceMs('12m', now), new Date(2025, 10, 1).getTime());
  assert.throws(() => state.searchSinceMs('yesterday', now), RangeError);
  assert.deepEqual(plain(state.SEARCH_DATE_OPTIONS.map(([, label]) => label)), [
    'Any time',
    'Today',
    'Last 7 days',
    'Last 30 days',
    'Last 12 months',
  ]);
  assert.deepEqual(plain(state.SEARCH_SENDER_OPTIONS.map(([, label]) => label)), [
    'Anyone',
    'Only my messages',
    'Only agent replies',
  ]);
  assert.deepEqual(plain(state.SEARCH_PROVIDER_OPTIONS.map(([, label]) => label)), [
    'All providers',
    'Claude',
    'Codex',
    'Grok',
    'Antigravity',
    'OpenCode',
  ]);
});

test('stopped groups say when they stopped, or when they were last active', () => {
  const at = new Date(2026, 9, 28, 9, 47).getTime();
  assert.equal(state.stoppedLabel({ running: true }), null);
  assert.equal(state.stoppedLabel({ running: false, stopped_at_ms: at }), 'Stopped Oct 28, 9:47 AM');
  assert.equal(state.stoppedLabel({ running: false, last_active_at_ms: at }), 'Last active Oct 28, 9:47 AM');
  assert.equal(state.folderLabel('/Users/x/agents/oysterun-web/'), 'oysterun-web');
  assert.equal(state.folderLabel(null), 'No folder');
});

test('expanded "remaining" sections survive in the URL for Back (Owner Q9 A)', () => {
  const expanded = new Map([
    ['a:b', 2],
    ['c', 1],
  ]);
  const text = state.formatExpanded(expanded);
  assert.deepEqual([...state.parseExpanded(text).entries()], [...expanded.entries()]);
  assert.equal(state.parseExpanded('x:0,y:abc,:3').size, 0);
});

test('search addresses: one Session from its Chat, All Sessions from the magnifiers (Owner Q11 A)', () => {
  assert.equal(
    paths.buildOysterunMessageSearchPath({ scope: 'session', sessionId: 's 1' }),
    '/home/search/?session_id=s+1&scope=session'
  );
  assert.equal(
    paths.buildOysterunMessageSearchPath({ scope: 'all', sessionId: 's1' }),
    '/home/search/?session_id=s1&scope=all&entry=all'
  );
  assert.equal(paths.buildOysterunMessageSearchPath({ scope: 'all' }), '/home/search/?scope=all&entry=all');
  assert.throws(() => paths.buildOysterunMessageSearchPath({ scope: 'session' }));
  assert.equal(paths.isOysterunMessageSearchPath('/home/search/'), true);
  assert.equal(paths.isOysterunMessageSearchPath('/home/search'), true);
  assert.equal(paths.isOysterunMessageSearchPath('/home/'), false);
});

test('the page: scope chips, filter row, empty texts, no-results line, Host search API', () => {
  const page = read('oysterun/surfaces/search/OysterunMessageSearch.tsx');
  for (const text of [
    "'Search all Sessions'",
    "'Search messages, tool calls and file names in every running and stopped Session on this Host.'",
    "'Search messages, tool calls and file names in this Session.'",
    '`Show the remaining ${remaining} in this Session`',
    "' in all Sessions'",
    '/sessions/messages/search?',
  ]) {
    assert.ok(page.includes(text), text);
  }
  assert.doesNotMatch(page, /Find helpful messages in your community/);
  // Folder menu off without a search text; a chosen folder stays chosen (Q11 A).
  assert.match(page, /label="Folder"[\s\S]*?disabled=\{!term\}/);
  assert.match(page, /a chosen folder without results stays chosen/);
  // Only the current-Session scope shows date and sender only.
  assert.match(page, /\{scope === 'all' && \(\s*<>\s*<FilterButton\s+label="Folder"/);
  // Expanding rewrites history in place; other changes push (Back restores).
  assert.match(page, /params\.set\('expanded', formatExpanded\(next\)\);\s*\}, true\)/);
  // Other Sessions' media is never loaded automatically.
  assert.match(page, /mediaAutoLoad=\{false\}/);
  // No sort control: not in the final draft and it did nothing (review 5).
  assert.doesNotMatch(page, /OrderButton|searchParams\.get\('order'\)/);
  // "Show the remaining N" pages belong to the group's own cursor and count (review 6).
  assert.match(page, /queryKey: \[[\s\S]*?'oysterun-search-remaining',[\s\S]*?group\.session_id,[\s\S]*?group\.next_cursor,[\s\S]*?group\.hit_count,[\s\S]*?query,[\s\S]*?\]/);
});

test('index progress remains visible when search times out and clears the stale failure at ready', () => {
  const page = read('oysterun/surfaces/search/OysterunMessageSearch.tsx');
  assert.match(page, /'\/sessions\/messages\/search-index-status'/);
  assert.match(
    page,
    /refetchInterval: \(query\) =>\s*query\.state\.data\?\.state === 'building' \? SEARCH_INDEX_STATUS_POLL_MS : false/
  );
  assert.match(
    page,
    /\{indexStatus\.data\?\.state === 'building' && \([\s\S]*?<Spinner variant="Secondary" size="200" \/>[\s\S]*?Search index is being built\. Searches may be slower until it is ready\./
  );
  assert.doesNotMatch(
    page,
    /allSearch\.data\?\.pages\[0\]\?\.search_index[\s\S]*?data-oysterun-search-index-building/
  );
  assert.match(page, /dedupeKey: SEARCH_FAILURE_NOTICE_KEY/);
  assert.match(
    page,
    /indexStatus\.data\?\.state === 'ready'[\s\S]*?resolveOysterunShellNotice\(SEARCH_FAILURE_NOTICE_KEY\)/
  );
});

test('direct Message Search keeps the Oysterun route theme while ordinary Cinny routes keep their active theme', () => {
  const manager = read('app/pages/ThemeManager.tsx');
  assert.match(manager, /const \{ pathname \} = useLocation\(\);/);
  assert.match(manager, /isOysterunMessageSearchPath\(pathname\)/);
  assert.match(
    manager,
    /!hasOysterunHostSessionRoute\(\) &&\s*!isOysterunMessageSearchPath\(pathname\)[\s\S]*?return activeTheme;/
  );
  assert.match(manager, /getOysterunRouteCTheme\(activeTheme, chatTheme, pathname\)/);
  assert.match(manager, /return OysterunTheme;/);
});

test('building and background-search work show the shared animated spinner only while active', () => {
  const page = read('oysterun/surfaces/search/OysterunMessageSearch.tsx');
  assert.match(
    page,
    /indexStatus\.data\?\.state === 'building'[\s\S]*?data-oysterun-search-index-building="true"[\s\S]*?<Spinner variant="Secondary" size="200" \/>/
  );
  assert.match(
    page,
    /backgroundSearchKey && \([\s\S]*?data-oysterun-background-search="true"[\s\S]*?<Spinner variant="Secondary" size="200" \/>/
  );
});

test('entry points and direct opening', () => {
  const header = read('app/features/room/RoomViewHeader.tsx');
  assert.match(header, /buildOysterunMessageSearchPath\(\{ scope: 'session', sessionId: oysterunSearchSessionId \}\)/);
  // P421: the sidebar block's first tile replaces the Sessions page and
  // Switch Session magnifiers.
  const block = read('oysterun/OysterunSidebarFunctionBlock.tsx');
  assert.match(block, /buildOysterunMessageSearchPath\(\{ scope: 'all', sessionId: currentSessionId \}\)/);
  assert.doesNotMatch(read('oysterun/OysterunSessionSwitcher.tsx'), /aria-label="Search all Sessions"/);
  const router = read('app/pages/Router.tsx');
  assert.match(router, /element=\{routeCChatShell \? <OysterunMessageSearchPage \/> : <HomeSearch \/>\}/);
  assert.match(router, /isOysterunMessageSearchPath\(window\.location\.pathname\)/);
  const server = fs.readFileSync(path.resolve(here, '../../../../host-service/server.mjs'), 'utf8');
  assert.match(server, /path === "\/home\/search" \|\| path === "\/home\/search\/"/);
});

test('header icons keep equal half gaps (Owner: 1/2)', () => {
  const css = fs.readFileSync(path.resolve(here, '../../web/src/styles.css'), 'utf8');
  for (const rule of [
    '.sessions-topbar-icons{display:flex;align-items:center;gap:0}',
    'place-items:center end;padding:0 8px 0 0',
    '.sessions-topbar-icons .usage-refresh{width:36px}',
    '.sessions-topbar-icons .sessions-compose-button{margin-left:1px}',
    '.sessions-topbar-icons .sessions-search-button{padding-right:6.5px}',
    '.sessions-topbar-icons .usage-refresh{width:33px}',
  ]) {
    assert.ok(css.includes(rule), rule);
  }
  // P469 replaced the Switch Session panel's 8px spacing with the Sessions page
  // sizes; the component and visual suites own that contract.
});
