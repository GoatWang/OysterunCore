import { style } from '@vanilla-extract/css';
import { DefaultReset, config, toRem } from 'folds';

export const MessageBase = style({
  position: 'relative',
});
export const MessageBaseBubbleCollapsed = style({
  paddingTop: 0,
});

export const MessageOptionsBase = style([
  DefaultReset,
  {
    position: 'absolute',
    top: toRem(-30),
    right: 0,
    zIndex: 1,
  },
]);
export const MessageOptionsBar = style([
  DefaultReset,
  {
    padding: config.space.S100,
  },
]);

// The next row's floating actions menu extends 36px into the trailing edge.
export const DeliveryReceiptTicks = style({
  marginInlineEnd: toRem(36),
});

export const BubbleAvatarBase = style({
  paddingTop: 0,
});

export const MessageAvatar = style({
  cursor: 'pointer',
});

export const MessageQuickReaction = style({
  minWidth: toRem(32),
});

export const MessageMenuGroup = style({
  padding: config.space.S100,
});

export const MessageMenuItemText = style({
  flexGrow: 1,
});

export const ReactionsContainer = style({
  selectors: {
    '&:empty': {
      display: 'none',
    },
  },
});

export const ReactionsTooltipText = style({
  wordBreak: 'break-word',
});

// Provider message avatars are circles filled with the icon's own background (R1022-OF10..OF12); the
// container clips. App Store icons at 81.65% (1.12 x 0.9^3); the Claude icon at 72.9%, centred.
export const ProviderIconCircle = style({
  borderRadius: '50%',
});
export const ProviderIconRim = style({
  boxSizing: 'border-box',
  padding: '9.18%',
  objectFit: 'contain',
});
export const ProviderIconInset = style({
  boxSizing: 'border-box',
  padding: '13.55%',
  objectFit: 'contain',
});
