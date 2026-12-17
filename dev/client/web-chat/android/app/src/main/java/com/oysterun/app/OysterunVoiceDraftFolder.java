package com.oysterun.app;

import android.net.Uri;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

// P598: Android copy of ios/App/App/OysterunVoiceDraftFolder.swift (P303), one path rule for the durable voice-draft
// folder. An entry is accepted only when its name is a controlled name, it is not a symbolic link, and its canonical
// parent is the canonical folder (a direct child). All I/O then uses new File(root, name), never the path a caller or
// a stored manifest supplied.
final class OysterunVoiceDraftFolder {

    static final int MAXIMUM_MANIFEST_BYTES = 2 * 1024 * 1024;
    static final long BUDGET_BYTES = 100L * 1024 * 1024;

    enum Kind {
        MANIFEST("recording manifest", Pattern.compile("^[a-zA-Z0-9_-]{1,100}\\.json$")),
        AUDIO("recording file", Pattern.compile("^oysterun-voice-[A-Za-z0-9-]{1,100}\\.m4a$"));

        final String label;
        final Pattern namePattern;

        Kind(String label, Pattern namePattern) {
            this.label = label;
            this.namePattern = namePattern;
        }
    }

    static final class Listing {
        final List<String[]> drafts = new ArrayList<>(); // {metadata, fileUrl or null}
        final List<String[]> rejected = new ArrayList<>(); // {name, reason}
    }

    private static final Pattern CAPTURE_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{1,100}$");

    final File root;

    OysterunVoiceDraftFolder(File root) throws IOException {
        this.root = root.getCanonicalFile();
    }

    static IOException error(String message) {
        return new IOException(message);
    }

    static boolean isControlledName(String name, Kind kind) {
        return kind.namePattern.matcher(name).matches();
    }

    /** lstat of the entry itself; an absent entry is not a link. */
    static boolean isSymbolicLink(File file) throws IOException {
        try {
            return OsConstants.S_ISLNK(Os.lstat(file.getPath()).st_mode);
        } catch (ErrnoException error) {
            if (error.errno == OsConstants.ENOENT) return false;
            throw error("Invalid recording path: entry type is unavailable.");
        }
    }

    static boolean isRegularFile(File file) {
        try {
            return OsConstants.S_ISREG(Os.lstat(file.getPath()).st_mode);
        } catch (ErrnoException error) {
            return false;
        }
    }

    /** The I/O file for a controlled direct-child name (existing or not yet created). */
    File child(String name, Kind kind) throws IOException {
        if (!isControlledName(name, kind)) throw error("Invalid " + kind.label + " path: unexpected file name.");
        File target = new File(root, name);
        if (isSymbolicLink(target)) throw error("Invalid " + kind.label + " path: symbolic link refused.");
        return target;
    }

    /** Validates a file URL from a caller or a stored manifest and returns the I/O file. */
    File ownedChild(String fileUrl, Kind kind) throws IOException {
        Uri uri = Uri.parse(fileUrl);
        if (!"file".equals(uri.getScheme()) || uri.getPath() == null) {
            throw error("Invalid " + kind.label + " path: not a file URL.");
        }
        File candidate = new File(uri.getPath());
        File parent = candidate.getParentFile();
        if (parent == null || !parent.getCanonicalFile().equals(root)) {
            throw error("Invalid " + kind.label + " path: outside the draft folder.");
        }
        return child(candidate.getName(), kind);
    }

    /** The I/O file of an owned durable recording, or null when the URL is not one. */
    File ownedRecording(String fileUrl) {
        try {
            return ownedChild(fileUrl, Kind.AUDIO);
        } catch (IOException error) {
            return null;
        }
    }

    File manifest(String capture) throws IOException {
        if (capture == null || !CAPTURE_PATTERN.matcher(capture).matches()) throw error("Invalid recording identity.");
        return child(capture + ".json", Kind.MANIFEST);
    }

    private String[] names() throws IOException {
        String[] names = root.list();
        if (names == null) throw error("Recording storage is unavailable.");
        Arrays.sort(names);
        return names;
    }

    /** Bytes of regular files in the folder, each file counted once (by name); a symbolic link is never followed. */
    long regularFileBytes(String excluding, String suffix) throws IOException {
        long total = 0;
        for (String name : names()) {
            if (name.equals(excluding) || (suffix != null && !name.endsWith(suffix))) continue;
            File entry = new File(root, name);
            if (isRegularFile(entry)) total += entry.length();
        }
        return total;
    }

    static String readText(File file, int limit) throws IOException {
        if (file.length() > limit) throw error("Invalid recording manifest.");
        byte[] data = new byte[(int) file.length()];
        try (FileInputStream input = new FileInputStream(file)) {
            int read = 0;
            while (read < data.length) {
                int count = input.read(data, read, data.length - read);
                if (count < 0) break;
                read += count;
            }
            if (read != data.length) throw error("Invalid recording manifest.");
        }
        return new String(data, StandardCharsets.UTF_8);
    }

    static boolean isTextCommitted(JSONObject record) {
        String state = record.optString("state", "");
        return state.equals("text_ready") || state.equals("released");
    }

    /**
     * The valid drafts and, for every entry that breaks the path rule, an explicit rejection (name + reason). A
     * rejected entry is never followed, modified or removed, and it never prevents the valid drafts from being listed.
     */
    Listing listManifests() throws IOException {
        Listing listing = new Listing();
        for (String name : names()) {
            boolean isManifestName = isControlledName(name, Kind.MANIFEST);
            boolean isAudioName = isControlledName(name, Kind.AUDIO);
            Kind kind = isAudioName || (!isManifestName && name.endsWith(".m4a")) ? Kind.AUDIO : Kind.MANIFEST;
            try {
                if (!isManifestName && !isAudioName) throw error("Invalid " + kind.label + " path: unexpected file name.");
                File owned = child(name, kind);
                if (!isRegularFile(owned)) throw error("Invalid " + kind.label + " path: not a regular file.");
                if (!isManifestName) continue; // An owned recording is reached through its manifest.
                String text = readText(owned, MAXIMUM_MANIFEST_BYTES);
                JSONObject record;
                try {
                    record = new JSONObject(text);
                } catch (JSONException parse) {
                    throw error("Invalid recording manifest.");
                }
                String fileUrl = null;
                String raw = record.optString("nativeFileUrl", "");
                if (!isTextCommitted(record) && !raw.isEmpty()) {
                    try {
                        fileUrl = Uri.fromFile(ownedChild(raw, Kind.AUDIO)).toString();
                    } catch (IOException refused) {
                        // The draft stays listable without an audio handle; the refused reference is reported.
                        listing.rejected.add(new String[] { name, refused.getMessage() });
                    }
                }
                listing.drafts.add(new String[] { text, fileUrl });
            } catch (IOException refused) {
                listing.rejected.add(new String[] { name, refused.getMessage() });
            }
        }
        return listing;
    }

    /** Removes a manifest and the owned recording it names (if any). */
    void removeManifest(String capture) throws IOException {
        File manifest = manifest(capture);
        if (!manifest.exists()) return;
        try {
            String raw = new JSONObject(readText(manifest, MAXIMUM_MANIFEST_BYTES)).optString("nativeFileUrl", "");
            File owned = raw.isEmpty() ? null : ownedRecording(raw);
            if (owned != null && owned.exists() && !owned.delete()) throw error("Could not remove the recording file.");
        } catch (JSONException parse) {
            throw error("Invalid recording manifest.");
        }
        if (!manifest.delete()) throw error("Could not remove the recording manifest.");
    }
}
