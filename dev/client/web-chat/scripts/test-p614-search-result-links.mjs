// P614: links inside a Message Search result use the shared in-App link policy, so on the
// iPhone App a same-Host Session link switches in place and a /sites link opens the in-App
// website view instead of loading the page over the App.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const searchSource = read('../src/oysterun/surfaces/search/OysterunMessageSearch.tsx');
const handlerSource = read('../src/oysterun/useOysterunInlineLinkHandlers.ts');

const groupSource = (() => {
  const start = searchSource.indexOf('export function HostSearchResultGroup(');
  assert.ok(start >= 0, 'HostSearchResultGroup exists');
  const end = searchSource.indexOf('\ntype RemainingProps', start);
  assert.ok(end > start);
  return searchSource.slice(start, end);
})();

test('search result group binds the shared inline link handlers', () => {
  assert.match(
    searchSource,
    /import \{ useOysterunInlineLinkHandlers \} from '\.\.\/\.\.\/useOysterunInlineLinkHandlers';/
  );
  assert.match(groupSource, /const oysterunInlineLinkHandlers = useOysterunInlineLinkHandlers\(\);/);
  // Bound on the element that contains every result card of the group.
  const container = groupSource.match(
    /<Box\s+direction="Column"\s+gap="200"\s+data-oysterun-search-group=\{group\.session_id\}[\s\S]*?>/
  );
  assert.ok(container, 'group container found');
  assert.match(container[0], /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
  assert.match(container[0], /onKeyDown=\{oysterunInlineLinkHandlers\.onKeyDown\}/);
  assert.ok(
    groupSource.indexOf('onClick={oysterunInlineLinkHandlers.onClick}') <
      groupSource.indexOf('data-oysterun-search-hit='),
    'handlers wrap the result cards'
  );
});

test('the shared handler keeps the iPhone and Android App in place for route and site links', () => {
  // The App (iPhone and Android): every same-Host route target navigates inside the App.
  assert.match(
    handlerSource,
    /if \(isOysterunNativeApp\(\)\) \{\s*navigate\(routeTarget\);\s*return true;\s*\}/
  );
  // The App: a /sites link becomes the in-App website view path.
  assert.match(
    handlerSource,
    /if \(isOysterunNativeApp\(\)\) \{\s*return getOysterunHostSessionBrowserPathOrTargetFallback\(routeCSiteTarget\);/
  );
  // The handler only takes over links the renderer marked, after preventDefault.
  assert.match(handlerSource, /const routeTarget = readOysterunRouteCInlineLinkTarget\(anchor, kind\);\s*if \(!routeTarget\) return;\s*evt\.preventDefault\(\);/);
});
