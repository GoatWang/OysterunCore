export const clearRecoveredSessionSwitcherError = (current, view) => {
  if (!current) return current;
  if (current.owner === 'collection' && view.core_status === 'ready') return null;
  if (current.owner === 'activity' && view.decoration_status === 'ready') return null;
  return current;
};
