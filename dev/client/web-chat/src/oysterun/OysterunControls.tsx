import React from 'react';
import { REFRESH_ICON_PATH } from '../../../icons/refresh-icon.mjs';
import './OysterunControls.css';

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>;

export function OysterunArrow({ forward, className = '', ...props }: ButtonProps & { forward?: boolean }) {
  return <button type="button" data-oysterun-back-action={forward ? undefined : 'primary'} {...props}
    className={`oysterun-arrow ${className}`}>{forward ? '→' : '←'}</button>;
}

export function OysterunSaveButton({ className = '', ...props }: ButtonProps) {
  return <button type="button" {...props} className={`oysterun-save ${className}`} />;
}

export function OysterunSwitch(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} type="checkbox" role="switch" aria-checked={props.checked}
    className={`oysterun-switch ${props.className ?? ''}`} />;
}

export function OysterunRefreshIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
  </svg>;
}

// P818: Single shared fixed-size SVG chevron across all collapse/expand & dropdown controls.
// Type 1 ('inline'): left chevron (› collapsed -> ⌄ expanded, rotate -90deg -> 0deg).
// Type 2 ('dropdown'): right chevron (⌄ closed -> ⌃ open, rotate 0deg -> 180deg).
export function OysterunChevron({
  expanded = false,
  variant = 'inline',
  size = 16,
  className = '',
}: {
  expanded?: boolean;
  variant?: 'inline' | 'dropdown';
  size?: 14 | 16;
  className?: string;
}) {
  return (
    <svg
      className={`oysterun-chevron oysterun-chevron-${variant}${expanded ? ' is-expanded' : ''}${className ? ` ${className}` : ''}`}
      data-oysterun-chevron={variant}
      data-expanded={expanded ? 'true' : 'false'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

export function OysterunEmptyState({title, children}: {title: string; children: React.ReactNode}) {
  return <div className="oysterun-empty-state"><strong>{title}</strong><div>{children}</div></div>;
}

export const OYSTERUN_MORE_GLYPH = '•••';

export const OysterunMoreButton = React.forwardRef<HTMLButtonElement, ButtonProps>(
  function OysterunMoreButton({className = '', ...props}, ref) {
    return <button type="button" {...props} ref={ref} className={`oysterun-more ${className}`}>
      <span aria-hidden="true">{OYSTERUN_MORE_GLYPH}</span>
    </button>;
  }
);
