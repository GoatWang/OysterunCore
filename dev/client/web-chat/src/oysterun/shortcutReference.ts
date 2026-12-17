// P421 (Owner 2026-11-11): the keyboard shortcut reference table. It lists
// every Oysterun shortcut; a new shortcut is added here as well. Read-only.

export type OysterunShortcutReferenceRow = {
  label: string;
  keys: string[];
  detail?: string;
};

export type OysterunShortcutReferenceGroup = {
  title: string;
  rows: OysterunShortcutReferenceRow[];
};

// The ⌘/⇧/⌃ glyphs on Apple platforms; Windows and Linux spell the modifiers
// out, as the command palette does (Ctrl+P).
export function buildOysterunShortcutReference(apple: boolean): OysterunShortcutReferenceGroup[] {
  const primary = apple ? '⌘' : 'Ctrl+';
  const shift = apple ? '⇧' : 'Shift+';
  const control = apple ? '⌃' : 'Ctrl+';
  const option = apple ? '⌥' : 'Alt+';
  return [
    {
      title: 'General',
      rows: [
        { label: 'Switch Session', keys: [`${primary}P`] },
        { label: 'Command palette', keys: [`${primary}${shift}P`] },
        { label: 'Full Text Search', keys: [`${primary}${shift}F`] },
        { label: 'Show or hide the Session list', keys: [`${primary}B`] },
        { label: 'Keyboard shortcuts', keys: [`${primary}/`] },
        // W6D: ⌘← goes back a page outside a text box (the browser's own shortcut; in the iPhone App, Oysterun's).
        ...(apple ? [{ label: 'Back to the previous page', keys: ['⌘←'], detail: 'Outside a text box' }] : []),
      ],
    },
    {
      title: 'Chat',
      rows: [
        { label: 'Focus messages', keys: [`${primary}1`] },
        { label: 'Scroll messages ⅓ page', keys: ['J', 'K'], detail: `After ${primary}1` },
        // P604: P462's jump between completed replies (the Previous/Next completed message buttons).
        { label: 'Previous or next completed reply', keys: [`${option}↑`, `${option}↓`], detail: `After ${primary}1` },
        { label: 'Focus the message box', keys: [`${control}\``] },
        { label: 'Send message', keys: ['Enter'] },
        { label: 'New line', keys: [`${shift}Enter`] },
        { label: 'Leave the text box', keys: ['Esc'] },
      ],
    },
    {
      title: 'Session list',
      rows: [
        { label: 'Focus the Session list', keys: [`${primary}${shift}E`] },
        { label: 'Move', keys: ['↑', '↓'], detail: 'Also between the function tiles' },
        { label: 'First or last Session', keys: [`${primary}↑`, `${primary}↓`] },
        { label: 'Open, or fold a group', keys: ['Enter'] },
        { label: 'Fold or unfold a group', keys: ['←', '→'] },
        { label: 'Session actions', keys: [`${shift}F10`] },
        { label: 'Leave the list', keys: ['Esc'] },
      ],
    },
    {
      title: 'Command palette',
      rows: [
        { label: 'Select', keys: ['↑', '↓'] },
        { label: 'Run', keys: ['Enter'] },
        { label: 'Close', keys: ['Esc'] },
        { label: 'Commands or Sessions', keys: ['>'], detail: 'Type or delete > in the search box' },
      ],
    },
  ];
}

// ⌘/ (Windows and Linux Ctrl+/) opens the table (Owner Q4 "A").
export function isOysterunShortcutReferenceKey(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  apple: boolean
): boolean {
  const primary = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return primary && !event.altKey && !event.shiftKey && (event.key === '/' || event.code === 'Slash');
}
