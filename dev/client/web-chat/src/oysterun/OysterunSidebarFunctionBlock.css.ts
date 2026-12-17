import { globalStyle, style } from '@vanilla-extract/css';

// P421 design post p421-one-page-nav-design-20261111 (D1, D1c, D2, M1, I1).
const keyboardFocus = {
  outline: '2px solid #88b9e7',
  outlineOffset: -2,
} as const;

export const Block = style({
  padding: '0 0 6px',
  borderBottom: '1px solid var(--bg-surface-border, #e5dbce)',
});

// The "RUNNING SESSIONS" label style.
export const Header = style({
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '17px 15px 7px',
  border: 0,
  color: 'var(--tc-surface-low, #75695f)',
  background: 'transparent',
  fontSize: 10,
  fontWeight: 800,
  letterSpacing: '0.11em',
  textAlign: 'left',
  textTransform: 'uppercase',
  cursor: 'pointer',
  // P489: the ring comes only from the keyboard marker.
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': keyboardFocus,
  },
});

export const Chevron = style({
  display: 'inline-block',
  width: 10,
  fontSize: 10,
});

export const Grid = style({
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 2,
  padding: '0 10px',
});

export const Tile = style({
  position: 'relative',
  minHeight: 62,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'flex-start',
  gap: 5,
  padding: '8px 4px',
  border: 0,
  borderRadius: 10,
  color: 'var(--tc-surface-normal, #29231f)',
  background: 'transparent',
  font: 'inherit',
  fontSize: 12.5,
  fontWeight: 600,
  lineHeight: 1.15,
  textAlign: 'center',
  cursor: 'pointer',
  outline: 'none',
  selectors: {
    // The page shown in the main area: the current Session row's colour.
    '&[aria-current="page"]': { background: '#e8f0f7' },
    '&[data-oysterun-sidebar-keyboard-focus="true"]': keyboardFocus,
  },
  '@media': {
    '(hover: hover)': {
      selectors: {
        '&:hover': { background: 'rgb(120 100 80 / 8%)' },
        '&[aria-current="page"]:hover': { background: '#e8f0f7' },
      },
    },
  },
});

export const TileIcon = style({
  position: 'relative',
  width: 22,
  height: 22,
  display: 'block',
});
globalStyle(`${TileIcon} svg`, {
  display: 'block',
  width: 22,
  height: 22,
});

export const Badge = style({
  position: 'absolute',
  top: -7,
  left: 13,
  boxSizing: 'border-box',
  minWidth: 16,
  height: 16,
  padding: '0 4px',
  borderRadius: 8,
  color: '#fff',
  background: '#c4572e',
  fontSize: 10,
  fontWeight: 700,
  lineHeight: '16px',
});

export const Footer = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  padding: '2px 14px',
});

// Owner: small, bottom right of the block, link style.
export const ShortcutsLink = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '2px 0',
  border: 0,
  color: '#b4562d',
  background: 'transparent',
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: 1.3,
  cursor: 'pointer',
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': { outline: '2px solid #88b9e7', outlineOffset: 2, borderRadius: 3 },
  },
});

export const ShortcutsText = style({
  textDecoration: 'underline',
  textDecorationThickness: 1,
  textUnderlineOffset: 2,
});

export const ShortcutsKey = style({
  display: 'inline-block',
  padding: '0 4px',
  border: '1px solid var(--bg-surface-border, #e5dbce)',
  borderRadius: 4,
  color: 'var(--tc-surface-low, #75695f)',
  background: 'rgb(255 255 255 / 60%)',
  font: 'inherit',
  fontSize: 10.5,
  fontWeight: 600,
  lineHeight: '15px',
});

// The home page ☰ button and menu (dev/client/web/src/styles.css `.icon-btn`,
// `.menu-drawer-panel`, `.menu-item`): 44 px button, 240 px panel, radius 22.
const hostFont = '"Avenir Next", "Segoe UI Variable", sans-serif';

export const MenuButton = style({
  flexShrink: 0,
  width: 44,
  height: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  border: 0,
  borderRadius: 14,
  color: '#271c12',
  background: 'rgb(39 28 18 / 6%)',
  font: `700 16px ${hostFont}`,
  cursor: 'pointer',
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': { outline: '2px solid #88b9e7', outlineOffset: -3 },
  },
});

export const Menu = style({
  position: 'absolute',
  zIndex: 20,
  top: 62,
  left: 12,
  boxSizing: 'border-box',
  width: 240,
  maxWidth: 'calc(100% - 24px)',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  padding: 16,
  border: '1px solid rgb(255 255 255 / 85%)',
  borderRadius: 22,
  background: 'rgb(252 248 242 / 98%)',
  boxShadow: '0 20px 60px rgb(43 27 12 / 12%)',
});

export const MenuItem = style({
  height: 42,
  padding: '10px 12px',
  border: 0,
  borderRadius: 12,
  color: '#7a6651',
  background: 'transparent',
  font: `600 16px ${hostFont}`,
  textAlign: 'left',
  cursor: 'pointer',
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': { outline: '2px solid #88b9e7', outlineOffset: -2 },
  },
  '@media': {
    '(hover: hover)': {
      selectors: {
        '&:hover': { color: '#271c12', background: 'rgb(39 28 18 / 5%)' },
      },
    },
  },
});
