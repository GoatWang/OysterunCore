import { RecipeVariants, recipe } from '@vanilla-extract/recipes';
import { globalStyle, style } from '@vanilla-extract/css';
import { DefaultReset, config } from 'folds';

export const TimelineScrollBoundary = style({
  overscrollBehaviorY: 'contain',
});

// Drawn from the keyboard marker: the browser's own keyboard-focus test is false after a mouse action.
globalStyle('[data-oysterun-message-keyboard-focus="true"]', {
  outline: '3px solid #6e9ed1',
  outlineOffset: '-3px',
  borderRadius: config.radii.R300,
});

export const TimelineFloat = recipe({
  base: [
    DefaultReset,
    {
      position: 'absolute',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: 1,
      minWidth: 'max-content',
    },
  ],
  variants: {
    position: {
      Top: {
        top: config.space.S400,
      },
      Bottom: {
        bottom: config.space.S400,
      },
      BottomEnd: {
        right: config.space.S400,
        bottom: config.space.S400,
        left: 'auto',
        transform: 'none',
      },
    },
  },
  defaultVariants: {
    position: 'Top',
  },
});

export type TimelineFloatVariants = RecipeVariants<typeof TimelineFloat>;
