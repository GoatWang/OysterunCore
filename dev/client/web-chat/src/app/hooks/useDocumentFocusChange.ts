import { useEffect } from 'react';
import {
  OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT,
  oysterunPageHasReaderFocus,
} from '../../oysterun/OysterunNativeWindowFocus';

export const useDocumentFocusChange = (onChange: (focus: boolean) => void) => {
  useEffect(() => {
    let localFocus = oysterunPageHasReaderFocus();

    const handleFocus = () => {
      if (oysterunPageHasReaderFocus()) {
        if (localFocus) return;
        localFocus = true;
        onChange(localFocus);
      } else if (localFocus) {
        localFocus = false;
        onChange(localFocus);
      }
    };

    document.addEventListener('focusin', handleFocus);
    document.addEventListener('focusout', handleFocus);
    // P635: the App's window focus (Android recents and notification shade, iPhone App Switcher) moves no DOM focus.
    window.addEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, handleFocus);
    return () => {
      document.removeEventListener('focusin', handleFocus);
      document.removeEventListener('focusout', handleFocus);
      window.removeEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, handleFocus);
    };
  }, [onChange]);
};
