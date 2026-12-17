// Owner walk 2026-11-04 (cases 4 and 11): Message Search opened from Sessions was
// grey and its spinners and search icon had no colour, because the page had no
// colour theme. Measured on VM-P450: body classes were only folds config + vars.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => fs.readFileSync(path.resolve(here, relative), 'utf8');
const router = read('../src/app/pages/Router.tsx');
const themeManager = read('../src/app/pages/ThemeManager.tsx');
const searchPage = read('../src/oysterun/surfaces/search/OysterunMessageSearchPage.tsx');

test('Message Search without a Chat gets the Route C theme from the same theme manager as the Chat', () => {
  const branch = router.slice(router.indexOf('if (!retainedSession)'), router.indexOf('</>', router.indexOf('if (!retainedSession)')));
  // P421: every page without a Chat (function pages, Message Search) shows the
  // Session sidebar, so the whole branch gets the Chat's theme manager.
  assert.match(branch, /<OysterunSessionlessThemeManager>\n\s+<OysterunColdSessionShell>\n\s+<Outlet \/>\n\s+<\/OysterunColdSessionShell>\n\s+<\/OysterunSessionlessThemeManager>/,
    'pages without a Chat get the theme and the sidebar shell');
  const manager = themeManager.slice(themeManager.indexOf('export function OysterunSessionlessThemeManager'));
  assert.match(manager, /return <AuthRouteThemeManager>\{children\}<\/AuthRouteThemeManager>;/, 'the same theme choice as the Chat (Oysterun theme on the search path)');
  assert.match(themeManager, /!isOysterunMessageSearchPath\(pathname\)/, 'the search path selects the Route C theme');
  assert.match(themeManager, /!pathname\.startsWith\('\/app\/'\)/, 'every /app page selects the Route C theme (P421)');
});

test('leaving the page gives the body back the classes it had, so the Sessions page is unchanged', () => {
  const manager = themeManager.slice(themeManager.indexOf('export function OysterunSessionlessThemeManager'));
  assert.match(manager, /useState\(\(\) => \(\{\n\s+className: document\.body\.className,\n\s+filter: document\.body\.style\.filter,\n\s+\}\)\)/, 'read at render, before the theme manager changes the body');
  assert.match(manager, /document\.body\.className = previous\.className;\n\s+document\.body\.style\.filter = previous\.filter;/);
});

test('the search page background is exactly the Sessions workspace background', () => {
  const standalone = read('../src/oysterun/surfaces/standalone/OriginalStandalone.css');
  const sessions = /\.standalone-workspace\.collection-workspace \{[^}]*background:(#[0-9a-f]{6});/i.exec(standalone);
  assert.ok(sessions, 'Sessions workspace background found');
  const constant = /OYSTERUN_SESSIONS_WORKSPACE_BACKGROUND = '(#[0-9a-f]{6})'/i.exec(searchPage);
  assert.equal(constant && constant[1].toLowerCase(), sessions[1].toLowerCase());
  assert.match(searchPage, /<Page\n\s+data-oysterun-message-search-page="true"\n\s+style=\{\{ backgroundColor: OYSTERUN_SESSIONS_WORKSPACE_BACKGROUND \}\}/);
});
