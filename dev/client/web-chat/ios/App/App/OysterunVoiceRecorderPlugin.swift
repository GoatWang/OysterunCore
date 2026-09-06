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
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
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
        removePendingRecordings()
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
            Int(Date().timeIntervalSince(startedAt) * 1_000)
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
        } catch {
            try? FileManager.default.removeItem(at: url)
            call.reject("Could not read voice recording: \(error.localizedDescription)")
        }
    }

    @objc func readChunk(_ call: CAPPluginCall) {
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
        removePendingRecordings()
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
        guard isOwnedTemporaryRecording(url),
              pendingRecordingURLs.contains(url),
              FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        return url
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
