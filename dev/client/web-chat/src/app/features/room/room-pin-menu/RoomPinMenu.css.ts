import { style } from '@vanilla-extract/css';
import { config, toRem } from 'folds';
import {
  SAFE_AREA_BOTTOM,
  SAFE_AREA_LEFT,
  SAFE_AREA_RIGHT,
  SAFE_AREA_TOP,
} from '../../../../oysterun/OysterunSafeArea';

// P856: keep Pinned Messages clear of top/bottom safe-area insets and leave visible tappable
// backdrop margins on narrow phones so the header and × close button are always reachable.
export const PinMenu = style({
  boxSizing: 'border-box',
  display: 'flex',
  maxWidth: toRem(548),
  width: `calc(100vw - 16px - ${SAFE_AREA_LEFT} - ${SAFE_AREA_RIGHT})`,
  maxHeight: `calc(100dvh - max(calc(${SAFE_AREA_TOP} + 72px), var(--oysterun-pin-menu-top-clearance, 0px)) - ${SAFE_AREA_BOTTOM} - 12px)`,
});

export const PinMenuHeader = style({
  paddingLeft: config.space.S400,
  paddingRight: config.space.S200,
});

export const PinMenuCloseButton = style({
  minWidth: 44,
  minHeight: 44,
  width: 44,
  height: 44,
});

export const PinMenuContent = style({
  paddingLeft: config.space.S200,
});
