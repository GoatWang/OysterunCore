package com.oysterun.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// P674 (Owner 2026-11-27): the App's website view opens the page it shows in the phone's default browser. A new window
// for the Host's own address never leaves the App (MainActivity.OutsideWindowClient keeps Host pages in the App), so
// the page asks for it here; the browser is an outside app (ACTION_VIEW), as for outside links (P629).
@CapacitorPlugin(name = "OysterunSystemBrowser")
public class OysterunSystemBrowserPlugin extends Plugin {

    @PluginMethod
    public void open(PluginCall call) {
        String value = call.getString("url", "");
        Uri url = Uri.parse(value == null ? "" : value);
        String scheme = url.getScheme() == null ? "" : url.getScheme();
        if (!("https".equals(scheme) || "http".equals(scheme)) || url.getHost() == null) {
            call.reject("Only an http(s) address opens in the browser.");
            return;
        }
        Intent browser = new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            getActivity().startActivity(browser);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("No app on the phone can open this address.");
        }
    }
}
