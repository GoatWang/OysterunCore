import { globalStyle, keyframes, style } from '@vanilla-extract/css';

export const Root = style({
  flex: '1 1 0',
  minWidth: 0,
  minHeight: 0,
  width: '100%',
  height: '100%',
  // P587: the toolbar rows stay on top and only the file area below scrolls.
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  color: 'var(--tc-surface-normal, #271c12)',
  background:
    'radial-gradient(circle at top left, rgb(255 255 255 / 80%), transparent 32%), radial-gradient(circle at bottom right, rgb(203 158 112 / 18%), transparent 28%), linear-gradient(180deg, #f8f3ea 0%, #f2eadf 100%)',
  backgroundAttachment: 'fixed',
  fontFamily: '"Avenir Next", "Segoe UI Variable", sans-serif',
});

// ROUND_20261028: the header and the connection/notification rows stay at the top together, in
// order; only the content below scrolls. (The header alone was sticky, so the rows scrolled under it.)
export const TopBar = style({
  position: 'relative',
  zIndex: 3,
  flex: 'none',
  // An opaque backdrop (the page's top colour): scrolled content does not show through the
  // translucent header and rows; their own styles are unchanged.
  background: '#f8f3ea',
});

const PHONE = '(max-width: 599px), (max-height: 479px)';
const ink = 'var(--tc-surface-normal, #271c12)';
const inkSoft = 'var(--tc-surface-low, #7a6651)';
const line = 'rgb(62 47 31 / 12%)';
const lineStrong = 'rgb(62 47 31 / 24%)';

// P587 (Owner-approved design): one 54 px toolbar row — back, file name over its path, Rendered|Raw, Edit,
// search and ⋯. The file details and Copy/Download/Insert actions live in the ⋯ menu.
export const Header = style({
  // Above the connection row (z-index 29) so the ⋯ menu is not covered by it.
  position: 'relative',
  zIndex: 30,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minHeight: 54,
  padding: '0 8px 0 12px',
  borderBottom: `1px solid ${line}`,
  background: 'linear-gradient(#f8efe6, #f7f0e9)',
});

export const BackButton = style({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  width: 40,
  height: 40,
  padding: 0,
  border: 0,
  borderRadius: 12,
  color: 'inherit',
  background: 'rgb(39 28 18 / 6%)',
  fontSize: 18,
  fontWeight: 700,
  cursor: 'pointer',
});

export const NameBlock = style({ flex: '1 1 auto', minWidth: 0, display: 'grid', gap: 1 });
export const Title = style({
  margin: 0,
  overflow: 'hidden',
  fontSize: 15,
  fontWeight: 700,
  lineHeight: 1.35,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
// The path keeps its end (the file's folder) visible when it is cut.
export const Subtitle = style({
  minWidth: 0,
  margin: 0,
  overflow: 'hidden',
  color: inkSoft,
  fontSize: 12,
  lineHeight: 1.4,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  direction: 'rtl',
  textAlign: 'left',
});

export const Separator = style({ flex: 'none', width: 1, height: 20, margin: '0 2px', background: lineStrong });
export const Grow = style({ flex: '1 1 auto', minWidth: 0 });

export const Segmented = style({
  display: 'inline-flex',
  flex: 'none',
  padding: 2,
  borderRadius: 9,
  background: 'rgb(62 47 31 / 7%)',
});
export const ModeButton = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  padding: '0 11px',
  border: 0,
  borderRadius: 7,
  color: inkSoft,
  background: 'transparent',
  font: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
});
export const ActiveModeButton = style([
  ModeButton,
  { color: ink, background: '#fff', boxShadow: '0 1px 2px rgb(43 27 12 / 18%)' },
]);

export const ToolButton = style({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 32,
  minWidth: 32,
  padding: '0 8px',
  border: '1px solid transparent',
  borderRadius: 9,
  color: ink,
  background: 'transparent',
  font: 'inherit',
  fontSize: 13.5,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  selectors: {
    '&:hover': { background: 'rgb(62 47 31 / 7%)' },
    '&:disabled': { cursor: 'default', opacity: 0.45, background: 'transparent' },
    '&:focus-visible': { outline: '2px solid #88b9e7', outlineOffset: 2 },
  },
});
export const ActiveToolButton = style([ToolButton, { background: 'rgb(62 47 31 / 7%)' }]);

export const MenuAnchor = style({ position: 'relative', flex: 'none' });
export const Menu = style({
  position: 'absolute',
  zIndex: 6,
  top: 'calc(100% + 6px)',
  right: 0,
  minWidth: 220,
  maxWidth: 'min(360px, calc(100vw - 24px))',
  padding: 6,
  border: `1px solid ${lineStrong}`,
  borderRadius: 12,
  background: '#fffdfa',
  boxShadow: '0 14px 40px rgb(43 27 12 / 18%)',
});
export const MenuItem = style({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: '8px 10px',
  border: 0,
  borderRadius: 8,
  color: ink,
  background: 'transparent',
  font: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  textAlign: 'left',
  cursor: 'pointer',
  selectors: {
    '&:hover': { background: 'rgb(62 47 31 / 6%)' },
    '&:disabled': { cursor: 'default', opacity: 0.5, background: 'transparent' },
  },
});
export const MenuInfo = style({
  display: 'grid',
  gap: 2,
  margin: '4px 0 0',
  padding: '8px 10px 4px',
  borderTop: `1px solid ${line}`,
  color: inkSoft,
  fontSize: 12.5,
  lineHeight: 1.45,
  overflowWrap: 'anywhere',
});

// The phone's second row: Rendered|Raw and the Edit icon; the search replaces it while open.
export const SubRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 44,
  padding: '0 10px',
  borderBottom: `1px solid ${line}`,
  background: '#fbf6ef',
});

// VS Code-style search: floats at the top right of the file area and stays while it scrolls.
export const FindDock = style({ position: 'sticky', zIndex: 2, top: 0, height: 0 });
export const Find = style({
  position: 'absolute',
  top: 10,
  right: 18,
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: '4px 4px 4px 10px',
  border: `1px solid ${lineStrong}`,
  borderRadius: 12,
  background: '#fffdfa',
  boxShadow: '0 10px 30px rgb(43 27 12 / 16%)',
});
export const FindRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minHeight: 48,
  padding: '0 6px 0 10px',
  borderBottom: `1px solid ${line}`,
  background: '#fffdfa',
});
export const SearchInput = style({
  width: 210,
  height: 30,
  padding: 0,
  border: 0,
  outline: 0,
  color: 'inherit',
  background: 'transparent',
  font: 'inherit',
  fontSize: 14,
  '@media': {
    [PHONE]: {
      flex: '1 1 auto',
      width: 'auto',
      minWidth: 0,
      height: 36,
      padding: '0 10px',
      border: '1px solid var(--accent, #b96335)',
      borderRadius: 10,
      fontSize: 16,
    },
  },
});
export const SearchCount = style({
  minWidth: 58,
  padding: '0 6px',
  color: inkSoft,
  fontSize: 12.5,
  textAlign: 'center',
  whiteSpace: 'nowrap',
  '@media': { [PHONE]: { minWidth: 0, padding: '0 4px' } },
});
export const FindButton = style([
  ToolButton,
  { height: 30, minWidth: 30, padding: 0, '@media': { [PHONE]: { height: 38, minWidth: 38 } } },
]);
export const ActiveFindButton = style([
  FindButton,
  { color: 'var(--accent-strong, #8e451f)', background: 'rgb(185 99 53 / 12%)', borderColor: 'rgb(185 99 53 / 35%)' },
]);
export const FindDoneButton = style([FindButton, { padding: '0 8px', fontWeight: 700 }]);

// Edit: Save and Cancel sit in a bar under the toolbar; the textarea fills the page.
export const EditBar = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minHeight: 44,
  padding: '0 12px',
  borderBottom: `1px solid ${line}`,
  background: '#fbf3e9',
  fontSize: 13.5,
});
export const EditBarNote = style({ color: inkSoft });

export const Body = style({
  boxSizing: 'border-box',
  flex: '1 1 auto',
  minWidth: 0,
  minHeight: 0,
  overflow: 'auto',
  WebkitOverflowScrolling: 'touch',
  // P597: a pinch here zooms the content (previewContentZoom), never the page.
  touchAction: 'pan-x pan-y',
  background: 'var(--panel-strong, #fffdfa)',
});
export const Button = style({
  height: 32,
  padding: '0 14px',
  border: `1px solid ${lineStrong}`,
  borderRadius: 9,
  color: 'inherit',
  background: '#fffdfa',
  font: 'inherit',
  fontSize: 13.5,
  fontWeight: 700,
  textAlign: 'center',
  cursor: 'pointer',
  selectors: {
    '&:disabled': { cursor: 'default', opacity: 0.55 },
    '&:focus-visible': { outline: '2px solid #88b9e7', outlineOffset: 2 },
  },
});
export const PrimaryButton = style([
  Button,
  { borderColor: 'var(--accent, #b96335)', background: 'var(--accent, #b96335)', color: '#fff' },
]);

export const Status = style({
  minWidth: 0,
  margin: 18,
  padding: '9px 11px',
  borderRadius: 8,
  color: '#2d6d38',
  background: '#e8f6ea',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
});
export const ErrorStatus = style([Status, { color: '#8d2424', background: '#fdeaea' }]);

export const Content = style({
  display: 'grid',
  gap: 12,
  minWidth: 0,
  overflowX: 'clip',
  padding: '22px 32px 40px',
  '@media': { [PHONE]: { padding: '16px 16px 40px' } },
});
export const Card = style({ minWidth: 0, maxWidth: '100%' });
export const RawLines = style({ display: 'flex', minWidth: 0, overflowX: 'auto' });
export const LineNumbers = style({
  flex: 'none',
  margin: 0,
  paddingRight: 16,
  color: '#b3a493',
  textAlign: 'right',
  userSelect: 'none',
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  fontSize: 13,
  lineHeight: 1.65,
});
export const Raw = style({
  flex: '1 1 auto',
  margin: 0,
  whiteSpace: 'pre',
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  fontSize: 13,
  lineHeight: 1.65,
});
export const Code = style([
  Raw,
  { minWidth: 'max-content', padding: 16, borderRadius: 10, color: '#e6edf5', background: '#111822' },
]);
export const Empty = style({ padding: 18, color: '#7a6651', textAlign: 'center' });
export const Edit = style({
  display: 'grid',
  margin: '-22px -32px -40px',
  '@media': { [PHONE]: { margin: '-16px -16px -40px' } },
});
export const Textarea = style({
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 'calc(100dvh - 140px)',
  padding: '18px 24px',
  border: 0,
  outline: 0,
  color: 'inherit',
  background: '#fffdfa',
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  fontSize: 13,
  lineHeight: 1.65,
  resize: 'none',
});
export const HtmlShell = style({
  minHeight: 520,
  overflow: 'hidden',
  border: `1px solid ${line}`,
  borderRadius: 10,
  background: '#fff',
});
export const HtmlFrame = style({
  display: 'block',
  width: '100%',
  height: '78vh',
  minHeight: 520,
  border: 0,
});
// Images open fitted to the width (P587); zoom is the browser's own.
export const ImageShell = style({ display: 'flex', justifyContent: 'center', minWidth: 0 });
export const Image = style({
  display: 'block',
  width: 'auto',
  height: 'auto',
  maxWidth: '100%',
  objectFit: 'contain',
});

// ROUND_20261028 design 2: normal block flow, not a grid. The Chat Markdown renderer leaves
// plain lines unwrapped (joined by <br/>), and as grid items every text run and search
// highlight became its own full-width row. Blocks keep the former 8 px gap; each <br/> ends
// its line (the grid-era rule hiding a <br/> after a link would now join two lines).
// P651: `div.markdown-doc` so this wins over the Mail and standalone-preview `.markdown-doc { display: grid }`
// rules of the wrapper around File Preview (same specificity, loaded later).
globalStyle(`${Content} div.markdown-doc`, {
  display: 'block',
  lineHeight: 'normal',
  maxWidth: '100%',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
});
globalStyle(`${Content} .markdown-doc pre`, { maxWidth: '100%', overflow: 'auto' });
globalStyle(`${Content} .markdown-doc h1`, {
  margin: 0,
  fontSize: 28,
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.03em',
});
globalStyle(`${Content} .markdown-doc [data-md='#']`, {
  margin: 0,
  fontSize: 28,
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.03em',
});
globalStyle(`${Content} .markdown-doc p`, { margin: 0 });
// Blocks keep the former 8 px grid gap (after the margin resets above, which they override).
globalStyle(
  `${Content} .markdown-doc > :is(h1, h2, h3, h4, h5, h6, p, ul, ol, pre, blockquote, table, hr, div, [data-md])`,
  { marginTop: 8, marginBottom: 8 }
);
globalStyle(`${Content} .markdown-doc > :first-child`, { marginTop: 0 });
globalStyle(`${Content} .markdown-doc > :last-child`, { marginBottom: 0 });
globalStyle(`${Content} .markdown-doc a`, {
  color: '#2e5a90',
  textDecoration: 'underline',
  textUnderlineOffset: 2,
});
globalStyle(`${Content} mark.pf-match`, {
  padding: '0 2px',
  color: '#111',
  background: '#ffd54f',
  borderRadius: 2,
});
globalStyle(`${Content} mark.pf-current`, {
  color: '#111',
  background: '#ff9800',
  boxShadow: '0 0 0 2px rgb(255 152 0 / 45%)',
});
globalStyle(`${Content} [data-oysterun-preview-search-match='true']`, {
  padding: '0 2px',
  color: '#111',
  background: '#ffd54f',
  borderRadius: 2,
});
globalStyle(`${Content} [data-oysterun-preview-search-current='true']`, {
  background: '#ff9800',
  boxShadow: '0 0 0 2px rgb(255 152 0 / 45%)',
});

// The standalone Preview sits inside the original `.p273-mail` styles, whose generic `button { font: inherit }` and
// `button { padding: 1px 6px }` rules would otherwise resize the shared toolbar (P587: one design in both entry points).
const toolbarButtonFonts: Array<[string, { fontSize: number; fontWeight: number; padding: string | number }]> = [
  [BackButton, { fontSize: 18, fontWeight: 700, padding: 0 }],
  [ModeButton, { fontSize: 13, fontWeight: 600, padding: '0 11px' }],
  [ToolButton, { fontSize: 13.5, fontWeight: 600, padding: '0 8px' }],
  [FindButton, { fontSize: 13.5, fontWeight: 600, padding: 0 }],
  [FindDoneButton, { fontSize: 13.5, fontWeight: 700, padding: '0 8px' }],
  [MenuItem, { fontSize: 14, fontWeight: 600, padding: '8px 10px' }],
  [Button, { fontSize: 13.5, fontWeight: 700, padding: '0 14px' }],
];
for (const [className, font] of toolbarButtonFonts) {
  globalStyle(`.p273-mail ${className}`, { ...font, fontFamily: 'inherit', lineHeight: 'normal' });
}
globalStyle(`.p273-mail ${SearchInput}:focus`, { boxShadow: 'none' });

// P588: PDF — pages on a warm grey canvas, one after another, fitted to the width (design pv-pdf-*).
// P597: the page column is as wide as its pages; magnified (previewContentZoom) it scrolls sideways from the left edge.
export const PdfContent = style({ width: 'max-content', minWidth: '100%', minHeight: '100%', background: '#e9e1d4' });
export const PdfBody = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 18,
  boxSizing: 'border-box',
  width: 'max-content',
  minWidth: '100%',
  minHeight: '100%',
  padding: '18px 18px 40px',
});
export const PdfPage = style({
  position: 'relative',
  flex: 'none',
  background: '#fff',
  boxShadow: '0 2px 10px rgb(43 27 12 / 18%)',
});
export const PdfCanvas = style({ display: 'block' });
export const PdfTextLayer = style({
  position: 'absolute',
  inset: 0,
  overflow: 'hidden',
  lineHeight: 1,
  textAlign: 'initial',
  WebkitTextSizeAdjust: 'none',
  transformOrigin: '0 0',
});
// pdf.js text layer spans (pdf_viewer.css): invisible, selectable text over the drawn page.
globalStyle(`${PdfTextLayer} :is(span, br)`, {
  position: 'absolute',
  color: 'transparent',
  whiteSpace: 'pre',
  cursor: 'text',
  transformOrigin: '0% 0%',
});
globalStyle(`${PdfTextLayer} span.markedContent`, { top: 0, height: 0 });
// pdf.js appends its text-measuring canvas to <body> and hides it with pdf_viewer.css. Without this rule the inline
// canvas adds a line under the app, so the phone PDF page scrolls 20px and the header leaves the screen (W6A).
globalStyle('.hiddenCanvasElement', {
  position: 'absolute',
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  display: 'none',
});
globalStyle(`${PdfTextLayer} mark.pf-match`, {
  padding: 0,
  color: 'transparent',
  background: 'rgb(255 213 79 / 55%)',
  borderRadius: 2,
});
globalStyle(`${PdfTextLayer} mark.pf-current`, {
  background: 'rgb(255 152 0 / 60%)',
  boxShadow: '0 0 0 2px rgb(255 152 0 / 45%)',
});
export const PdfPagePlaceholder = style({
  position: 'absolute',
  inset: 0,
  display: 'grid',
  placeItems: 'center',
  color: '#a89a89',
  fontSize: 13,
});
export const PdfStatus = style({ padding: 24, color: '#7a6651', fontSize: 14 });
export const PdfLoadBar = style({
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0,
  height: 3,
  overflow: 'hidden',
  background: 'rgb(185 99 53 / 15%)',
  '::after': {
    content: '""',
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '38%',
    background: 'var(--accent, #b96335)',
    animation: `${keyframes({ from: { left: '-38%' }, to: { left: '100%' } })} 1.2s ease-in-out infinite`,
  },
});
// The page box: "2 / 6", the number editable to jump.
export const PageBox = style({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  gap: 4,
  fontSize: 13,
  fontWeight: 600,
  whiteSpace: 'nowrap',
});
export const PageInput = style({
  width: 36,
  height: 28,
  padding: 0,
  border: `1px solid ${lineStrong}`,
  borderRadius: 7,
  color: 'inherit',
  background: '#fffdfa',
  font: 'inherit',
  textAlign: 'center',
  '@media': { [PHONE]: { fontSize: 16 } },
});
export const KindBadge = style({
  marginLeft: 6,
  padding: '1px 6px',
  borderRadius: 6,
  color: inkSoft,
  background: 'rgb(62 47 31 / 7%)',
  fontSize: 11.5,
  fontWeight: 700,
  verticalAlign: 1,
});
