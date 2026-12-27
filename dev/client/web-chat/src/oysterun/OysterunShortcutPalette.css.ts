import { globalStyle, style } from '@vanilla-extract/css';
import {
  SAFE_AREA_BOTTOM,
  SAFE_AREA_LEFT,
  SAFE_AREA_RIGHT,
  SAFE_AREA_TOP,
} from './OysterunSafeArea';

export const Backdrop = style({
  boxSizing: 'border-box',
  position: 'fixed',
  zIndex: 300,
  inset: 0,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  padding: `calc(42px + ${SAFE_AREA_TOP}) calc(16px + ${SAFE_AREA_RIGHT}) calc(16px + ${SAFE_AREA_BOTTOM}) calc(16px + ${SAFE_AREA_LEFT})`,
  border: 0,
  background: 'rgb(36 28 21 / 8%)',
});

export const BackdropHit = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  padding: 0,
  border: 0,
  background: 'transparent',
  cursor: 'default',
});

export const Dialog = style({
  position: 'relative',
  zIndex: 1,
  margin: 0,
  padding: 0,
  width: 522,
  maxWidth: `calc(100vw - 32px - ${SAFE_AREA_LEFT} - ${SAFE_AREA_RIGHT})`,
  maxHeight: `calc(100dvh - 84px - ${SAFE_AREA_TOP} - ${SAFE_AREA_BOTTOM})`,
  display: 'grid',
  gridTemplateRows: 'auto minmax(0, 1fr) auto',
  overflow: 'hidden',
  border: '1px solid var(--bg-surface-border, #d8cec1)',
  borderRadius: 13,
  color: 'var(--tc-surface-normal, #302a25)',
  background: 'var(--bg-surface, #fbf7ef)',
  boxShadow: '0 18px 48px rgb(36 28 21 / 20%)',
  textAlign: 'left',
  '@media': {
    '(max-width: 520px)': {
      width: `calc(100vw - 2px - ${SAFE_AREA_LEFT} - ${SAFE_AREA_RIGHT})`,
      maxWidth: 'none',
      maxHeight: `calc(100dvh - 96px - ${SAFE_AREA_TOP} - ${SAFE_AREA_BOTTOM})`,
      borderRadius: 10,
    },
  },
});

export const SearchWrap = style({ padding: 14 });
export const Search = style({
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 46,
  padding: '0 14px 0 46px',
  border: '2px solid var(--bg-surface-border, #d8cec1)',
  borderRadius: 8,
  outline: 'none',
  color: 'inherit',
  background: 'var(--bg-surface-low, #fffaf3)',
  font: 'inherit',
  fontSize: 15,
  selectors: {
    '&:focus': { borderColor: '#7da6d9', boxShadow: '0 0 0 1px #7da6d9' },
  },
});
export const SearchIcon = style({
  position: 'absolute',
  width: 19,
  height: 19,
  margin: '14px 0 0 16px',
  pointerEvents: 'none',
});

export const List = style({
  minHeight: 90,
  overflowY: 'auto',
  padding: '0 14px 14px',
  overscrollBehavior: 'contain',
});

export const Row = style({
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 44,
  display: 'grid',
  gridTemplateColumns: '28px minmax(0, 1fr) auto',
  gap: 10,
  alignItems: 'center',
  padding: '7px 10px',
  border: 0,
  borderRadius: 9,
  color: 'inherit',
  background: 'transparent',
  textAlign: 'left',
  cursor: 'pointer',
  selectors: {
    '&[data-selected="true"]': { background: '#adc2e8' },
    '&:focus-visible': { outline: '2px solid #6e9ed1', outlineOffset: -2 },
  },
});
// ROUND_20261028 design 1 (Owner Q1 A): Session rows carry the sidebar's provider avatar at 34 px and
// sit under the sidebar's Tag group headings; command rows are unchanged.
export const SessionRow = style({ minHeight: 50, gridTemplateColumns: '34px minmax(0, 1fr) auto' });
export const GroupHeading = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '4px 12px',
  color: 'var(--tc-surface-normal, #29231f)',
  fontSize: 12,
  fontWeight: 800,
  userSelect: 'none',
});
export const GroupHeadingDivider = style({
  marginTop: 6,
  paddingTop: 12,
  borderTop: '1px solid var(--bg-surface-border, #e5dbce)',
});
export const GroupLabel = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const GroupCount = style({
  paddingLeft: 8,
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 11,
  fontWeight: 400,
});
export const Avatar = style({
  position: 'relative',
  width: 34,
  height: 34,
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  background: '#b96335',
});
export const ProviderAvatar = style({
  width: '100%',
  height: '100%',
  borderRadius: 'inherit',
  objectFit: 'contain',
  background: '#fff',
});
// The sidebar's icon insets (R1022-OF10..OF12), as fractions of the circle.
export const ProviderIconRim = style({ boxSizing: 'border-box', padding: '9.18%' });
export const ProviderIconInset = style({ boxSizing: 'border-box', padding: '13.55%' });
export const RunningDot = style({
  position: 'absolute',
  right: -1,
  bottom: -1,
  width: 11,
  height: 11,
  boxSizing: 'border-box',
  border: '2px solid var(--bg-surface, #fbf7ef)',
  borderRadius: '50%',
  background: '#2c9863',
});
export const DangerRow = style({ color: '#a13c31' });
export const ConfirmDanger = style({ background: '#e0a8aa' });
export const Glyph = style({
  width: 26,
  height: 26,
  display: 'grid',
  placeItems: 'center',
  fontSize: 19,
  lineHeight: 1,
});
export const RowCopy = style({ minWidth: 0, display: 'grid', gap: 3 });
export const RowTitle = style({
  overflow: 'hidden',
  fontSize: 15.5,
  lineHeight: 1.2,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const RowDetail = style({
  overflow: 'hidden',
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 12,
  lineHeight: 1.2,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
export const RowMeta = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 6,
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 11,
});
export const Pill = style({
  padding: '3px 7px',
  borderRadius: 999,
  color: '#795f43',
  background: '#eee0cc',
  fontWeight: 700,
});
export const CurrentPill = style({ color: '#356d9d', background: '#d9e8f5' });
export const Key = style({
  padding: '2px 6px',
  border: '1px solid var(--bg-surface-border, #cfc5b8)',
  borderRadius: 5,
  background: 'var(--bg-surface-low, #f4efe7)',
  boxShadow: '0 1px 0 rgb(36 28 21 / 12%)',
  whiteSpace: 'nowrap',
});
export const Empty = style({
  padding: '28px 14px',
  color: 'var(--tc-surface-low, #75695f)',
  textAlign: 'center',
});
export const Footer = style({
  minHeight: 38,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexWrap: 'wrap',
  gap: 6,
  padding: '5px 12px',
  borderTop: '1px solid var(--bg-surface-border, #d8cec1)',
  color: 'var(--tc-surface-low, #75695f)',
  fontSize: 11.5,
});

globalStyle(`${SearchIcon} circle, ${SearchIcon} path`, {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
});
