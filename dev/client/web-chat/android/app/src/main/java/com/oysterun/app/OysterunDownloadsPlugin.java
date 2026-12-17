package com.oysterun.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.widget.Toast;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

// P598 item 11 (Owner Q3 A): a file the page downloaded (with the page's own Host sign-in) is saved on the phone. A
// WebView ignores <a download>, so the page hands the bytes over in chunks (begin, append, finish) and the file is
// written to the phone's Downloads folder, where the Files app shows it; a short message confirms the name.
@CapacitorPlugin(name = "OysterunDownloads")
public class OysterunDownloadsPlugin extends Plugin {

    private static final int MAXIMUM_CHUNK_BYTES = 1024 * 1024;
    private static final long MAXIMUM_FILE_BYTES = 50L * 1024 * 1024; // the Preview download limit
    private final Map<String, File> pending = new HashMap<>();
    private final Map<String, String[]> pendingMeta = new HashMap<>();

    @PluginMethod
    public void begin(PluginCall call) {
        String filename = safeName(call.getString("filename"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String id = UUID.randomUUID().toString();
        File part = new File(getContext().getCacheDir(), "oysterun-download-" + id + ".part");
        try {
            if (!part.createNewFile()) throw new IOException("could not create the temporary file");
        } catch (IOException error) {
            call.reject("Could not start the download: " + error.getMessage());
            return;
        }
        pending.put(id, part);
        pendingMeta.put(id, new String[] { filename, mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType });
        JSObject result = new JSObject();
        result.put("id", id);
        call.resolve(result);
    }

    @PluginMethod
    public void append(PluginCall call) {
        File part = pending.get(call.getString("id", ""));
        String data = call.getString("dataBase64");
        if (part == null || data == null) {
            call.reject("A started download and its data are required.");
            return;
        }
        byte[] bytes = Base64.decode(data, Base64.DEFAULT);
        if (bytes.length > MAXIMUM_CHUNK_BYTES || part.length() + bytes.length > MAXIMUM_FILE_BYTES) {
            discard(call.getString("id"));
            call.reject("The file is too large to save.");
            return;
        }
        try (OutputStream output = new FileOutputStream(part, true)) {
            output.write(bytes);
        } catch (IOException error) {
            discard(call.getString("id"));
            call.reject("Could not save the file: " + error.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void finish(PluginCall call) {
        String id = call.getString("id", "");
        File part = pending.get(id);
        String[] meta = pendingMeta.get(id);
        if (part == null || meta == null) {
            call.reject("A started download is required.");
            return;
        }
        try {
            String saved = saveToDownloads(part, meta[0], meta[1]);
            discard(id);
            getActivity().runOnUiThread(() -> Toast.makeText(getContext(), "Saved to Downloads: " + saved, Toast.LENGTH_LONG).show());
            JSObject result = new JSObject();
            result.put("filename", saved);
            result.put("location", "Downloads");
            call.resolve(result);
        } catch (IOException error) {
            discard(id);
            call.reject("Could not save the file: " + error.getMessage());
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        discard(call.getString("id", ""));
        call.resolve();
    }

    private void discard(String id) {
        File part = pending.remove(id);
        pendingMeta.remove(id);
        if (part != null) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
        }
    }

    /** Returns the file name the phone shows (Android adds " (1)" and so on when the name exists). */
    private String saveToDownloads(File part, String filename, String mimeType) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException("Downloads is not available");
            try (InputStream input = new FileInputStream(part); OutputStream output = resolver.openOutputStream(item)) {
                if (output == null) throw new IOException("Downloads is not writable");
                copy(input, output);
            } catch (IOException error) {
                resolver.delete(item, null, null);
                throw error;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(item, done, null, null);
            String[] columns = { MediaStore.Downloads.DISPLAY_NAME };
            try (android.database.Cursor cursor = resolver.query(item, columns, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) return cursor.getString(0);
            }
            return filename;
        }
        // Android 9 and older: the App's own Downloads folder needs no storage permission.
        File folder = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (folder == null || (!folder.isDirectory() && !folder.mkdirs())) throw new IOException("Downloads is not available");
        File target = new File(folder, filename);
        try (InputStream input = new FileInputStream(part); OutputStream output = new FileOutputStream(target)) {
            copy(input, output);
        }
        return target.getName();
    }

    private static void copy(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int count;
        while ((count = input.read(buffer)) > 0) output.write(buffer, 0, count);
    }

    private static String safeName(String value) {
        String name = value == null ? "" : value.replaceAll("[\\\\/\\r\\n\"\\x00-\\x1f:*?<>|]", "_").trim();
        return name.isEmpty() ? "download" : name;
    }
}
