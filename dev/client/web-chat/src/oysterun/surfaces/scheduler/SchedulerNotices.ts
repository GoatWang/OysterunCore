import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';

export const SCHEDULER_SAVE_VALIDATION_NOTICE_KEY = 'scheduler:save-validation';

// P580: the save notice on screen and where it came from: 'form' is one of the page's own save
// checks, 'host' a save the Host refused. Kept here because Use Setup leaves the Scheduler page.
export type SchedulerSaveNoticeSource = 'form' | 'host';
let shownSaveNotice: { message: string; source: SchedulerSaveNoticeSource } | null = null;

export const shownSchedulerSaveValidationNotice = () => shownSaveNotice;

export const clearSchedulerSaveValidationNotice = (): void => {
  resolveOysterunShellNotice(SCHEDULER_SAVE_VALIDATION_NOTICE_KEY);
  shownSaveNotice = null;
};

// P538 (release HP A4-028): a new save error replaces the one on screen, so
// the notice always names the current reason.
export const showSchedulerSaveValidationNotice = (
  message: string,
  source: SchedulerSaveNoticeSource = 'form'
): string => {
  clearSchedulerSaveValidationNotice();
  showOysterunShellNotice(message, {
    error: true,
    dedupeKey: SCHEDULER_SAVE_VALIDATION_NOTICE_KEY,
  });
  shownSaveNotice = { message, source };
  return SCHEDULER_SAVE_VALIDATION_NOTICE_KEY;
};

export const showSchedulerSaveSuccess = (message: string): void => {
  clearSchedulerSaveValidationNotice();
  showOysterunShellNotice(message);
};
