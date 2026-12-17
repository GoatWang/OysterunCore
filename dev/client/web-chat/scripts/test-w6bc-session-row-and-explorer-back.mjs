import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifySessionChatNavigationFromUrls,
  SESSION_CHAT_NAVIGATION_OUTCOMES as OUTCOMES,
} from '../../connectivity/session-navigation-intent.mjs';

// ROUND_20261117 Owner walk case 6.
// W6B: a Session's row in the sidebar opens that Session's Chat from any page, including its own Explorer and File
// Preview (before, the row did nothing there). W6C: the Explorer path row's "go to parent folder" button shows its
// arrow centred in a full circle on every surface (the In-Chat Explorer and the iPhone App, not only the standalone page).
const src = new URL('../src/', import.meta.url).pathname;
const read = (path) => readFileSync(`${src}${path}`, 'utf8');
let cases = 0;
const check = (name, fn) => { cases += 1; fn(); console.log(`PASS ${name}`); };

const chat = (id) => `/app/sessions/${id}/chat`;
const outcome = (currentUrl, target, committed = 'walk-docs') =>
  classifySessionChatNavigationFromUrls({ committedSessionId: committed, currentUrl, targetUrl: chat(target),
    source: 'session_switcher', historyPolicy: 'push' });

check('W6B the same Session\'s own pages are a same-Session page change, not "nothing to do"', () => {
  for (const page of [
    '/app/sessions/walk-docs/explorer?path=%2Fx%2Fagents%2Fwalk-docs',
    '/app/sessions/walk-docs/file-preview?path=%2Fx%2Fwalk-docs%2Frelease-workflow.md&mode=rendered',
    '/app/sessions/walk-docs/profile',
    '/app/sessions/walk-docs/loop',
  ]) {
    assert.equal(outcome(page, 'walk-docs'), OUTCOMES.SAME_SESSION_CONTEXT_NAVIGATION, page);
  }
  assert.equal(outcome(chat('walk-docs'), 'walk-docs'), OUTCOMES.NOOP_EQUIVALENT, 'already on its Chat');
  assert.equal(outcome('/app/sessions/walk-docs/explorer', 'other'), OUTCOMES.CROSS_SESSION_TRANSITION);
});

check('W6B the row opens its Chat for a same-Session page change (and still closes the phone overlay)', () => {
  const source = read('oysterun/OysterunSessionSwitcher.tsx');
  const selectRow = source.slice(source.indexOf('const selectRow = '), source.indexOf('// P485: after a Cmd+P switch the sidebar shows'));
  const branch = selectRow.indexOf('SESSION_CHAT_NAVIGATION_OUTCOMES.SAME_SESSION_CONTEXT_NAVIGATION) {');
  assert.ok(branch > 0, 'handled');
  assert.ok(branch < selectRow.indexOf('CROSS_SESSION_TRANSITION) return;'), 'before the cross-Session-only exit');
  assert.match(selectRow.slice(branch), /^[^}]*if \(!desktop\) close\(false\);\s*navigate\(targetPath\);\s*return;/);
  assert.match(selectRow, /const targetPath = `\/app\/sessions\/\$\{encodeURIComponent\(row\.session_id\.trim\(\)\)\}\/chat`;/);
});

check('W6C the parent-folder button centres its arrow in a fixed, full circle', () => {
  const css = read('oysterun/surfaces/explorer/ExplorerSurface.css');
  const rule = css.slice(css.indexOf('.explorer-back-btn {'), css.indexOf('}', css.indexOf('.explorer-back-btn {')));
  for (const declaration of ['display: inline-flex;', 'align-items: center;', 'justify-content: center;',
    'box-sizing: border-box;', 'width: 26px;', 'min-width: 26px;', 'height: 26px;', 'flex: 0 0 26px;', 'padding: 0;',
    'line-height: 1;']) {
    assert.ok(rule.includes(declaration), declaration);
  }
});

console.log(`W6B/W6C session row and Explorer back button ${cases}/${cases} PASS`);
