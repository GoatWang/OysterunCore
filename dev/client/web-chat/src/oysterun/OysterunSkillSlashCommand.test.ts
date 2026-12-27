// P641: a pasted or typed /oysterun_<module>_skill is sent as if its / menu row had been picked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditor, Descendant, Editor, Node, Text, Transforms } from 'slate';
import { formatOysterunComposerInsertion, insertOysterunComposerText } from './OysterunComposerInsertion';
import {
  findOysterunSkillSlashCommands,
  getOysterunSkillPathInsertText,
  hasOysterunSkillSlashCommand,
  OYSTERUN_SKILL_SLASH_COMMANDS,
  replaceOysterunSkillSlashCommands,
} from './OysterunSkillSlashCommand';

const ROOT = '/agent/.claude/skills/Oysterun';
const path = (skillName: string) => `@${ROOT}/modules/${skillName}/SKILL.md`;
const SCHEDULER = path('oysterun-scheduler');

const editorWith = (...lines: string[]) => {
  const editor = createEditor();
  editor.children = lines.map(
    (text) => ({ type: 'paragraph', children: [{ text }] }) as unknown as Descendant
  );
  return editor;
};

// P513: lines are blocks, never a `\n` inside one text leaf; the sent text is the block strings joined by newlines.
const composerText = (editor: Editor) => {
  for (const [leaf] of Editor.nodes(editor, { at: [], match: Text.isText }))
    assert.ok(!(leaf as Text).text.includes('\n'), JSON.stringify((leaf as Text).text));
  return editor.children.map((block) => Node.string(block)).join('\n');
};

const replaced = (...lines: string[]) => {
  const editor = editorWith(...lines);
  const count = replaceOysterunSkillSlashCommands(editor, ROOT);
  return { text: composerText(editor), count, editor };
};

test('P641 the docs example: the command becomes the skill path and the request goes on the next line', () => {
  const { text, count } = replaced('/oysterun_scheduler_skill 每天早上 9 點提醒我看信');
  assert.equal(count, 1);
  assert.equal(text, `${SCHEDULER}\n每天早上 9 點提醒我看信`);
});

test('P641/P889 all eight skill commands map to their own skill path (Usage stays excluded)', () => {
  assert.equal(OYSTERUN_SKILL_SLASH_COMMANDS.length, 8);
  assert.deepEqual(
    OYSTERUN_SKILL_SLASH_COMMANDS.map(([command]) => command),
    [
      'oysterun_sessions_skill',
      'oysterun_session_chat_skill',
      'oysterun_scheduler_skill',
      'oysterun_mail_skill',
      'oysterun_notifications_skill',
      'oysterun_website_skill',
      'oysterun_telegram_skill',
      'oysterun_bug_report_skill',
    ]
  );
  assert.ok(!OYSTERUN_SKILL_SLASH_COMMANDS.some(([, skill]) => skill === 'oysterun-usage'));
  for (const [command, skillName] of OYSTERUN_SKILL_SLASH_COMMANDS) {
    assert.equal(replaced(`/${command} do it`).text, `${path(skillName)}\ndo it`);
    assert.equal(replaced(`/${command}`).text, path(skillName));
  }
});

test('P889 /oysterun_bug_report_skill converts across provider roots, context, punctuation, mixed commands, and UTF-16 offsets', () => {
  for (const root of [
    '.claude/skills/Oysterun',
    '.codex/skills/Oysterun',
    '.grok/skills/Oysterun',
    '.agents/skills/Oysterun',
    '/agent/.claude/skills/Oysterun',
  ]) {
    const editor = editorWith('Please check /oysterun_bug_report_skill login button freezes');
    assert.equal(hasOysterunSkillSlashCommand(editor), true, root);
    assert.equal(replaceOysterunSkillSlashCommands(editor, root), 1, root);
    assert.equal(
      composerText(editor),
      `Please check @${root}/modules/oysterun-bug-report/SKILL.md\nlogin button freezes`,
      root
    );
  }
  const bugPath = path('oysterun-bug-report');
  assert.equal(replaced('/OYSTERUN_BUG_REPORT_SKILL crash on open').text, `${bugPath}\ncrash on open`);
  assert.equal(
    replaced('/oysterun_bug_report_skill, then /oysterun_mail_skill: attach logs').text,
    `${bugPath}\n, then ${path('oysterun-mail')}\n: attach logs`
  );
  assert.equal(
    replaced('Line 1', '😀 /oysterun_bug_report_skill 幫我起草回報', 'Line 3').text,
    `Line 1\n😀 ${bugPath}\n幫我起草回報\nLine 3`
  );
  assert.deepEqual(findOysterunSkillSlashCommands('😀 /oysterun_bug_report_skill'), [
    { start: 3, end: 3 + '/oysterun_bug_report_skill'.length, skillName: 'oysterun-bug-report' },
  ]);
});

test('P889 hyphen spelling and invalid bug-report/usage queries never convert on direct send', () => {
  for (const line of [
    '/oysterun-b',
    '/oysterun_b',
    '/oysterun-bug-report',
    '/oysterun-bug-report please draft a bug report',
    'Please /oysterun-bug-report',
    '/oysterun_bug_report',
    '/oysterun_bug_report_skills hi',
    '/oysterun_bug_report_skill/x',
    'a/oysterun_bug_report_skill',
    '`/oysterun_bug_report_skill`',
    '(/oysterun_bug_report_skill)',
    '/tmp/oysterun_bug_report_skill',
    'https://oysterun.com/oysterun_bug_report_skill',
    '/oysterun_usage_skill',
    '/oysterun-usage',
  ]) {
    const editor = editorWith(line);
    assert.equal(hasOysterunSkillSlashCommand(editor), false, line);
    assert.equal(replaceOysterunSkillSlashCommands(editor, ROOT), 0, line);
    assert.equal(composerText(editor), line);
  }
});

test('P641 any position the / menu opens at: after text, on a later line, several in one message', () => {
  assert.equal(
    replaced('Please use /oysterun_scheduler_skill to remind me').text,
    `Please use ${SCHEDULER}\nto remind me`
  );
  assert.equal(
    replaced('Hello', '/oysterun_mail_skill', 'send the report').text,
    `Hello\n${path('oysterun-mail')}\nsend the report`
  );
  assert.equal(
    replaced('/oysterun_mail_skill and /oysterun_scheduler_skill: mail me daily').text,
    `${path('oysterun-mail')}\nand ${SCHEDULER}\n: mail me daily`
  );
  assert.equal(replaced('/OYSTERUN_SCHEDULER_SKILL x').text, `${SCHEDULER}\nx`);
  assert.equal(replaced('(/oysterun_scheduler_skill)').text, '(/oysterun_scheduler_skill)');
  assert.equal(replaced('/oysterun_scheduler_skill, then x').text, `${SCHEDULER}\n, then x`);
});

test('P641 other slash text passes through unchanged', () => {
  for (const line of [
    '/xyz hello',
    '/compact',
    '/loop 5m check the build',
    '/search the logs',
    '/install_oysterun_skill',
    '/update_oysterun_skill',
    '/oysterun_unknown_skill hi',
    '/oysterun_scheduler_skills hi',
    '/oysterun_scheduler_skill/x',
    'see a/oysterun_scheduler_skill',
    '`/oysterun_scheduler_skill`',
    '/tmp/oysterun_scheduler_skill',
    'https://oysterun.com/oysterun_scheduler_skill',
  ]) {
    const editor = editorWith(line);
    assert.equal(hasOysterunSkillSlashCommand(editor), false, line);
    assert.equal(replaceOysterunSkillSlashCommands(editor, ROOT), 0, line);
    assert.equal(composerText(editor), line);
  }
});

test('P641 offsets are UTF-16 and the caret ends after the replaced text', () => {
  const { text, editor } = replaced('😀 /oysterun_scheduler_skill 明天', 'x /oysterun_mail_skill');
  assert.equal(text, `😀 ${SCHEDULER}\n明天\nx ${path('oysterun-mail')}`);
  assert.deepEqual(editor.selection?.anchor, Editor.end(editor, []));
  assert.deepEqual(
    findOysterunSkillSlashCommands('😀 /oysterun_mail_skill'),
    [{ start: 3, end: 3 + '/oysterun_mail_skill'.length, skillName: 'oysterun-mail' }]
  );
});

// The / menu's pick of an Oysterun skill row (CommandAutocomplete handleAutocomplete): the slash token is replaced by
// the formatted insertion, then the user types the request on the fresh line.
const pickedFromMenu = (before: string, command: string, skillName: string, request: string) => {
  const editor = editorWith(`${before}/${command}`);
  Transforms.select(editor, {
    anchor: { path: [0, 0], offset: before.length },
    focus: { path: [0, 0], offset: before.length + 1 + command.length },
  });
  Transforms.delete(editor);
  insertOysterunComposerText(
    editor,
    formatOysterunComposerInsertion(getOysterunSkillPathInsertText(ROOT, skillName))
  );
  Transforms.insertText(editor, request);
  return composerText(editor).trim();
};

test('P641 a pasted skill command sends the same text as picking its / menu row and typing the request', () => {
  for (const [command, skillName] of OYSTERUN_SKILL_SLASH_COMMANDS) {
    for (const before of ['', 'Earlier words ']) {
      for (const request of ['每天早上 9 點提醒我看信', '']) {
        const pasted = replaced(`${before}/${command} ${request}`).text.trim();
        assert.equal(pasted, pickedFromMenu(before, command, skillName, request), `${before}/${command}`);
      }
    }
  }
});
