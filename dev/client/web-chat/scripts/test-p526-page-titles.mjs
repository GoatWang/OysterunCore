import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// P526 (Owner 2026-11-14): on Host Preferences, Mail, Web, Token Usage and Terminal the title bar has no subtitle and
// the title uses the Chat title style. Computed equality with the Chat title at 1280 and 390 is the browser evidence
// of the phase; this test pins the rendered markup and that the shared title style uses the Chat title's tokens.
const src = path.resolve(import.meta.dirname, '../src');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');
const STYLE_USE = /data-oysterun-page-title="chat" style=\{OYSTERUN_CHAT_TITLE_STYLE\}/;

test('Mail and Web: no subtitle, the title carries the Chat title style', () => {
  const mail = read('oysterun/surfaces/mail/MailSurface.tsx');
  assert.match(mail, new RegExp(`<strong ${STYLE_USE.source}>Mail</strong>`));
  assert.doesNotMatch(mail, /Host-owned updates/);
  const web = read('oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx');
  assert.match(web, new RegExp(`<strong ${STYLE_USE.source}>Web</strong>`));
  assert.doesNotMatch(web, /Configured websites from this Host/);
});

test('Host Preferences, Token Usage and Terminal: no subtitle, the frame title carries the Chat title style', () => {
  assert.match(read('oysterun/surfaces/settings/HostPreferencesSurface.tsx'), /<SharedHostFrame title="Host Preferences" backPath="\/app\/sessions" chatTitle>/);
  assert.match(read('oysterun/surfaces/usage/UsageSurface.tsx'), /<SharedHostFrame title="Usage" backPath="\/app\/sessions" chatTitle>/);
  assert.match(read('oysterun/surfaces/terminal/TerminalSurface.tsx'), /<UtilityShell title="Terminal" className=\{classes\.join\(' '\)\} chatTitle sidebarToggle>/);
  const frame = read('oysterun/surfaces/shared/SharedHostFrame.tsx');
  const frameTitles = frame.match(/<strong\s+data-oysterun-page-title=\{chatTitle \? 'chat' : undefined\}\s+style=\{chatTitle \? OYSTERUN_CHAT_TITLE_STYLE : undefined\}\s*>/g) || [];
  assert.equal(frameTitles.length, 2, 'both frame title branches');
  assert.match(frame, /\{subtitle \? <span>\{subtitle\}<\/span> : null\}/, 'a page without a subtitle renders none');
  const utility = read('oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx');
  assert.match(utility, /<strong\s+data-oysterun-page-title=\{chatTitle \? 'chat' : undefined\}\s+style=\{chatTitle \? OYSTERUN_CHAT_TITLE_STYLE : undefined\}\s*>/);
  assert.match(utility, /\{subtitle \? <span>\{subtitle\}<\/span> : null\}/);
});

test('the shared title style is the Chat title: folds Text H3 + HeaderTitle, body font, Chat header colour', () => {
  const header = read('app/features/room/RoomViewHeader.tsx');
  assert.match(header, /<Text className=\{css\.HeaderTitle\} size=\{topic \? 'H5' : 'H3'\} truncate>/);
  assert.match(read('app/features/room/RoomViewHeader.css.ts'), /HeaderTitle = style\(\{\s*fontSize: 'calc\(1em - 0\.125rem\)',\s*\}\)/);
  assert.match(read('index.css'), /body \{[^}]*font-family: var\(--font-secondary\);\s*font-size: 16px;/);
  const style = read('oysterun/OysterunPageTitle.ts');
  for (const line of [
    "fontFamily: 'var(--font-secondary)'",
    "fontSize: 'calc(16px - 0.125rem)'",
    'fontWeight: config.fontWeight.W600',
    'lineHeight: config.lineHeight.H3',
    "letterSpacing: 'normal'",
    'color: color.Surface.OnContainer',
  ]) {
    assert.ok(style.includes(line), line);
  }
});
