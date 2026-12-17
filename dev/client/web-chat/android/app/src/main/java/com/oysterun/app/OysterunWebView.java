package com.oysterun.app;

import android.content.Context;
import android.util.AttributeSet;
import android.util.Log;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.CapacitorWebView;

/**
 * P634 (Owner walk F4 and recheck, 2026-11-22). Android WebView hides the keyboard itself whenever its window loses
 * the focus (the App's own process asks for the hide). A long-press on Gboard's globe key opens Android's
 * input-method switcher and a long-press on the space bar opens Gboard's "Change keyboard": both are windows of the
 * keyboard that take the window focus, so the keyboard closed at once, and the space-bar menu closed with it. Keep and
 * Chrome's address bar keep the keyboard behind these menus. While the keyboard is open, the WebView here is not told
 * that its window lost the focus, so it keeps the keyboard and the page keeps its field; it is told again normally
 * once the window has the focus back. If the App leaves the screen meanwhile (Home, another App, recents), the
 * withheld loss is passed on then (MainActivity.onPause), so the page sees the same window blur as before.
 */
public class OysterunWebView extends CapacitorWebView {

    private static final String TAG = "oysterun-app-hosts";
    private boolean windowFocusLossHidden;

    public OysterunWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public void onWindowFocusChanged(boolean hasWindowFocus) {
        if (!hasWindowFocus) {
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(this);
            if (insets != null && insets.isVisible(WindowInsetsCompat.Type.ime())) {
                windowFocusLossHidden = true;
                Log.i(TAG, "window focus lost while the keyboard is open: the WebView keeps the keyboard");
                return;
            }
        } else if (windowFocusLossHidden) {
            // The WebView never saw the loss, so it still has the window focus.
            windowFocusLossHidden = false;
            return;
        }
        super.onWindowFocusChanged(hasWindowFocus);
    }

    /** Keyboard menus do not pause the App; leaving the screen does. Then the page gets the withheld window blur. */
    public void passWithheldWindowFocusLoss() {
        if (!windowFocusLossHidden) return;
        windowFocusLossHidden = false;
        super.onWindowFocusChanged(false);
    }
}
