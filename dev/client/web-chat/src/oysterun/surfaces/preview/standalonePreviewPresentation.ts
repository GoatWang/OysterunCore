import { oysterunTranslateUserError } from '../../oysterunUserError';

/** Original standalone content classes, added to the shared Preview classes (P587: the toolbar, search, menu and edit
 * bar are the shared design in both entry points). */
export const standalonePreviewPresentation = {
  searchVisibleContent: true,
  formatError(cause: Error): string {
    return oysterunTranslateUserError(cause);
  },
  classNames: {
    Root: 'standalone-preview-consumer', Status: 'banner', ErrorStatus: 'error-box',
    Content: 'file-preview-content', Card: 'preview-card file-preview-raw-card', Raw: 'file-preview-raw',
    Code: 'file-preview-code-block', Empty: 'empty-state file-preview-empty-state', EmptyCopy: 'empty-copy', EmptyText: 'meta-text', Edit: 'file-preview-edit-container',
    Textarea: 'file-preview-edit-textarea',
    HtmlShell: 'html-preview-shell', HtmlFrame: 'html-preview-frame',
    ImageShell: 'image-preview-shell', Image: 'image-preview-image',
  },
};
