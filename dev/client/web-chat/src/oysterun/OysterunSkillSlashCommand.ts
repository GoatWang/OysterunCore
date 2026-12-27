import { Editor, Element, Text, Transforms } from 'slate';
import type { NodeEntry, Path } from 'slate';

/** The `/oysterun_<module>_skill` rows of the composer `/` menu and the product Skill each one inserts. */
export const OYSTERUN_SKILL_SLASH_COMMANDS = [
  ['oysterun_sessions_skill', 'oysterun-sessions'],
  ['oysterun_session_chat_skill', 'oysterun-session-chat'],
  ['oysterun_scheduler_skill', 'oysterun-scheduler'],
  ['oysterun_mail_skill', 'oysterun-mail'],
  ['oysterun_notifications_skill', 'oysterun-notifications'],
  ['oysterun_website_skill', 'oysterun-website'],
  ['oysterun_telegram_skill', 'oysterun-telegram'],
  ['oysterun_bug_report_skill', 'oysterun-bug-report'],
] as const;

const SKILL_NAME_BY_COMMAND = new Map<string, string>(OYSTERUN_SKILL_SLASH_COMMANDS);

/** P353 (Owner Q5a): the skill path under the Host-supplied skill folder of this Session's provider. */
export const getOysterunSkillPathInsertText = (productSkillRoot: string, skillName: string): string =>
  `@${productSkillRoot}/modules/${skillName}/SKILL.md`;

export type OysterunSkillSlashCommandMatch = {
  /** UTF-16 offset of the `/`. */
  start: number;
  /** UTF-16 offset just after the command name. */
  end: number;
  skillName: string;
};

// P641: a token the `/` menu would open on (composer-autocomplete-controller.mjs): it starts the line or follows
// whitespace, and ends at the end of the line or at one of the menu's boundary characters.
const SKILL_SLASH_TOKEN = /(^|\s)\/([A-Za-z_]+)(?=$|[\s,.;:!?()[\]{}<>])/gu;

/** The known `/oysterun_<module>_skill` tokens in one composer line; any other `/word` is not a match. */
export function findOysterunSkillSlashCommands(line: string): OysterunSkillSlashCommandMatch[] {
  const matches: OysterunSkillSlashCommandMatch[] = [];
  const token = new RegExp(SKILL_SLASH_TOKEN.source, SKILL_SLASH_TOKEN.flags);
  for (let match = token.exec(line); match; match = token.exec(line)) {
    const skillName = SKILL_NAME_BY_COMMAND.get(match[2].toLocaleLowerCase());
    if (skillName) {
      const start = match.index + match[1].length;
      matches.push({ start, end: start + 1 + match[2].length, skillName });
    }
  }
  return matches;
}

const textBlocks = (editor: Editor): NodeEntry<Element>[] =>
  Array.from(
    Editor.nodes<Element>(editor, {
      at: [],
      match: (node) =>
        Element.isElement(node) &&
        Editor.isBlock(editor, node) &&
        node.children.every((child) => Text.isText(child) || Editor.isInline(editor, child)),
    })
  );

const blockLine = (editor: Editor, path: Path): string => Editor.string(editor, path);

export function hasOysterunSkillSlashCommand(editor: Editor): boolean {
  return textBlocks(editor).some(
    ([, path]) => findOysterunSkillSlashCommands(blockLine(editor, path)).length > 0
  );
}

/**
 * P641: replace every pasted or typed `/oysterun_<module>_skill` with what picking that row from the `/` menu
 * inserts: the Skill path, and the rest of that line on the next line. Returns how many were replaced.
 */
export function replaceOysterunSkillSlashCommands(editor: Editor, productSkillRoot: string): number {
  let replaced = 0;
  // Last block first and, inside a block, last match first, so earlier offsets and paths stay valid.
  for (const [, path] of textBlocks(editor).reverse()) {
    const line = blockLine(editor, path);
    const matches = findOysterunSkillSlashCommands(line).reverse();
    if (matches.length === 0) continue;
    const blockStart = Editor.start(editor, path);
    const blockEnd = Editor.end(editor, path);
    const positions = Array.from(
      Editor.positions(editor, { at: { anchor: blockStart, focus: blockEnd }, unit: 'offset' })
    );
    for (const match of matches) {
      // The spaces after the command go: the menu leaves the caret at the start of a fresh line.
      let end = match.end;
      while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end += 1;
      const anchor = positions[match.start] ?? blockStart;
      const focus = positions[end] ?? blockEnd;
      Transforms.select(editor, { anchor, focus });
      Transforms.delete(editor);
      Transforms.insertText(editor, getOysterunSkillPathInsertText(productSkillRoot, match.skillName));
      if (end < line.length) Transforms.splitNodes(editor, { always: true });
      replaced += 1;
    }
  }
  if (replaced > 0) Transforms.select(editor, Editor.end(editor, []));
  return replaced;
}
