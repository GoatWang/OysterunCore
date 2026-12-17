import { globalStyle, style } from '@vanilla-extract/css';

// P421: the reference table sits in the command palette's panel
// (OysterunShortcutPalette.css.ts); desktop and iPad use two columns, a phone
// one scrolling column.
export const WideDialog = style({
  width: 'min(860px, calc(100vw - 48px))',
  maxWidth: 'none',
});

export const PhoneDialog = style({
  gridTemplateRows: 'auto minmax(0, 1fr)',
});

export const Header = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '10px 10px 4px 14px',
});

export const HeaderCopy = style({
  minWidth: 0,
  display: 'grid',
  gap: 3,
});

export const Title = style({
  fontSize: 18,
  fontWeight: 700,
  lineHeight: 1.2,
});

export const Close = style({
  flexShrink: 0,
  width: 40,
  height: 40,
  display: 'grid',
  placeItems: 'center',
  padding: 0,
  border: 0,
  borderRadius: 8,
  color: 'inherit',
  background: 'transparent',
  cursor: 'pointer',
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': { outline: '2px solid #88b9e7', outlineOffset: -2 },
  },
});
globalStyle(`${Close} svg`, {
  width: 18,
  height: 18,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
});

export const Body = style({
  minHeight: 0,
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignItems: 'start',
  columnGap: 16,
  padding: '0 14px 14px',
  selectors: {
    [`${WideDialog} &`]: { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' },
  },
});

export const Group = style({ minWidth: 0 });

export const GroupTitle = style({
  padding: '12px 10px 4px',
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
});

export const Row = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  minHeight: 36,
  padding: '5px 10px',
});

export const Label = style({
  fontSize: 15.5,
  lineHeight: 1.2,
});

export const Detail = style({
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 12,
  lineHeight: 1.2,
});

export const Keys = style({
  flex: 'none',
  display: 'flex',
  gap: 4,
});
