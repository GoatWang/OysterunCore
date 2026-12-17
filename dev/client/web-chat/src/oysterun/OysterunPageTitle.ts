import type { CSSProperties } from 'react';
import { color, config } from 'folds';

// P526 (Owner 2026-11-14): the Host Preferences, Mail, Web, Token Usage and Terminal titles use the Chat title
// style: RoomViewHeader's title (folds Text H3 with HeaderTitle, 0.125rem below the 16px body text; its reset
// class leaves letter spacing normal) in the Chat header's font and colour. Inline, because each page's former
// title rules (16-18px, Avenir, up to three classes deep on phones) would otherwise win.
export const OYSTERUN_CHAT_TITLE_STYLE: CSSProperties = {
  fontFamily: 'var(--font-secondary)',
  fontSize: 'calc(16px - 0.125rem)',
  fontWeight: config.fontWeight.W600,
  lineHeight: config.lineHeight.H3,
  letterSpacing: 'normal',
  color: color.Surface.OnContainer,
};
