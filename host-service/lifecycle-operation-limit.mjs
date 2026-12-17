// The longest normal path (the new version does not start and Oysterun goes
// back by itself: install, two restarts, two bounded qualifications and one
// re-attach) takes about 15 minutes. One limit for every operation kind.
export const LIFECYCLE_OPERATION_TIME_LIMIT_MS = 30 * 60 * 1000;
