package com.oysterun.app;

import android.content.Context;
import android.content.res.Configuration;
import android.hardware.input.InputManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// P598 item 12 (iPhone parity, P478/P492): Android version of ios/App/App/OysterunKeyboardPlugin.swift with the same
// JS name, methods and event. A physical keyboard is "in use" when Android reports one that is not hidden
// (Configuration.keyboard / hardKeyboardHidden) and the on-screen keyboard is not showing (IME at least 120 dp, the
// iOS softwareKeyboardMinHeight rule). Composers then send on Enter. The value is read again when the configuration
// changes, an input device is added or removed, the window lays out (the on-screen keyboard opened or closed) and the
// App returns; a change is sent as "hardwareKeyboardChanged".
@CapacitorPlugin(name = "OysterunKeyboard")
public class OysterunKeyboardPlugin extends Plugin implements InputManager.InputDeviceListener {

    private static final String TAG = "oysterun-keyboard";
    private static final int SOFTWARE_KEYBOARD_MIN_DP = 120;
    private boolean lastValue = false;
    private ViewTreeObserver.OnGlobalLayoutListener layoutListener;

    @Override
    public void load() {
        InputManager input = (InputManager) getContext().getSystemService(Context.INPUT_SERVICE);
        if (input != null) input.registerInputDeviceListener(this, new Handler(Looper.getMainLooper()));
        View decor = getActivity().getWindow().getDecorView();
        layoutListener = () -> read("layout", true);
        decor.getViewTreeObserver().addOnGlobalLayoutListener(layoutListener);
        lastValue = compute();
    }

    @Override
    protected void handleOnDestroy() {
        InputManager input = (InputManager) getContext().getSystemService(Context.INPUT_SERVICE);
        if (input != null) input.unregisterInputDeviceListener(this);
        if (layoutListener != null) getActivity().getWindow().getDecorView().getViewTreeObserver().removeOnGlobalLayoutListener(layoutListener);
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        read("configuration", true);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        read("resume", true);
    }

    @Override
    public void onInputDeviceAdded(int deviceId) {
        read("device added", true);
    }

    @Override
    public void onInputDeviceRemoved(int deviceId) {
        read("device removed", true);
    }

    @Override
    public void onInputDeviceChanged(int deviceId) {
        read("device changed", true);
    }

    @PluginMethod
    public void status(PluginCall call) {
        getActivity()
            .runOnUiThread(() -> {
                // P492: a read here also tells every open composer when the value changed.
                read("status", true);
                JSObject result = new JSObject();
                result.put("hardwareKeyboard", lastValue);
                call.resolve(result);
            });
    }

    /** P490 is an iOS WebKit workaround; on Android the page's own focus already decides. */
    @PluginMethod
    public void allowProgrammaticKeyboard(PluginCall call) {
        JSObject result = new JSObject();
        result.put("installed", false);
        call.resolve(result);
    }

    private boolean compute() {
        Configuration config = getContext().getResources().getConfiguration();
        boolean physical =
            config.keyboard != Configuration.KEYBOARD_NOKEYS && config.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO;
        boolean softwareShown = false;
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(getActivity().getWindow().getDecorView());
        if (insets != null && insets.isVisible(WindowInsetsCompat.Type.ime())) {
            float density = getContext().getResources().getDisplayMetrics().density;
            softwareShown = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom >= SOFTWARE_KEYBOARD_MIN_DP * density;
        }
        return physical && !softwareShown;
    }

    private void read(String trigger, boolean notify) {
        boolean next = compute();
        boolean changed = next != lastValue;
        lastValue = next;
        if (changed) Log.i(TAG, "hardware keyboard " + next + " (" + trigger + ")");
        if (notify && changed) {
            JSObject data = new JSObject();
            data.put("hardwareKeyboard", next);
            notifyListeners("hardwareKeyboardChanged", data);
        }
    }
}
