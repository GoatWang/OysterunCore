import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OysterunOverlay } from './OysterunOverlay';

type Confirmation = {
  title: string;
  action: string;
  description?: string;
  cancel?: string;
  danger?: boolean;
};

export function useOysterunConfirmation() {
  const [question, setQuestion] = useState<Confirmation>();
  const pending = useRef<(accepted: boolean) => void>();
  const previousFocus = useRef<HTMLElement | null>(null);
  const ask = useCallback((next: Confirmation) => {
    if (pending.current) return Promise.resolve(false);
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setQuestion(next);
    });
  }, []);
  useEffect(() => () => pending.current?.(false), []);
  const finish = (accepted: boolean) => {
    const resolve = pending.current;
    pending.current = undefined;
    setQuestion(undefined);
    previousFocus.current?.focus();
    resolve?.(accepted);
  };
  const dialog = question && (
    <div className="oysterun-confirmation" onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      if (event.key === 'Tab') {
        const buttons = event.currentTarget.querySelectorAll('button');
        event.preventDefault();
        buttons[document.activeElement === buttons[0] ? 1 : 0]?.focus();
      }
    }}>
      <OysterunOverlay open title={question.title} actions={[
        { label: question.cancel || 'Cancel', onClick: () => finish(false), buttonProps: { autoFocus: true } },
        { label: question.action, kind: question.danger ? 'danger' : 'primary', onClick: () => finish(true) },
      ]}>{question.description && <p>{question.description}</p>}</OysterunOverlay>
    </div>);
  return { ask, dialog };
}

export const unsavedChangesQuestion = {
  title: 'Unsaved changes',
  description: 'You have unsaved changes. If you leave this page, your changes will be lost.',
  cancel: 'Stay on Page',
  action: 'Leave without Saving',
};
