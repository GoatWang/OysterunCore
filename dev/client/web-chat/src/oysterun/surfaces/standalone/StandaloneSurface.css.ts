import { globalStyle, style } from '@vanilla-extract/css';

export const Root = style({boxSizing:'border-box',width:'100%',height:'100dvh',padding:0,overflow:'hidden',color:'#271c12',background:'linear-gradient(180deg, #f8f3ea 0%, #f2eadf 100%)',fontFamily:'"Avenir Next", "Segoe UI Variable", sans-serif'});
export const Header = style({display:'flex',alignItems:'center',justifyContent:'space-between'});
export const Heading = style({margin:0,fontSize:16});
export const Summary = style({color:'#7a6651',fontSize:13});
export const Panel = style({minWidth:0,padding:0,overflow:'visible',border:0,borderRadius:0,background:'transparent',boxShadow:'none',fontFamily:'-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, sans-serif'});
export const List = style({ display: 'block' });
export const SectionHeader = style({
  display: 'block',
  justifyContent: 'normal',
  gap: 0,
  padding: '5px 22px',
  color: '#5c534a',
  background: '#eee3d0',
  fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, sans-serif',
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '1.3px',
  textTransform: 'uppercase',
});
export const Row = style({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 92px',
  gap: 0,
  alignItems: 'start',
  width: '100%',
  minWidth: 0,
  padding: 0,
  border: 0,
  borderBottom: '1px solid rgb(60 46 28 / 10%)',
  borderRadius: 0,
  background: 'transparent',
  selectors: {
    '&:hover': { background: 'rgb(238 227 208 / 56%)' },
    '&:focus-within': { background: 'rgb(238 227 208 / 56%)' },
  },
  '@media': { '(max-width: 599px), (max-height: 479px)': { gridTemplateColumns: 'minmax(0, 1fr) 86px' } },
});
export const RowMain = style({
  display: 'grid',
  gridTemplateColumns: '44px minmax(0, 1fr)',
  gap: 10,
  alignItems: 'start',
  minWidth: 0,
  padding: '12px 10px 12px 22px',
  color: 'inherit',
  background: 'transparent',
  fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, sans-serif',
  textAlign: 'left',
  '@media': { '(max-width: 599px), (max-height: 479px)': { gap: 8, padding: '12px 10px 12px 14px' } },
});
export const Avatar = style({
  position: 'relative',
  display: 'grid',
  placeItems: 'center',
  width: 44,
  height: 44,
  borderRadius: 999,
  color: '#fff',
  background: '#287756',
});
export const AvatarUnavailable = style({ background: '#8e8478' });
export const Copy = style({ display: 'grid', gap: 3, minWidth: 0 });
export const TitleLine = style({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: 10,
  alignItems: 'center',
  minWidth: 0,
});
export const StatusPill = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 700,
  lineHeight: 1.3,
  letterSpacing: '0.01em',
  whiteSpace: 'nowrap',
  flex: '0 0 auto',
});
export const StatusPillWarning = style({
  background: '#fef3c7',
  color: '#8a5300',
  border: '1px solid rgba(180, 118, 12, 0.28)',
});
export const StatusPillError = style({
  background: '#fdeaea',
  color: '#8d2424',
  border: '1px solid rgba(141, 36, 36, 0.22)',
});
export const BindRow = style({
  display: 'flex',
  alignItems: 'center',
  minWidth: 0,
});
export const Preview = style({
  display: '-webkit-box',
  minWidth: 0,
  overflow: 'hidden',
  color: '#5c534a',
  fontSize: 13.5,
  lineHeight: 1.35,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
});
export const Details = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  minWidth: 0,
});
// P802 (Owner 2026-12-14): clickable "↗ Bind to share" link on its own row
// between the title row and the access/path meta row for unbound public/password sites.
export const StateBindLink = style({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 4px',
  margin: '-2px -4px',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: '#9a471b',
  fontFamily: 'inherit',
  fontSize: 12,
  fontWeight: 700,
  lineHeight: 1.2,
  whiteSpace: 'nowrap',
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
  textDecorationColor: 'rgba(154, 71, 27, 0.45)',
  cursor: 'pointer',
  WebkitTapHighlightColor: 'transparent',
  selectors: {
    '&:hover': {
      background: '#f6e7dc',
      textDecorationColor: '#9a471b',
    },
    '&:focus-visible': {
      outline: '2px solid #8e451f',
      outlineOffset: 2,
    },
  },
});
globalStyle(`${StateBindLink} svg`, {
  width: 13,
  height: 13,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  flex: '0 0 auto',
});
globalStyle(`${StateBindLink} span`, {
  color: 'inherit',
  fontSize: 'inherit',
  fontWeight: 'inherit',
  whiteSpace: 'nowrap',
});
export const RowActions = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  padding: '10px 10px 0 0',
});
export const ActionButton = style({
  display: 'grid',
  placeItems: 'center',
  width: 36,
  height: 36,
  padding: 0,
  border: 0,
  borderRadius: '50%',
  color: '#7f715f',
  background: 'transparent',
  cursor: 'pointer',
  selectors: {
    '&:hover': { background: 'rgb(39 28 18 / 8%)' },
    '&:focus-visible': { background: 'rgb(39 28 18 / 8%)', outline: 'none' },
    '&:disabled': { cursor: 'default', opacity: 0.5 },
  },
});

globalStyle(`${Avatar} svg`, {
  width: 24,
  height: 24,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});
globalStyle(`${TitleLine} strong`, {
  minWidth: 0,
  overflow: 'hidden',
  color: '#271c12',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: 1.2,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
globalStyle(`${Details} span`, {
  maxWidth: '100%',
  overflow: 'hidden',
  padding: '2px 7px',
  borderRadius: 999,
  color: '#7a6651',
  background: 'rgb(122 102 81 / 10%)',
  fontSize: 11,
  fontWeight: 800,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
globalStyle(`${Details} span:last-child`, {
  fontFamily: '"JetBrains Mono", "SFMono-Regular", monospace',
  fontSize: 10.5,
});
globalStyle(`${ActionButton} svg`, {
  width: 19,
  height: 19,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});
export const Path = style({ color: '#7a6651', fontSize: 12, overflowWrap: 'anywhere' });
export const Actions = style({ display: 'flex', flexWrap: 'wrap', gap: 8 });
export const Button = style({
  minHeight: 36,
  padding: '8px 12px',
  border: '1px solid rgb(62 47 31 / 14%)',
  borderRadius: 12,
  color: 'inherit',
  background: 'rgb(39 28 18 / 6%)',
  font: 'inherit',
  fontSize: 13,
  fontWeight: 700,
  cursor: 'pointer',
  selectors: { '&:disabled': { cursor: 'default', opacity: 0.5 } },
});
export const Error = style({
  marginBottom: 12,
  padding: 12,
  borderRadius: 10,
  color: '#8d2424',
  background: '#fdeaea',
  overflowWrap: 'anywhere',
});
export const Empty = style({ padding: 28, color: '#7a6651', textAlign: 'center' });
export const Feedback = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
});
export const Frame = style({boxSizing:'border-box',display:'block',width:'100%',flex:1,minHeight:520,border:'1px solid var(--border)',borderRadius:8,background:'#fff'});
