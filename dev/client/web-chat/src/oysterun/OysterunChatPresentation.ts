export const OYSTERUN_PINNED_MESSAGES_EMPTY_DESCRIPTION =
  'Pin a message from its menu to keep it easy to find here.';

export const OYSTERUN_MESSAGE_NOT_FOUND_NOTICE = 'Message not found.';
export const OYSTERUN_MESSAGE_LOAD_FAILED_NOTICE = 'Unable to load message.';

type OysterunMessageLoadError = Error & {
  errcode?: string;
  httpStatus?: number;
  statusCode?: number;
};

export const isOysterunMessageNotFoundError = (error: Error | null): boolean => {
  const loadError = error as OysterunMessageLoadError | null;
  return (
    loadError?.errcode === 'M_NOT_FOUND' ||
    loadError?.httpStatus === 404 ||
    loadError?.statusCode === 404
  );
};

export const showOysterunMessageLoadError = (
  error: Error | null,
  showNotice: (message: string, options: { error: boolean }) => void,
) =>
  showNotice(
    isOysterunMessageNotFoundError(error)
      ? OYSTERUN_MESSAGE_NOT_FOUND_NOTICE
      : OYSTERUN_MESSAGE_LOAD_FAILED_NOTICE,
    { error: true },
  );
