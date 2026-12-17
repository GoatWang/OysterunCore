package com.oysterun.app;

import android.Manifest;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.util.Log;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

// P598 (Owner Q2 B): Android version of ios/App/App/OysterunVoiceRecorderPlugin.swift with the same JS name, methods,
// results and error messages (P042, P095, P287, P301, P303): AAC in an MPEG-4 file, chunked reads of at most 256 KB,
// the recording is cancelled when the App leaves the foreground, durable drafts in the App's own draft folder.
@CapacitorPlugin(
    name = "OysterunVoiceRecorder",
    permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = OysterunVoiceRecorderPlugin.MICROPHONE) }
)
public class OysterunVoiceRecorderPlugin extends Plugin {

    static final String MICROPHONE = "microphone";
    private static final String TAG = "oysterun-voice-draft";
    private static final int MAXIMUM_READ_CHUNK_BYTES = 256 * 1024;
    private static final int MAXIMUM_DURATION_MS = 600_000;
    private static final long MAXIMUM_RECORDING_BYTES = 20L * 1024 * 1024;
    private static final String TEMPORARY_PREFIX = "oysterun-voice-";

    private MediaRecorder recorder;
    private File recordingFile;
    private long recordingStartedAt;
    private final Set<String> pendingRecordingPaths = new HashSet<>();

    @Override
    protected void handleOnStop() {
        // iOS cancels on didEnterBackground; onStop is Android's equivalent.
        cancelActiveRecording();
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        cancelActiveRecording();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", true);
        result.put("permission", permissionLabel(getPermissionState(MICROPHONE)));
        call.resolve(result);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        PermissionState state = getPermissionState(MICROPHONE);
        if (state == PermissionState.GRANTED) {
            resolvePermission(call);
        } else if (state == PermissionState.DENIED) {
            // Capacitor reports DENIED once Android no longer shows the prompt (like iOS .denied).
            call.reject("Microphone permission was denied.");
        } else {
            requestPermissionForAlias(MICROPHONE, call, "microphonePermissionCallback");
        }
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState(MICROPHONE) == PermissionState.GRANTED) {
            resolvePermission(call);
        } else {
            call.reject("Microphone permission was denied.");
        }
    }

    private void resolvePermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("permission", "granted");
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) {
            call.reject("Microphone permission is required.");
            return;
        }
        if (recorder != null) {
            call.reject("A voice recording is already active.");
            return;
        }
        File file = new File(getContext().getCacheDir(), TEMPORARY_PREFIX + UUID.randomUUID() + ".m4a");
        MediaRecorder next = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? new MediaRecorder(getContext()) : new MediaRecorder();
        try {
            next.setAudioSource(MediaRecorder.AudioSource.MIC);
            next.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            next.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            next.setAudioSamplingRate(44_100);
            next.setAudioChannels(1);
            next.setAudioEncodingBitRate(128_000);
            next.setOutputFile(file.getAbsolutePath());
            next.prepare();
            next.start();
        } catch (IOException | RuntimeException error) {
            next.release();
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            call.reject("Could not start voice recording: " + error.getMessage());
            return;
        }
        recorder = next;
        recordingFile = file;
        recordingStartedAt = System.currentTimeMillis();
        JSObject result = new JSObject();
        result.put("started", true);
        result.put("mimeType", "audio/mp4");
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (recorder == null || recordingFile == null) {
            call.reject("No voice recording is active.");
            return;
        }
        int durationMs = (int) Math.max(1, Math.min(MAXIMUM_DURATION_MS, System.currentTimeMillis() - recordingStartedAt));
        File file = recordingFile;
        boolean stopped = stopRecorder();
        clearActiveRecordingState();
        try {
            long size = file.length();
            if (!stopped || size <= 0) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                call.reject("Voice recording is empty.");
                return;
            }
            if (size > MAXIMUM_RECORDING_BYTES || durationMs > MAXIMUM_DURATION_MS) throw draftError("Recording exceeds the limit.");
            // Published Hosts predating P287 call stop() without draft metadata.
            // Preserve their temporary handle contract; do not invent a draft scope.
            if (!call.getData().has("draftMetadata")) {
                String audioSha256 = sha256Hex(file);
                pendingRecordingPaths.add(file.getCanonicalPath());
                call.resolve(recordingResult(file, durationMs, size, audioSha256, null));
                return;
            }
            // Present but invalid metadata is never treated as a legacy caller.
            // Validate before moving audio so rejection cannot orphan a durable file.
            String metadata = call.getString("draftMetadata");
            JSONObject record = parseObject(metadata, "Recording scope is unavailable.");
            String capture = record.optString("captureId", "");
            if (capture.isEmpty()) throw draftError("Recording scope is unavailable.");
            OysterunVoiceDraftFolder folder = draftFolder();
            long bytes = folder.regularFileBytes(null, ".m4a");
            if (bytes + size > OysterunVoiceDraftFolder.BUDGET_BYTES) throw draftError("Recording storage is full.");
            File saved = folder.child(file.getName(), OysterunVoiceDraftFolder.Kind.AUDIO);
            if (!file.renameTo(saved)) throw draftError("Could not keep the recording.");
            String audioSha256 = sha256Hex(saved);
            String savedUrl = Uri.fromFile(saved).toString();
            record.put("size", size);
            record.put("durationMs", durationMs);
            record.put("mimeType", "audio/mp4");
            record.put("audioSha256", audioSha256);
            record.put("nativeFileUrl", savedUrl);
            // Retain the finalized handle if the manifest transaction fails.
            // JavaScript must successfully save this same scoped manifest before
            // any chunk read or upload; otherwise it presents the unsafe-save notice.
            boolean draftSaved = true;
            try {
                persistDraft(capture, record.toString(), savedUrl);
            } catch (IOException | JSONException error) {
                draftSaved = false;
            }
            pendingRecordingPaths.add(saved.getCanonicalPath());
            call.resolve(recordingResult(saved, durationMs, size, audioSha256, draftSaved));
        } catch (IOException | JSONException error) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            call.reject("Could not read voice recording: " + error.getMessage());
        }
    }

    private JSObject recordingResult(File file, int durationMs, long size, String audioSha256, Boolean draftSaved) {
        JSObject result = new JSObject();
        result.put("fileUrl", Uri.fromFile(file).toString());
        result.put("filename", file.getName());
        result.put("mimeType", "audio/mp4");
        result.put("durationMs", durationMs);
        result.put("size", size);
        result.put("audioSha256", audioSha256);
        if (draftSaved != null) result.put("draftSaved", draftSaved.booleanValue());
        return result;
    }

    @PluginMethod
    public void readChunk(PluginCall call) {
        if (!getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
            call.reject("Unlock and return to the app to read the recording.");
            return;
        }
        File file = pendingOwnedRecording(call);
        Integer offset = call.getInt("offset");
        Integer requestedLength = call.getInt("length");
        if (file == null || offset == null || requestedLength == null) {
            call.reject("A valid Oysterun recording handle, offset, and length are required.");
            return;
        }
        if (offset < 0 || requestedLength <= 0 || requestedLength > MAXIMUM_READ_CHUNK_BYTES) {
            call.reject("Voice recording chunk range is invalid.");
            return;
        }
        long fileSize = file.length();
        if (fileSize <= 0 || offset >= fileSize) {
            call.reject("Voice recording chunk offset is outside the file.");
            return;
        }
        int boundedLength = (int) Math.min(requestedLength, fileSize - offset);
        byte[] data = new byte[boundedLength];
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            input.seek(offset);
            input.readFully(data);
        } catch (IOException error) {
            call.reject("Could not read voice recording chunk: " + error.getMessage());
            return;
        }
        JSObject result = new JSObject();
        result.put("offset", offset);
        result.put("byteLength", boundedLength);
        result.put("dataBase64", Base64.encodeToString(data, Base64.NO_WRAP));
        result.put("eof", offset + boundedLength == fileSize);
        call.resolve(result);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelActiveRecording();
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        File file = pendingOwnedRecording(call);
        if (file == null) {
            call.reject("A valid Oysterun temporary recording URL is required.");
            return;
        }
        if (file.exists() && !file.delete()) {
            call.reject("Could not remove voice recording: the file could not be deleted.");
            return;
        }
        try {
            pendingRecordingPaths.remove(file.getCanonicalPath());
        } catch (IOException ignored) {
            pendingRecordingPaths.remove(file.getAbsolutePath());
        }
        JSObject result = new JSObject();
        result.put("removed", true);
        call.resolve(result);
    }

    @PluginMethod
    public void saveDraft(PluginCall call) {
        try {
            String capture = call.getString("captureId");
            String metadata = call.getString("metadata");
            if (capture == null || metadata == null) throw draftError("Invalid recording manifest.");
            persistDraft(capture, metadata, call.getString("fileUrl"));
            call.resolve();
        } catch (IOException | JSONException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void listDrafts(PluginCall call) {
        try {
            OysterunVoiceDraftFolder.Listing listing = draftFolder().listManifests();
            JSArray drafts = new JSArray();
            for (String[] draft : listing.drafts) {
                JSObject entry = new JSObject();
                entry.put("metadata", draft[0]);
                if (draft[1] != null) entry.put("fileUrl", draft[1]);
                drafts.put(entry);
            }
            // Each refused entry is reported explicitly; valid drafts are returned regardless.
            JSArray rejected = new JSArray();
            for (String[] entry : listing.rejected) {
                JSObject item = new JSObject();
                item.put("name", entry[0]);
                item.put("reason", entry[1]);
                rejected.put(item);
                Log.w(TAG, "rejected " + entry[0] + ": " + entry[1]);
            }
            JSObject result = new JSObject();
            result.put("drafts", drafts);
            result.put("rejected", rejected);
            call.resolve(result);
        } catch (IOException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void removeDraft(PluginCall call) {
        try {
            String capture = call.getString("captureId");
            if (capture == null) throw draftError("Invalid recording identity.");
            draftFolder().removeManifest(capture);
            call.resolve();
        } catch (IOException error) {
            call.reject(error.getMessage());
        }
    }

    // Finalized files and text commits survive WebView/process/origin replacement.
    private void persistDraft(String capture, String metadata, String fileUrl) throws IOException, JSONException {
        if (metadata.getBytes(StandardCharsets.UTF_8).length > OysterunVoiceDraftFolder.MAXIMUM_MANIFEST_BYTES) {
            throw draftError("Invalid recording manifest.");
        }
        JSONObject record = parseObject(metadata, "Invalid recording manifest.");
        if (!isInteger(record.opt("version"), 1) || !capture.equals(record.opt("captureId"))) {
            throw draftError("Invalid recording manifest.");
        }
        OysterunVoiceDraftFolder folder = draftFolder();
        File destination = folder.manifest(capture);
        if (destination.exists()) {
            JSONObject old = parseObject(
                OysterunVoiceDraftFolder.readText(destination, OysterunVoiceDraftFolder.MAXIMUM_MANIFEST_BYTES),
                "Invalid recording manifest."
            );
            for (String key : new String[] { "hostIdentity", "sessionId", "roomId", "composerScope", "recordingId", "audioSha256" }) {
                if (!sameString(old.opt(key), record.opt(key))) throw draftError("Recording identity conflicts with its manifest.");
            }
            String oldState = old.optString("state", "");
            String nextState = record.optString("state", "");
            if (OysterunVoiceDraftFolder.isTextCommitted(old) && !oldState.equals(nextState) && !nextState.equals("released")) {
                throw draftError("Recording was already released.");
            }
            if (intOr(record.opt("generation"), 0) < intOr(old.opt("generation"), 1)) throw draftError("Recording attempt is stale.");
        }
        if (!OysterunVoiceDraftFolder.isTextCommitted(record)) {
            if (fileUrl == null) throw draftError("Recording file is missing.");
            File file = folder.ownedRecording(fileUrl);
            if (
                file == null ||
                !file.exists() ||
                !sameString(record.opt("audioSha256"), sha256Hex(file)) ||
                !isInteger(record.opt("size"), file.length())
            ) {
                throw draftError("Recording bytes failed verification.");
            }
            record.put("nativeFileUrl", Uri.fromFile(file).toString());
        }
        byte[] data = record.toString().getBytes(StandardCharsets.UTF_8);
        // Every other file is counted once: compare by name, not by path form.
        long otherBytes = folder.regularFileBytes(destination.getName(), null);
        if (
            data.length > OysterunVoiceDraftFolder.MAXIMUM_MANIFEST_BYTES || otherBytes + data.length > OysterunVoiceDraftFolder.BUDGET_BYTES
        ) {
            throw draftError("Recording storage is full.");
        }
        writeAtomically(folder, destination, data);
        // The text commit is durable before source audio is deleted.
        String raw = record.optString("nativeFileUrl", "");
        if (OysterunVoiceDraftFolder.isTextCommitted(record) && !raw.isEmpty()) {
            File file = folder.ownedRecording(raw);
            if (file != null && file.exists() && !file.delete()) throw draftError("Could not remove the recording file.");
        }
    }

    private static void writeAtomically(OysterunVoiceDraftFolder folder, File destination, byte[] data) throws IOException {
        File temporary = new File(folder.root, "." + destination.getName() + ".tmp");
        try (FileOutputStream output = new FileOutputStream(temporary)) {
            output.write(data);
            output.getFD().sync();
        }
        if (!temporary.renameTo(destination)) {
            //noinspection ResultOfMethodCallIgnored
            temporary.delete();
            throw draftError("Could not save the recording manifest.");
        }
    }

    private OysterunVoiceDraftFolder draftFolder() throws IOException {
        // noBackupFilesDir: like the iOS folder, drafts are excluded from backups.
        File root = new File(getContext().getNoBackupFilesDir(), "OysterunVoiceDrafts");
        if (!root.isDirectory() && !root.mkdirs()) throw draftError("Recording storage is unavailable.");
        return new OysterunVoiceDraftFolder(root);
    }

    private File pendingOwnedRecording(PluginCall call) {
        String raw = call.getString("fileUrl");
        if (raw == null) return null;
        File owned = null;
        Uri uri = Uri.parse(raw);
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) {
            File candidate = new File(uri.getPath());
            try {
                if (isOwnedTemporaryRecording(candidate) && pendingRecordingPaths.contains(candidate.getCanonicalPath())) {
                    owned = candidate;
                }
            } catch (IOException ignored) {
                owned = null;
            }
        }
        if (owned == null) {
            try {
                owned = draftFolder().ownedRecording(raw);
            } catch (IOException ignored) {
                owned = null;
            }
        }
        return owned != null && owned.exists() ? owned : null;
    }

    private boolean isOwnedTemporaryRecording(File file) throws IOException {
        File canonical = file.getCanonicalFile();
        File parent = canonical.getParentFile();
        return (
            parent != null &&
            parent.equals(getContext().getCacheDir().getCanonicalFile()) &&
            canonical.getName().startsWith(TEMPORARY_PREFIX) &&
            canonical.getName().endsWith(".m4a")
        );
    }

    /** MediaRecorder.stop() throws when no audio was captured; that recording is empty. */
    private boolean stopRecorder() {
        boolean stopped = true;
        try {
            recorder.stop();
        } catch (RuntimeException error) {
            stopped = false;
        }
        recorder.release();
        return stopped;
    }

    private void cancelActiveRecording() {
        if (recorder != null) stopRecorder();
        if (recordingFile != null) {
            //noinspection ResultOfMethodCallIgnored
            recordingFile.delete();
        }
        clearActiveRecordingState();
    }

    private void clearActiveRecordingState() {
        recorder = null;
        recordingFile = null;
        recordingStartedAt = 0;
    }

    private static IOException draftError(String message) {
        return new IOException(message);
    }

    private static JSONObject parseObject(String text, String message) throws IOException {
        try {
            return new JSONObject(text);
        } catch (JSONException | NullPointerException error) {
            throw draftError(message);
        }
    }

    private static boolean sameString(Object left, Object right) {
        String a = left instanceof String ? (String) left : null;
        String b = right instanceof String ? (String) right : null;
        return a == null ? b == null : a.equals(b);
    }

    private static boolean isInteger(Object value, long expected) {
        return (value instanceof Integer || value instanceof Long) && ((Number) value).longValue() == expected;
    }

    private static long intOr(Object value, long fallback) {
        return value instanceof Integer || value instanceof Long ? ((Number) value).longValue() : fallback;
    }

    private static String sha256Hex(File file) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException error) {
            throw new IOException(error);
        }
        byte[] buffer = new byte[MAXIMUM_READ_CHUNK_BYTES];
        try (FileInputStream input = new FileInputStream(file)) {
            int count;
            while ((count = input.read(buffer)) > 0) digest.update(buffer, 0, count);
        }
        StringBuilder hex = new StringBuilder();
        for (byte value : digest.digest()) hex.append(String.format("%02x", value));
        return hex.toString();
    }

    private static String permissionLabel(PermissionState state) {
        if (state == PermissionState.GRANTED) return "granted";
        if (state == PermissionState.DENIED) return "denied";
        if (state == PermissionState.PROMPT || state == PermissionState.PROMPT_WITH_RATIONALE) return "prompt";
        return "unknown";
    }
}
