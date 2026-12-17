import { globalStyle, style } from '@vanilla-extract/css';
import { config, toRem } from 'folds';

export const HeaderTopic = style({
  ':hover': {
    cursor: 'pointer',
    opacity: config.opacity.P500,
    textDecoration: 'underline',
  },
});

export const HeaderTitle = style({
  fontSize: 'calc(1em - 0.125rem)',
});

// P577 (Owner 2026-11-15, design posts/phone-chat-header-design-20261115 A): on a phone the header stays 54 px and
// shows two lines: the Session name alone on the first (15/20 px semibold, up to the icons), and the model chip, the
// "Stopped" label or the opening status on the second. The chip is 20 px high with 12/16 px text; a transparent
// extension makes it about 32 px high to tap without a taller header. Desktop (600 px and wider) is unchanged.
// Supersedes P542's one-row phone sharing.
const phone = '(max-width: 599px)';
export const HeaderTitleColumn = style({ minWidth: 0 });
export const HeaderTitleRow = style({
  minWidth: 0,
  '@media': { [phone]: { flexWrap: 'wrap', rowGap: toRem(2) } },
});
export const HeaderSessionName = style({
  '@media': {
    [phone]: {
      flexBasis: '100%',
      fontSize: toRem(15),
      lineHeight: toRem(20),
      fontWeight: config.fontWeight.W600,
    },
  },
});
globalStyle(`${HeaderTitleRow} > [data-oysterun-model-switch-chip]`, {
  '@media': {
    [phone]: {
      position: 'relative',
      minWidth: 0,
      maxWidth: '100%',
      minHeight: toRem(20),
      height: toRem(20),
      paddingTop: 0,
      paddingBottom: 0,
    },
  },
});
globalStyle(`${HeaderTitleRow} > [data-oysterun-model-switch-chip]::after`, {
  '@media': {
    [phone]: { content: '""', position: 'absolute', inset: `${toRem(-6)} ${toRem(-8)}` },
  },
});
// P577 follow-up (Verifier 2, walk agent run): while "Opening" shows on line 2 the chip gives way, so line 2 stays one
// row (the status and the chip together do not fit beside each other at 390 px).
globalStyle(`${HeaderTitleRow}:has(> [data-oysterun-session-opening-status]) > [data-oysterun-model-switch-chip]`, {
  '@media': { [phone]: { display: 'none' } },
});
globalStyle(`${HeaderTitleRow} > [data-oysterun-model-switch-chip] > *`, {
  '@media': { [phone]: { minWidth: 0, fontSize: toRem(12), lineHeight: toRem(16) } },
});
