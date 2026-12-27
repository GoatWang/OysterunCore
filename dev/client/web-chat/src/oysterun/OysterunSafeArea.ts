// P856: shared safe-area inset expressions for edge-to-edge Android (Pixel / Pixel Fold) and iOS
// WebViews. Resolves to native env(safe-area-inset-*, 0px) unless overridden in tests via
// --oysterun-safe-area-*, and is a 0px no-op on desktop browsers.
export const SAFE_AREA_TOP = 'var(--oysterun-safe-area-top, env(safe-area-inset-top, 0px))';
export const SAFE_AREA_BOTTOM = 'var(--oysterun-safe-area-bottom, env(safe-area-inset-bottom, 0px))';
export const SAFE_AREA_LEFT = 'var(--oysterun-safe-area-left, env(safe-area-inset-left, 0px))';
export const SAFE_AREA_RIGHT = 'var(--oysterun-safe-area-right, env(safe-area-inset-right, 0px))';

// Applied to folds <PopOut className={OYSTERUN_SAFE_AREA_POPOUT_CLASS} /> (styled in
// OysterunControls.css) so static fallback positioning starts below the status bar and
// multi-window handle instead of clamping to y = 0.
export const OYSTERUN_SAFE_AREA_POPOUT_CLASS = 'oysterun-safe-area-popout';
