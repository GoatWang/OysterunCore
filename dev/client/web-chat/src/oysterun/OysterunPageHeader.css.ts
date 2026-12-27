import { globalStyle } from '@vanilla-extract/css';
import { SAFE_AREA_TOP } from './OysterunSafeArea';

// P526: every page title bar in the Chat layout (first-level pages with the sidebar toggle and second-level pages
// with ←) has the Chat title bar's height and padding: 54px below the iOS safe area, 16px left / 8px right, 8px left
// on phones (src/app/components/page/style.css.ts PageHeader). Titles keep each page's own text style. The pages'
// own topbar rules (beta.32 Host pages, Mail/Web/Browser, utilities, Explorer, Profile, Loop) predate the Chat
// layout and are 72px (64px on phones); the `html body` prefix outranks them without depending on load order.
export const OYSTERUN_PAGE_HEADER_HEIGHT = 54;
const safeAreaTop = SAFE_AREA_TOP;
const phone = '(max-width: 599px), (max-height: 479px)';

const scope = (selectors: string[]) => selectors.map((selector) => `html body ${selector}`).join(', ');
const bars = scope([
  '.oysterun-shared-host-shell .topbar',
  '.p273-mail .topbar',
  '.oysterun-utility-surface .utility-topbar',
  '.oysterun-explorer-topbar',
  '.oysterun-profile-topbar',
  '.oysterun-loop-topbar',
  // P542: the in-Session File Preview bar.
  '.oysterun-preview-topbar',
]);

globalStyle(bars, {
  boxSizing: 'border-box',
  flex: '0 0 auto',
  height: `calc(${OYSTERUN_PAGE_HEADER_HEIGHT}px + ${safeAreaTop})`,
  minHeight: `calc(${OYSTERUN_PAGE_HEADER_HEIGHT}px + ${safeAreaTop})`,
  padding: `${safeAreaTop} 8px 0 16px`,
  '@media': { [phone]: { paddingLeft: 8 } },
});

// The same pages size their grid rows and offsets from these variables.
globalStyle(scope(['.oysterun-shared-host-shell', '.p273-mail']), {
  vars: { '--topbar-height': `${OYSTERUN_PAGE_HEADER_HEIGHT}px` },
});
globalStyle(scope(['.oysterun-utility-surface']), {
  vars: { '--utility-topbar-height': `${OYSTERUN_PAGE_HEADER_HEIGHT}px` },
});
