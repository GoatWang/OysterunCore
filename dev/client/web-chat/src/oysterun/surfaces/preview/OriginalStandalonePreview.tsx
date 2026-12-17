import React from 'react';
import type { ReactNode } from 'react';
import '../mail/MailSurface.css';
import './OriginalStandalonePreview.css';

export { standalonePreviewPresentation } from './standalonePreviewPresentation';
/** P587: the Preview surface draws its own toolbar and connection row; this keeps the original content styles. */
export function OriginalStandalonePreview({ children }: { children: ReactNode }) {
  return <div className="p273-mail p273-standalone-preview" data-oysterun-standalone-preview="true">{children}</div>;
}
