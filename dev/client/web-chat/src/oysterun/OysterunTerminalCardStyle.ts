import { CSSProperties } from 'react';
import { config } from 'folds';

export const oysterunTerminalCardStyle: CSSProperties = {
  marginTop: config.space.S100,
  width: '100%',
  boxSizing: 'border-box',
  border: '1px solid rgba(148, 163, 184, 0.35)',
  borderRadius: config.radii.R300,
  padding: config.space.S300,
  background: 'rgba(15, 23, 42, 0.04)',
};

export const oysterunTerminalCodeStyle: CSSProperties = {
  display: 'block',
  margin: 0,
  marginTop: config.space.S200,
  width: '100%',
  maxWidth: '100%',
  boxSizing: 'border-box',
  overflowX: 'auto',
  whiteSpace: 'pre',
  wordBreak: 'normal',
  overflowWrap: 'normal',
  lineHeight: '1.45',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};
