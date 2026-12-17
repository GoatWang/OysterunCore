import AVFoundation
import Capacitor
import CryptoKit
import Foundation
import UIKit

@objc(OysterunVoiceRecorderPlugin)
public class OysterunVoiceRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OysterunVoiceRecorderPlugin"
    public let jsName = "OysterunVoiceRecorder"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readChunk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveDraft", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listDrafts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeDraft", returnType: CAPPluginReturnPromise)
    ]

    private let maximumReadChunkBytes = 256 * 1024
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var recordingStartedAt: Date?
    private var pendingRecordingURLs = Set<URL>()

    public override func load() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        cancelActiveRecording()
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve([
            "available": true,
            "permission": permissionLabel(AVAudioSession.sharedInstance().recordPermission)
        ])
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted:
            call.resolve(["permission": "granted"])
        case .denied:
            call.reject("Microphone permission was denied.")
        case .undetermined:
            session.requestRecordPermission { granted in
                DispatchQueue.main.async {
                    if granted {
                        call.resolve(["permission": "granted"])
                    } else {
                        call.reject("Microphone permission was denied.")
                    }
                }
            }
        @unknown default:
            call.reject("Microphone permission state is unavailable.")
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard AVAudioSession.sharedInstance().recordPermission == .granted else {
            call.reject("Microphone permission is required.")
            return
        }
        guard recorder == nil else {
            call.reject("A voice recording is already active.")
            return
        }

        let session = AVAudioSession.sharedInstance()
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("oysterun-voice-\(UUID().uuidString).m4a")
        do {
            try session.setCategory(
                .playAndRecord,
                mode: .spokenAudio,
                options: [.defaultToSpeaker, .allowBluetooth]
            )
            try session.setActive(true)
            let nextRecorder = try AVAudioRecorder(
                url: url,
                settings: [
                    AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                    AVSampleRateKey: 44_100,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: 128_000,
                    AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
                ]
            )
            nextRecorder.prepareToRecord()
            guard nextRecorder.record() else {
                throw VoiceRecorderError.couldNotStart
            }
            recorder = nextRecorder
            recordingURL = url
            recordingStartedAt = Date()
            call.resolve([
                "started": true,
                "mimeType": "audio/mp4"
            ])
        } catch {
            try? FileManager.default.removeItem(at: url)
            deactivateAudioSession()
            call.reject("Could not start voice recording: \(error.localizedDescription)")
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        guard let activeRecorder = recorder,
              let url = recordingURL,
              let startedAt = recordingStartedAt else {
            call.reject("No voice recording is active.")
            return
        }

        let durationMs = max(
            1,
            min(600_000, Int(Date().timeIntervalSince(startedAt) * 1_000))
        )
        activeRecorder.stop()
        clearActiveRecordingState()
        deactivateAudioSession()

        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            let size = (attributes[.size] as? NSNumber)?.intValue ?? 0
            guard size > 0 else {
                try? FileManager.default.removeItem(at: url)
                call.reject("Voice recording is empty.")
                return
            }
            guard size <= 20 * 1024 * 1024, durationMs <= 600_000 else { throw draftError("Recording exceeds the limit.") }
            // Published Hosts predating P287 call stop() without draft metadata.
            // Preserve their temporary handle contract; do not invent a draft scope.
            if call.options["draftMetadata"] == nil {
                let audioSha256 = try sha256Hex(of: url)
                pendingRecordingURLs.insert(url.standardizedFileURL)
                call.resolve([
                    "fileUrl": url.absoluteString,
                    "filename": url.lastPathComponent,
                    "mimeType": "audio/mp4",
                    "durationMs": durationMs,
                    "size": size,
                    "audioSha256": audioSha256
                ])
                return
            }
            // Present but invalid metadata is never treated as a legacy caller.
            // Validate before moving audio so rejection cannot orphan a durable file.
            guard let metadata = call.getString("draftMetadata"),
                  var record = try JSONSerialization.jsonObject(with: Data(metadata.utf8)) as? [String: Any],
                  let capture = record["captureId"] as? String,
                  !capture.isEmpty else { throw draftError("Recording scope is unavailable.") }
            let folder = try draftFolder()
            let bytes = try folder.regularFileBytes(where: { $0.hasSuffix(".m4a") })
            guard bytes + size <= OysterunVoiceDraftFolder.budgetBytes else { throw draftError("Recording storage is full.") }
            let saved = try folder.child(named: url.lastPathComponent, kind: .audio)
            try FileManager.default.moveItem(at: url, to: saved)
            try protect(saved)
            let audioSha256 = try sha256Hex(of: saved)
            record["size"] = size
            record["durationMs"] = durationMs
            record["mimeType"] = "audio/mp4"
            record["audioSha256"] = audioSha256
            record["nativeFileUrl"] = saved.absoluteString
            let manifest = try JSONSerialization.data(withJSONObject: record)
            guard let text = String(data: manifest, encoding: .utf8) else { throw draftError("Invalid recording manifest.") }
            // Retain the finalized handle if the manifest transaction fails.
            // JavaScript must successfully save this same scoped manifest before
            // any chunk read or upload; otherwise it presents the unsafe-save notice.
            var draftSaved = true
            do { try persistDraft(capture: capture, metadata: text, fileUrl: saved.absoluteString) }
            catch { draftSaved = false }
            pendingRecordingURLs.insert(saved.standardizedFileURL)
            call.resolve([
                "fileUrl": saved.absoluteString,
                "filename": saved.lastPathComponent,
                "mimeType": "audio/mp4",
                "durationMs": durationMs,
                "size": size,
                "audioSha256": audioSha256,
                "draftSaved": draftSaved
            ])
        } catch {
            try? FileManager.default.removeItem(at: url)
            call.reject("Could not read voice recording: \(error.localizedDescription)")
        }
    }

    @objc func readChunk(_ call: CAPPluginCall) {
        guard UIApplication.shared.applicationState == .active else { call.reject("Unlock and return to the app to read the recording."); return }
        guard let url = pendingOwnedRecordingURL(call),
              let offset = call.getInt("offset"),
              let requestedLength = call.getInt("length") else {
            call.reject("A valid Oysterun recording handle, offset, and length are required.")
            return
        }
        guard offset >= 0,
              requestedLength > 0,
              requestedLength <= maximumReadChunkBytes else {
            call.reject("Voice recording chunk range is invalid.")
            return
        }

        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            let fileSize = (attributes[.size] as? NSNumber)?.intValue ?? 0
            guard fileSize > 0, offset < fileSize else {
                call.reject("Voice recording chunk offset is outside the file.")
                return
            }
            let boundedLength = min(requestedLength, fileSize - offset)
            let handle = try FileHandle(forReadingFrom: url)
            defer {
                try? handle.close()
            }
            try handle.seek(toOffset: UInt64(offset))
            let data = try handle.read(upToCount: boundedLength) ?? Data()
            guard !data.isEmpty, data.count == boundedLength else {
                call.reject("Could not read the requested voice recording chunk.")
                return
            }
            call.resolve([
                "offset": offset,
                "byteLength": data.count,
                "dataBase64": data.base64EncodedString(),
                "eof": offset + data.count == fileSize
            ])
        } catch {
            call.reject("Could not read voice recording chunk: \(error.localizedDescription)")
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        cancelActiveRecording()
        call.resolve(["cancelled": true])
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let url = pendingOwnedRecordingURL(call) else {
            call.reject("A valid Oysterun temporary recording URL is required.")
            return
        }
        do {
            if FileManager.default.fileExists(atPath: url.path) {
                try FileManager.default.removeItem(at: url)
            }
            pendingRecordingURLs.remove(url)
            call.resolve(["removed": true])
        } catch {
            call.reject("Could not remove voice recording: \(error.localizedDescription)")
        }
    }

    @objc private func handleAppDidEnterBackground() {
        cancelActiveRecording()
    }

    private func cancelActiveRecording() {
        recorder?.stop()
        if let url = recordingURL {
            try? FileManager.default.removeItem(at: url)
        }
        clearActiveRecordingState()
        deactivateAudioSession()
    }

    private func clearActiveRecordingState() {
        recorder = nil
        recordingURL = nil
        recordingStartedAt = nil
    }

    private func deactivateAudioSession() {
        try? AVAudioSession.sharedInstance().setActive(
            false,
            options: .notifyOthersOnDeactivation
        )
    }

    private func pendingOwnedRecordingURL(_ call: CAPPluginCall) -> URL? {
        guard let rawURL = call.getString("fileUrl"),
              let rawURLValue = URL(string: rawURL) else {
            return nil
        }
        let url = rawURLValue.standardizedFileURL
        let owned: URL
        if isOwnedTemporaryRecording(url) && pendingRecordingURLs.contains(url) {
            owned = url
        } else if let durable = ownedDurableRecording(url) {
            owned = durable
        } else {
            return nil
        }
        guard FileManager.default.fileExists(atPath: owned.path) else { return nil }
        return owned
    }

    // Finalized files and text commits survive WebView/process/origin replacement.
    private func draftError(_ message: String) -> NSError { NSError(domain: "OysterunVoiceDraft", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
    private func draftRoot() throws -> URL {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("OysterunVoiceDrafts", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try protect(root)
        return OysterunVoiceDraftFolder.canonical(root)
    }
    private func draftFolder() throws -> OysterunVoiceDraftFolder { OysterunVoiceDraftFolder(root: try draftRoot()) }
    private func protect(_ original: URL) throws {
        var url = original
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
    }
    // The canonical I/O URL of an owned durable recording (same rule as manifests), or nil.
    private func ownedDurableRecording(_ url: URL) -> URL? {
        guard let folder = try? draftFolder() else { return nil }
        return folder.ownedRecording(url)
    }
    @objc func saveDraft(_ call: CAPPluginCall) {
        do {
            guard let capture = call.getString("captureId"), let metadata = call.getString("metadata") else { throw draftError("Invalid recording manifest.") }
            try persistDraft(capture: capture, metadata: metadata, fileUrl: call.getString("fileUrl"))
            call.resolve()
        } catch { call.reject(error.localizedDescription) }
    }
    private func persistDraft(capture: String, metadata: String, fileUrl: String?) throws {
            guard metadata.utf8.count <= 2 * 1024 * 1024,
                  var record = try JSONSerialization.jsonObject(with: Data(metadata.utf8)) as? [String: Any],
                  record["version"] as? Int == 1, record["captureId"] as? String == capture else { throw draftError("Invalid recording manifest.") }
            let folder = try draftFolder()
            let destination = try folder.manifest(capture: capture)
            if FileManager.default.fileExists(atPath: destination.path), let old = try JSONSerialization.jsonObject(with: Data(contentsOf: destination)) as? [String: Any] {
                for key in ["hostIdentity", "sessionId", "roomId", "composerScope", "recordingId", "audioSha256"] {
                    guard old[key] as? String == record[key] as? String else { throw draftError("Recording identity conflicts with its manifest.") }
                }
                let oldState = old["state"] as? String ?? ""
                let nextState = record["state"] as? String ?? ""
                guard !(["text_ready", "released"].contains(oldState)) || oldState == nextState || nextState == "released" else { throw draftError("Recording was already released.") }
                guard (record["generation"] as? Int ?? 0) >= (old["generation"] as? Int ?? 1) else { throw draftError("Recording attempt is stale.") }
            }
            if !(["text_ready", "released"].contains(record["state"] as? String ?? "")), let raw = fileUrl, let requested = URL(string: raw) {
                guard let file = folder.ownedRecording(requested), FileManager.default.fileExists(atPath: file.path),
                      record["audioSha256"] as? String == (try sha256Hex(of: file)),
                      record["size"] as? Int == ((try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.intValue) else { throw draftError("Recording bytes failed verification.") }
                record["nativeFileUrl"] = file.absoluteString
            } else if !(["text_ready", "released"].contains(record["state"] as? String ?? "")) { throw draftError("Recording file is missing.") }
            let data = try JSONSerialization.data(withJSONObject: record)
            // Every other file is counted once: compare by name, not by URL form.
            let otherBytes = try folder.otherBytes(excluding: destination.lastPathComponent)
            guard data.count <= OysterunVoiceDraftFolder.maximumManifestBytes, otherBytes + data.count <= OysterunVoiceDraftFolder.budgetBytes else { throw draftError("Recording storage is full.") }
            try data.write(to: destination, options: [.atomic, .completeFileProtection])
            try protect(destination)
            // The text commit is durable before source audio is deleted.
            if ["text_ready", "released"].contains(record["state"] as? String ?? ""), let raw = record["nativeFileUrl"] as? String, let requested = URL(string: raw), let file = folder.ownedRecording(requested), FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }
    @objc func listDrafts(_ call: CAPPluginCall) {
        do {
            let listing = try draftFolder().listManifests()
            let drafts: [[String: Any]] = listing.drafts.map { draft in
                var entry: [String: Any] = ["metadata": draft.metadata]
                if let fileUrl = draft.fileUrl { entry["fileUrl"] = fileUrl }
                return entry
            }
            // Each refused entry is reported explicitly; valid drafts are returned regardless.
            let rejected: [[String: Any]] = listing.rejected.map { ["name": $0.name, "reason": $0.reason] }
            for entry in listing.rejected { NSLog("[oysterun-voice-draft] rejected %@: %@", entry.name, entry.reason) }
            call.resolve(["drafts": drafts, "rejected": rejected])
        } catch { call.reject(error.localizedDescription) }
    }
    @objc func removeDraft(_ call: CAPPluginCall) {
        do {
            guard let capture = call.getString("captureId") else { throw draftError("Invalid recording identity.") }
            try draftFolder().removeManifest(capture: capture)
            call.resolve()
        } catch { call.reject(error.localizedDescription) }
    }

    private func sha256Hex(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer {
            try? handle.close()
        }
        var hasher = SHA256()
        while true {
            let data = try handle.read(upToCount: maximumReadChunkBytes) ?? Data()
            if data.isEmpty {
                break
            }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private func removePendingRecordings() {
        for url in pendingRecordingURLs {
            try? FileManager.default.removeItem(at: url)
        }
        pendingRecordingURLs.removeAll()
    }

    private func isOwnedTemporaryRecording(_ url: URL) -> Bool {
        let resolvedURL = url.standardizedFileURL.resolvingSymlinksInPath()
        let temporaryDirectory = FileManager.default.temporaryDirectory
            .standardizedFileURL
            .resolvingSymlinksInPath()
        return resolvedURL.deletingLastPathComponent() == temporaryDirectory &&
            resolvedURL.lastPathComponent.hasPrefix("oysterun-voice-") &&
            resolvedURL.pathExtension == "m4a"
    }

    private func permissionLabel(
        _ permission: AVAudioSession.RecordPermission
    ) -> String {
        switch permission {
        case .granted:
            return "granted"
        case .denied:
            return "denied"
        case .undetermined:
            return "prompt"
        @unknown default:
            return "unknown"
        }
    }
}

private enum VoiceRecorderError: LocalizedError {
    case couldNotStart

    var errorDescription: String? {
        "AVAudioRecorder could not start."
    }
}
