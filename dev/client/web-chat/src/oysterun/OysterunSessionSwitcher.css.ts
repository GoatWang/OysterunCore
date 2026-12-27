import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { SAFE_AREA_TOP } from './OysterunSafeArea';

export const Trigger = style({
  position: 'relative',
  width: 44,
  height: 44,
  minWidth: 44,
  minHeight: 44,
});

// P421: |< / >| in the 22px box of the former three bars, 2px round strokes.
export const ToggleGlyph = style({
  display: 'block',
  width: 22,
  height: 22,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});

export const AggregateDot = style({
  position: 'absolute',
  top: 6,
  right: 5,
  width: 10,
  height: 10,
  border: '2px solid var(--bg-surface, #fff)',
  borderRadius: '50%',
  background: '#1687f8',
});

export const Backdrop = style({
  position: 'fixed',
  zIndex: 100,
  inset: `calc(56px + ${SAFE_AREA_TOP}) 0 0`,
  border: 0,
  padding: 0,
  background: 'rgb(25 24 23 / 32%)',
});

export const Drawer = style({
  boxSizing: 'border-box',
  position: 'fixed',
  zIndex: 101,
  top: `calc(56px + ${SAFE_AREA_TOP})`,
  bottom: 'auto',
  height: `calc(100dvh - 56px - ${SAFE_AREA_TOP})`,
  left: 0,
  width: '88vw',
  maxWidth: 360,
  display: 'grid',
  // P421: the OYSTERUN block scrolls with the list below the header.
  gridTemplateRows: '54px minmax(0, 1fr)',
  color: 'var(--tc-surface-normal, #29231f)',
  background: 'var(--bg-surface, #fbf7ef)',
  borderRight: '1px solid var(--bg-surface-border, #d8cec1)',
  boxShadow: '12px 0 34px rgb(36 28 21 / 20%)',
});

// P535 (Owner 2026-11-14): on a phone the open drawer covers the whole screen height (the page title bar and |< are
// under it); its own top bar starts below the iOS safe area. Tablet keeps the drawer below the 56px title bar.
export const PhoneDrawer = style({
  boxSizing: 'border-box',
  top: 0,
  bottom: 0,
  height: 'auto',
  paddingTop: SAFE_AREA_TOP,
});

export const PhoneBackdrop = style({
  inset: 0,
});

export const DesktopSidebar = style({
  boxSizing: 'border-box',
  position: 'relative',
  zIndex: 1,
  top: 'auto',
  left: 'auto',
  width: 360,
  maxWidth: 'none',
  height: '100%',
  minHeight: 0,
  // P856: Pixel Fold unfolded & tablets (>= 660px) render DesktopSidebar under edge-to-edge
  // status bars; align top toolbar cleanly below safe-area-inset-top (0px no-op on desktop).
  paddingTop: SAFE_AREA_TOP,
  gridColumn: '1',
  gridRow: '1',
  boxShadow: 'none',
  // P770: between 660px and 924px the pinned sidebar is 300px so Chat stays >= 360px wide.
  '@media': {
    '(max-width: 924px)': {
      width: 300,
    },
  },
});

globalStyle('body.oysterun-session-sidebar-expanded', {
  display: 'grid',
  gridTemplateColumns: '360px minmax(0, 1fr)',
  gridTemplateRows: 'minmax(0, 1fr)',
  '@media': {
    '(max-width: 924px)': {
      gridTemplateColumns: '300px minmax(0, 1fr)',
    },
  },
});

globalStyle('body.oysterun-session-sidebar-expanded > #root', {
  gridColumn: '2',
  gridRow: '1',
  minWidth: 0,
  width: 'auto',
});

// P526: 54px like the Chat title bar (was 58px).
export const Heading = style({
  minHeight: 54,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '5px 10px 5px 18px',
  borderBottom: '1px solid var(--bg-surface-border, #e5dbce)',
});

export const HeadingCopy = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 5,
});
globalStyle(`${HeadingCopy} strong`, {
  fontSize: 16,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const FailureTag = style({
  display: 'inline-block',
  flexShrink: 0,
  borderRadius: 999,
  background: '#E7C3C3',
  color: '#6E0B0B',
  border: '1px solid #D89F9F',
  fontSize: 9,
  fontWeight: 600,
  lineHeight: '12.6px',
  padding: '3px 6px',
  whiteSpace: 'nowrap',
});
export const TitleStatus = style({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  gap: 5,
  fontSize: 10,
});
const titleTurn = keyframes({ to: { transform: 'rotate(360deg)' } });
export const TitleSpinner = style({
  display: 'inline-block',
  width: 14,
  height: 14,
  boxSizing: 'border-box',
  border: '1.6px solid var(--bg-surface-border, #d8cec1)',
  borderTopColor: '#356d9d',
  borderRadius: '50%',
  animation: `${titleTurn} 1s linear infinite`,
});
export const TitleControl = style({
  boxSizing: 'border-box',
  flexShrink: 0,
  width: 44,
  height: 44,
  minWidth: 44,
  minHeight: 44,
  display: 'grid',
  placeItems: 'center',
  padding: 15,
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  ':focus-visible': { outline: '2px solid currentColor', outlineOffset: -3 },
});
globalStyle(`${TitleControl} svg`, {
  width: 14,
  height: 14,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});
// P469: refresh and close take the Sessions page header sizes
// (dev/client/web/src/styles.css `.sessions-topbar-icons`, `.usage-refresh`,
// `.sessions-compose-button`): 20px glyphs at stroke 1.7, close as New Session
// (22px in a 36px circle), hit areas 44 / 36 / 36 px, 16px between glyphs and
// that page's shared phone tier. The close glyph keeps its place (P398).
const sessionsPagePhone = '(max-width: 599px), (max-height: 479px)';
export const HeadingRefresh = style({
  width: 36,
  minWidth: 36,
  padding: 0,
  '@media': { [sessionsPagePhone]: { width: 33, minWidth: 33 } },
});
export const HeadingBellActive = style({
  background: 'rgba(149, 83, 44, 0.14)',
  color: '#95532c',
});
export const HeadingBugButton = style({
  position: 'relative',
});
export const HeadingBugDraftDot = style({
  position: 'absolute',
  top: 8,
  right: 4,
  width: 8,
  height: 8,
  borderRadius: '50%',
  background: '#b96335',
  border: '1.5px solid #f2ebe1',
  pointerEvents: 'none',
  boxSizing: 'border-box',
});
export const HeadingClose = style({
  width: 36,
  minWidth: 36,
  height: 36,
  minHeight: 36,
  padding: 0,
  borderRadius: '50%',
  margin: '0 8px 0 1px',
  '@media': { [sessionsPagePhone]: { marginLeft: -0.5 } },
});
globalStyle(`${TitleControl}${HeadingRefresh} svg`, {
  width: 20,
  height: 20,
  strokeWidth: 1.7,
});
globalStyle(`${TitleControl}${HeadingClose} svg`, { width: 22, height: 22, strokeWidth: 1.7 });
export const DrawerFeedback = style({
  display: 'grid',
  gap: 12,
  margin: '12px 18px',
  selectors: { '&:empty': { display: 'none' } },
});

export const Scroll = style({
  minHeight: 0,
  overflowY: 'auto',
  // P794: the list only scrolls vertically. With the default overflow-x (auto) it is a sideways scroll container that
  // Android Chromium does not cross for the page's pan-y, so a left swipe on the list was cancelled and the drawer
  // stayed open (Chrome and the Android App).
  overflowX: 'hidden',
  overscrollBehavior: 'contain',
  paddingBottom: 'max(18px, env(safe-area-inset-bottom), var(--p216-bottom-obstruction, 0px))',
  scrollPaddingBottom:
    'max(18px, env(safe-area-inset-bottom), var(--p216-bottom-obstruction, 0px))',
});

export const SectionLabel = style({
  padding: '17px 15px 7px',
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 10,
  fontWeight: 800,
  letterSpacing: '0.11em',
  textTransform: 'uppercase',
});

export const GroupHeader = style({
  width: '100%',
  minHeight: 44,
  display: 'grid',
  gridTemplateColumns: '44px minmax(0, 1fr) auto',
  alignItems: 'center',
  padding: 0,
  borderRight: 0,
  borderLeft: 0,
  borderTop: '1px solid var(--bg-surface-border, #e5dbce)',
  borderBottom: '1px solid var(--bg-surface-border, #e5dbce)',
  color: 'inherit',
  background: 'var(--bg-surface-low, #fffaf3)',
  textAlign: 'left',
  cursor: 'pointer',
  // P489: the ring comes only from the keyboard marker, never the browser's own.
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': {
      outline: '2px solid #88b9e7',
      outlineOffset: -2,
      background: 'var(--bg-surface-hover, #eee5d9)',
    },
  },
  // iOS keeps :hover on the row last tapped; only a real pointer hovers.
  '@media': {
    '(hover: hover)': {
      selectors: {
        // P665: hover shades the row; only the keyboard marker draws the ring.
        '&:hover': {
          background: 'var(--bg-surface-hover, #eee5d9)',
        },
      },
    },
    '(max-width: 520px)': { minHeight: 48 },
  },
});

export const StoppedGroupHeader = style({
  boxShadow: 'inset 4px 0 0 #c9352b',
  color: '#c9352b',
});

export const GroupChevron = style({
  width: 44,
  height: '100%',
  display: 'grid',
  placeItems: 'center',
  overflow: 'hidden',
});

export const GroupLabel = style({
  overflow: 'hidden',
  fontSize: 12,
  fontWeight: 800,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const GroupCount = style({
  paddingRight: 12,
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 11,
});

export const Row = style({
  position: 'relative',
  width: '100%',
  minHeight: 66,
  borderTop: '1px solid var(--bg-surface-border, #ede4d9)',
  background: 'transparent',
});

export const RowMain = style({
  width: '100%',
  minHeight: 66,
  display: 'grid',
  gridTemplateColumns: '10px 42px minmax(0, 1fr) auto',
  gap: 9,
  alignItems: 'center',
  padding: '8px 52px 8px 8px',
  border: 0,
  color: 'inherit',
  background: 'transparent',
  textAlign: 'left',
  cursor: 'pointer',
  // P489: the ring comes only from the keyboard marker, never the browser's own.
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': {
      outline: '2px solid #88b9e7',
      outlineOffset: -2,
      background: 'var(--bg-surface-hover, #eee5d9)',
    },
  },
  // iOS keeps :hover on the row last tapped; only a real pointer hovers.
  '@media': {
    '(hover: hover)': {
      selectors: {
        // P665: hover shades the row; only the keyboard marker draws the ring.
        '&:hover': {
          background: 'var(--bg-surface-hover, #eee5d9)',
        },
      },
    },
  },
});

export const RowActions = style({
  position: 'absolute',
  zIndex: 1,
  top: 11,
  right: 4,
  width: 'var(--oysterun-session-action-trigger-target-size)',
  height: 'var(--oysterun-session-action-trigger-target-size)',
  border: 0,
  borderRadius: '50%',
  color: 'var(--tc-surface-low, #75695f)',
  background: 'transparent',
  fontSize: 14,
  letterSpacing: 1,
  cursor: 'pointer',
  selectors: {
    '&:focus-visible, &:hover, &[aria-expanded="true"]': {
      outline: 'none',
      background: 'transparent',
    },
  },
});

globalStyle(`${RowActions} > span`, {
  width: 'var(--oysterun-session-action-trigger-visual-size)',
  height: 'var(--oysterun-session-action-trigger-visual-size)',
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
});

globalStyle(`${RowActions}:hover > span, ${RowActions}[aria-expanded="true"] > span`, {
  background: 'var(--oysterun-session-action-hover)',
});

globalStyle(`${RowActions}:focus-visible > span`, {
  background: 'var(--oysterun-session-action-hover)',
  outline: '2px solid var(--oysterun-session-action-focus)',
  outlineOffset: -2,
});

export const CurrentRow = style({
  background: '#e8f0f7',
});

export const UnreadSlot = style({
  width: 10,
  height: 10,
  display: 'grid',
  placeItems: 'center',
});

export const UnreadDot = style({
  width: 9,
  height: 9,
  borderRadius: '50%',
  background: '#1687f8',
});

export const Avatar = style({
  position: 'relative',
  width: 42,
  height: 42,
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  color: '#fff',
  background: '#b96335',
  fontSize: 16,
  fontWeight: 800,
});

export const ProviderAvatar = style({
  width: '100%',
  height: '100%',
  borderRadius: 'inherit',
  objectFit: 'contain',
  background: '#fff',
});
// Provider icons sit in a circle filled with their own background (R1022-OF10..OF12): App Store icons
// at 81.65% (1.12 x 0.9^3) and the Claude icon at 72.9%, centred.
export const ProviderIconRim = style({ boxSizing: 'border-box', padding: '9.18%' });
export const ProviderIconInset = style({ boxSizing: 'border-box', padding: '13.55%' });

export const RuntimeDot = style({
  position: 'absolute',
  right: -1,
  bottom: -1,
  width: 12,
  height: 12,
  border: '2.5px solid var(--bg-surface, #fbf7ef)',
  borderRadius: '50%',
  background: '#2c9863',
});

export const RowCopy = style({ minWidth: 0 });
export const RowTitle = style({
  display: 'block',
  overflow: 'hidden',
  color: 'var(--tc-surface-normal, #302a25)',
  fontSize: 13,
  fontWeight: 700,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const RowPreview = style({
  display: 'block',
  overflow: 'hidden',
  marginTop: 4,
  color: 'var(--tc-surface-low, #746a61)',
  fontSize: 11.5,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const UnreadText = style({ fontWeight: 800, color: '#25201c' });
export const RowMeta = style({
  display: 'grid',
  justifyItems: 'end',
  gap: 5,
  color: 'var(--tc-surface-low, #8b8178)',
  fontSize: 10.5,
});
export const UnreadMeta = style({ color: '#087bed', fontWeight: 800 });
export const StatusTags = style({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: 4,
});
export const Tag = style({
  padding: '3px 6px',
  borderRadius: 999,
  color: '#3d6790',
  background: '#d9e8f5',
  fontSize: 9,
  fontWeight: 800,
});
export const TypingTag = style({
  color: '#1d4ed8',
  background: '#dbeafe',
  boxShadow: 'inset 0 0 0 1px rgb(59 130 246 / 16%)',
});
export const ResumeTag = style({ color: '#795f43', background: '#eee0cc' });
export const Unavailable = style({ color: '#8d6e5a', fontSize: 9, fontWeight: 700 });
export const ActionMenu = style({
  position: 'fixed',
  zIndex: 220,
  width: 'var(--oysterun-session-action-menu-width)',
  display: 'grid',
  gap: 4,
  padding: 'var(--oysterun-session-action-menu-padding)',
  border: '1px solid var(--bg-surface-border, #d8cec1)',
  borderRadius: 'var(--oysterun-session-action-menu-radius)',
  color: 'var(--tc-surface-normal, #302a25)',
  background: 'var(--bg-surface, #fbf7ef)',
  boxShadow: '0 12px 34px rgb(36 28 21 / 20%)',
});
export const ActionMenuButton = style({
  minHeight: 'var(--oysterun-session-action-row-min-height)',
  display: 'grid',
  gridTemplateColumns: 'var(--oysterun-session-action-icon-size) minmax(0, 1fr)',
  gap: 'var(--oysterun-session-action-gap)',
  alignItems: 'center',
  padding: '0 var(--oysterun-session-action-inline-padding)',
  border: 0,
  borderRadius: 10,
  color: 'inherit',
  background: 'transparent',
  fontSize: 'var(--oysterun-session-action-label-size)',
  fontWeight: 700,
  textAlign: 'left',
  cursor: 'pointer',
  // P665: hover shades the item; only the keyboard marker draws the ring.
  outline: 'none',
  selectors: {
    '&[data-oysterun-sidebar-keyboard-focus="true"]': {
      outline: '2px solid var(--oysterun-session-action-focus)',
      outlineOffset: -2,
      background: 'var(--oysterun-session-action-hover)',
    },
    '&:disabled': {
      color: 'var(--tc-surface-low, #918b84)',
      cursor: 'not-allowed',
    },
  },
  // iOS keeps :hover on the item last tapped; only a real pointer hovers.
  '@media': {
    '(hover: hover)': {
      selectors: { '&:hover': { background: 'var(--oysterun-session-action-hover)' } },
    },
  },
});
// P429: Stop is red, as on the Sessions page (.session-row-menu-action.danger).
export const ActionMenuButtonDanger = style({
  color: '#a13c31',
});
export const ActionMenuIcon = style({
  width: 'var(--oysterun-session-action-icon-size)',
  height: 'var(--oysterun-session-action-icon-size)',
  display: 'grid',
  placeItems: 'center',
  color: 'var(--tc-surface-low, #75695f)',
});
globalStyle(`${ActionMenuButtonDanger} ${ActionMenuIcon}`, { color: '#a13c31' });
export const ActionMenuLabel = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const ActionMenuUnavailableReason = style({
  overflow: 'visible',
  textOverflow: 'clip',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  lineHeight: 1.35,
  paddingBlock: 8,
});
export const ActionMenuReason = style({
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
});
export const Error = style({ padding: 18, display: 'grid', gap: 12 });
export const Placeholder = style({ opacity: 0.55, pointerEvents: 'none' });
