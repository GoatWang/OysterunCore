import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type OysterunInfoButtonProps = {
  sectionId: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  children: React.ReactNode;
};

export function OysterunInfoButton({
  sectionId,
  label,
  open,
  onToggle,
  onClose,
  children,
}: OysterunInfoButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    const updatePosition = () => {
      const btn = btnRef.current;
      if (!btn || typeof btn.getBoundingClientRect !== 'function') return;
      const rect = btn.getBoundingClientRect();
      const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024;
      const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;
      const margin = 12;
      const popWidth = popRef.current?.offsetWidth || Math.min(360, Math.max(200, vw - margin * 2));
      const popHeight = popRef.current?.offsetHeight || 120;
      const left = Math.max(margin, Math.min(rect.left, vw - popWidth - margin));
      const belowTop = rect.bottom + 8;
      const aboveTop = rect.top - popHeight - 8;
      const top = belowTop + popHeight <= vh - margin
        ? belowTop
        : aboveTop >= margin
          ? aboveTop
          : Math.max(margin, vh - popHeight - margin);
      setPos({ top, left });
    };
    updatePosition();
    const rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePosition) : 0;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener?.('mousedown', onPointerDown);
    document.addEventListener?.('keydown', onKeyDown);
    window.addEventListener?.('resize', updatePosition, { passive: true });
    window.addEventListener?.('scroll', updatePosition, true);
    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      document.removeEventListener?.('mousedown', onPointerDown);
      document.removeEventListener?.('keydown', onKeyDown);
      window.removeEventListener?.('resize', updatePosition);
      window.removeEventListener?.('scroll', updatePosition, true);
    };
  }, [open, onClose]);

  const popoverNode = open ? (
    <div
      ref={popRef}
      id={`hp-info-popover-${sectionId}`}
      className="hp-info-popover"
      data-oysterun-info-popover={sectionId}
      role="dialog"
      aria-label={`${label} information`}
      style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : { top: '56px', left: '12px', visibility: 'hidden' }}
    >
      {children}
    </div>
  ) : null;

  return (
    <span className="hp-info-wrap">
      <button
        ref={btnRef}
        type="button"
        className="hp-info-btn"
        data-oysterun-info-btn={sectionId}
        aria-label={`Info about ${label}`}
        aria-expanded={open}
        aria-controls={`hp-info-popover-${sectionId}`}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <svg
          className="hp-info-icon"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 7.2v3.6" />
          <circle cx="8" cy="4.9" r="0.65" fill="currentColor" stroke="none" />
        </svg>
      </button>
      {popoverNode
        ? (typeof document !== 'undefined' && document.body
          ? createPortal(popoverNode, document.body)
          : popoverNode)
        : null}
    </span>
  );
}
