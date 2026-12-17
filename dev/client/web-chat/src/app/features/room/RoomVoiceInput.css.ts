import { keyframes, style } from '@vanilla-extract/css';

const pulse = keyframes({
  '0%, 100%': { opacity: 0.35, transform: 'scaleY(0.55)' },
  '50%': { opacity: 1, transform: 'scaleY(1)' },
});

export const RecordingCapsule = style({
  display: 'grid',
  gridTemplateColumns: '40px minmax(96px, 1fr) 40px',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  minWidth: 196,
  height: 48,
  padding: '4px 0',
  color: '#101010',
  boxSizing: 'border-box',
});

export const RecordingControl = style({
  width: 40,
  height: 40,
  border: 0,
  borderRadius: '50%',
  display: 'grid',
  placeItems: 'center',
  background: '#f1f1f1',
  color: '#101010',
  cursor: 'pointer',
  padding: 0,
  selectors: {
    '&:disabled': {
      opacity: 0.45,
      cursor: 'default',
    },
  },
});

export const Waveform = style({
  height: 24,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 3,
  overflow: 'hidden',
});

export const WaveformDot = style({
  width: 2,
  height: 12,
  borderRadius: 2,
  background: '#a9a9a9',
  transformOrigin: 'center',
  animation: `${pulse} 850ms ease-in-out infinite`,
});

export const StopSquare = style({
  width: 12,
  height: 12,
  borderRadius: 2,
  background: '#101010',
});

export const TranscribingStatus = style({
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  fontSize: 12,
  whiteSpace: 'nowrap',
});

export const VoiceStatus = style({
  position: 'relative',
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 74px 0 12px',
  color: '#5f6368',
  fontSize: 12,
  lineHeight: 1.35,
  whiteSpace: 'normal',
});

export const VoiceNotice = style({
  position: 'relative',
  paddingRight: 62,
  fontSize: 12,
  lineHeight: 1.35,
  color: '#c63c3c',
  margin: '4px 4px 0',
});

export const NoticeActions = style({
  position: 'absolute',
  right: 0,
  top: 0,
  display: 'flex',
  height: 16.2,
});
export const StatusActions = style({
  position: 'absolute',
  right: 4,
  top: 6.9,
  display: 'flex',
  height: 16.2,
});
export const VoiceAction = style({
  width: 29,
  height: 16.2,
  minHeight: 0,
  padding: 0,
  border: 0,
  background: 'transparent',
  color: 'inherit',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
});
