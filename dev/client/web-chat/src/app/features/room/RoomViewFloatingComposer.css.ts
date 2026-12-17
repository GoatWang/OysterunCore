import { globalStyle, style } from '@vanilla-extract/css';
import { color, config } from 'folds';
import { Editor } from '../../components/editor/Editor.css';
import { RoomViewTyping } from './RoomViewTyping.css';

// P409 (Owner Q1 A, Q2 A): the Chat composer floats over the timeline inside the Chat page, not over the whole screen.
// RoomTimeline sets this variable to the floating layer's height (gap included) and keeps the last message, Jump to
// Latest and the message navigation above it.
export const FLOATING_COMPOSER_HEIGHT_VAR = '--oysterun-floating-composer-height';

export const FloatingComposerPage = style({
  position: 'relative',
});

// The layer itself is transparent and lets touches through; only its visible parts take them.
export const FloatingComposerLayer = style({
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 2,
  pointerEvents: 'none',
});

export const FloatingComposerInset = style({
  padding: `0 ${config.space.S400}`,
  pointerEvents: 'none',
});

// Space below the composer: safe area + 10 px (iPhone App 44 px, elsewhere 10 px); 10 px while the input has focus,
// that is right above the on-screen keyboard, plus any native keyboard-lift when WKScrollView has no bottom inset for a
// floating hardware-keyboard accessory bar (P677). Focus, not keyboard height, decides the base gap (P048). In iPhone
// Safari the focused gap also holds the reserve under Safari's floating address pill (F3, OysterunSafariPillReserve).
export const FloatingComposerGap = style({
  height: 'calc(env(safe-area-inset-bottom, 0px) + 10px)',
  transition: 'height 250ms ease-out',
  selectors: {
    [`${FloatingComposerLayer}:has([data-slate-editor="true"]:focus) &`]: {
      height:
        'calc(10px + var(--oysterun-composer-keyboard-lift, 0px) + var(--oysterun-safari-pill-reserve, 0px))',
    },
  },
});

globalStyle(
  `${FloatingComposerLayer} > :not(${FloatingComposerInset}):not(${FloatingComposerGap}), ${FloatingComposerInset} > *`,
  {
    pointerEvents: 'auto',
  }
);

// R1025-F10 (Owner A): in the floating layer the typing line takes its own row above the card instead of hanging
// over it, so the layer height includes it: Jump to Latest and the message arrows stay 12 px above it, and the last
// message's bottom space clears it.
globalStyle(`${FloatingComposerLayer} ${RoomViewTyping}`, {
  position: 'relative',
});

globalStyle(`${FloatingComposerLayer} ${Editor}`, {
  boxShadow: `inset 0 0 0 ${config.borderWidth.B300} ${color.SurfaceVariant.ContainerLine}, 0 6px 18px rgba(39, 28, 18, 0.14), 0 1px 3px rgba(39, 28, 18, 0.1)`,
});

globalStyle(`.prism-dark ${FloatingComposerLayer} ${Editor}`, {
  boxShadow: `inset 0 0 0 ${config.borderWidth.B300} ${color.SurfaceVariant.ContainerLine}, 0 6px 18px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.35)`,
});
