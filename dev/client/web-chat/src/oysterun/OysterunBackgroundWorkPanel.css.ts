// P348 R4: Claude's background work panel in the typing-row position (confirmed design v3).
import { keyframes, style } from '@vanilla-extract/css';
import { DefaultReset, color, config, toRem } from 'folds';

const SlideUpAnime = keyframes({
  from: { transform: 'translateY(100%)' },
  to: { transform: 'translateY(0)' },
});

export const Panel = style([
  DefaultReset,
  {
    width: '100%',
    flexShrink: 0,
    backgroundColor: color.Surface.Container,
    color: color.Surface.OnContainer,
    borderTop: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
    animation: `${SlideUpAnime} 100ms ease-in-out`,
    maxHeight: '50vh',
    overflowY: 'auto',
  },
]);

export const MainRow = style({
  padding: `0 ${config.space.S300} 0 ${config.space.S500}`,
  minHeight: toRem(44),
});

// Stop all (design v3): red underlined text with no box, border or background; an invisible ::before keeps the
// hit area at least 44x44 for touch; keyboard focus thickens the underline instead of drawing a box.
export const StopAllLink = style([
  DefaultReset,
  {
    position: 'relative',
    flexShrink: 0,
    minHeight: toRem(28),
    padding: `0 ${config.space.S300}`,
    display: 'inline-flex',
    alignItems: 'center',
    background: 'none',
    border: 'none',
    color: color.Critical.Main,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    textDecoration: 'underline',
    textDecorationThickness: toRem(1),
    textUnderlineOffset: toRem(3),
    selectors: {
      '&::before': {
        content: '""',
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: `max(100%, ${toRem(44)})`,
        height: toRem(44),
        transform: 'translate(-50%, -50%)',
      },
      '&:focus-visible': {
        outline: 'none',
        textDecorationThickness: toRem(3),
      },
    },
  },
]);

export const MainText = style({
  flexGrow: 1,
  minWidth: 0,
});

export const TouchButton = style({
  minHeight: toRem(44),
  minWidth: toRem(44),
});

export const CountToggle = style([
  DefaultReset,
  {
    minHeight: toRem(44),
    padding: `0 ${config.space.S200}`,
    display: 'inline-flex',
    alignItems: 'center',
    gap: config.space.S100,
    background: 'none',
    border: 'none',
    color: color.Primary.Main,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
]);

export const TaskList = style({
  paddingBottom: config.space.S100,
});

export const TaskRow = style({
  minHeight: toRem(44),
  padding: `0 ${config.space.S300} 0 ${config.space.S500}`,
  borderTop: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
  transition: 'opacity 400ms ease-in-out',
});

export const TaskRowFading = style({
  opacity: 0.35,
});

export const TaskToggle = style([
  DefaultReset,
  {
    flexGrow: 1,
    minWidth: 0,
    minHeight: toRem(44),
    display: 'flex',
    alignItems: 'center',
    gap: config.space.S200,
    background: 'none',
    border: 'none',
    color: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  },
]);

export const KindChip = style({
  flexShrink: 0,
  padding: `${toRem(1)} ${config.space.S200}`,
  borderRadius: config.radii.R300,
  backgroundColor: color.Secondary.Container,
  color: color.Secondary.OnContainer,
  display: 'inline-flex',
  alignItems: 'center',
  gap: config.space.S100,
});

export const TaskDescription = style({
  flexGrow: 1,
  minWidth: 0,
});

export const Elapsed = style({
  flexShrink: 0,
  fontVariantNumeric: 'tabular-nums',
});

export const StoppedLabel = style({
  flexShrink: 0,
  color: color.Critical.Main,
});

export const Detail = style({
  margin: `0 ${config.space.S300} ${config.space.S300} ${config.space.S500}`,
  padding: config.space.S300,
  borderRadius: config.radii.R300,
  backgroundColor: color.Surface.Container,
  border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
  display: 'flex',
  flexDirection: 'column',
  gap: config.space.S200,
});

export const DetailLabel = style({
  color: color.Surface.OnContainer,
  opacity: 0.7,
});

export const CodeBlock = style({
  margin: 0,
  padding: config.space.S200,
  borderRadius: config.radii.R300,
  backgroundColor: color.SurfaceVariant.Container,
  color: color.SurfaceVariant.OnContainer,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: toRem(12),
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  maxHeight: toRem(96),
  overflowY: 'auto',
});

export const ProseBlock = style({
  maxHeight: toRem(96),
  overflowY: 'auto',
  whiteSpace: 'pre-wrap',
});

export const MoreToggle = style([
  DefaultReset,
  {
    width: '100%',
    minHeight: toRem(44),
    padding: `0 ${config.space.S500}`,
    display: 'flex',
    alignItems: 'center',
    gap: config.space.S100,
    background: 'none',
    border: 'none',
    borderTop: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
    color: color.Primary.Main,
    cursor: 'pointer',
  },
]);

export const VisuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
});
