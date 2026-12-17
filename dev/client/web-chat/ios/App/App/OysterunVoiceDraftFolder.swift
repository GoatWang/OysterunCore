import Foundation

// P303: one path rule for the durable voice-draft folder.
// The folder is identified once by its canonical URL. An entry is accepted only
// when its name is a controlled name, it is not a symbolic link, and its
// canonical parent is the canonical folder (a direct child). All I/O then uses
// root.appendingPathComponent(name), never the URL a caller or an enumeration
// supplied. iOS enumerates /private/var/... entries for a /var/... folder, so
// comparing an entry with its own resolved form rejected every normal draft.
enum OysterunVoiceDraftEntryKind {
    case manifest
    case audio

    var label: String {
        switch self {
        case .manifest: return "recording manifest"
        case .audio: return "recording file"
        }
    }

    var namePattern: String {
        switch self {
        case .manifest: return "^[a-zA-Z0-9_-]{1,100}\\.json$"
        case .audio: return "^oysterun-voice-[A-Za-z0-9-]{1,100}\\.m4a$"
        }
    }
}

struct OysterunVoiceDraftFolder {
    static let maximumManifestBytes = 2 * 1024 * 1024
    static let budgetBytes = 100 * 1024 * 1024

    let root: URL

    init(root: URL) {
        self.root = OysterunVoiceDraftFolder.canonical(root)
    }

    static func canonical(_ url: URL) -> URL {
        url.resolvingSymlinksInPath().standardizedFileURL
    }

    static func error(_ message: String) -> NSError {
        NSError(domain: "OysterunVoiceDraft", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    static func isControlledName(_ name: String, kind: OysterunVoiceDraftEntryKind) -> Bool {
        name.range(of: kind.namePattern, options: .regularExpression) != nil
    }

    /// The canonical I/O URL for a controlled direct-child name (existing or not yet created).
    func child(named name: String, kind: OysterunVoiceDraftEntryKind) throws -> URL {
        guard OysterunVoiceDraftFolder.isControlledName(name, kind: kind) else {
            throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: unexpected file name.")
        }
        let target = root.appendingPathComponent(name, isDirectory: false)
        if try OysterunVoiceDraftFolder.isSymbolicLink(target) {
            throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: symbolic link refused.")
        }
        return target
    }

    /// Validates a URL from an enumeration or a stored manifest and returns the canonical I/O URL.
    func ownedChild(_ candidate: URL, kind: OysterunVoiceDraftEntryKind) throws -> URL {
        guard candidate.isFileURL else {
            throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: not a file URL.")
        }
        guard OysterunVoiceDraftFolder.canonical(candidate.deletingLastPathComponent()) == root else {
            throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: outside the draft folder.")
        }
        return try child(named: candidate.lastPathComponent, kind: kind)
    }

    /// Resource values of the entry itself (not its target); an absent entry is not a link.
    static func isSymbolicLink(_ url: URL) throws -> Bool {
        if let values = try? url.resourceValues(forKeys: [.isSymbolicLinkKey]), let isLink = values.isSymbolicLink {
            return isLink
        }
        // No resource values: the entry does not exist (a dangling link still has values).
        if (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) != nil { return true }
        if FileManager.default.fileExists(atPath: url.path) {
            throw OysterunVoiceDraftFolder.error("Invalid recording path: entry type is unavailable.")
        }
        return false
    }

    func manifest(capture: String) throws -> URL {
        guard capture.range(of: "^[a-zA-Z0-9_-]{1,100}$", options: .regularExpression) != nil else {
            throw OysterunVoiceDraftFolder.error("Invalid recording identity.")
        }
        return try child(named: capture + ".json", kind: .manifest)
    }

    /// The canonical URL of an owned durable recording, or nil when the URL is not one.
    func ownedRecording(_ url: URL) -> URL? {
        try? ownedChild(url, kind: .audio)
    }

    /// Bytes of regular files in the folder, each file counted once (by name); a symbolic link is never followed.
    func regularFileBytes(excluding name: String? = nil, where include: (String) -> Bool = { _ in true }) throws -> Int {
        try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            .filter { $0.lastPathComponent != name && include($0.lastPathComponent) }
            .reduce(0) { total, entry in
                guard let values = try? entry.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
                      values.isSymbolicLink != true, values.isRegularFile == true else { return total }
                return total + (values.fileSize ?? 0)
            }
    }

    /// Bytes of every other entry in the folder, each file counted once (by name).
    func otherBytes(excluding name: String) throws -> Int {
        try regularFileBytes(excluding: name)
    }

    /// One listing result: the valid drafts and, for every entry that breaks the path rule, an explicit
    /// rejection (name + reason). A rejected entry is never followed, modified or removed, and it never
    /// prevents the valid drafts from being listed.
    struct Listing {
        var drafts: [(metadata: String, fileUrl: String?)] = []
        var rejected: [(name: String, reason: String)] = []
    }

    func listManifests() throws -> Listing {
        var listing = Listing()
        let entries = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isSymbolicLinkKey, .isRegularFileKey])
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        for entry in entries {
            let name = entry.lastPathComponent
            let isManifestName = OysterunVoiceDraftFolder.isControlledName(name, kind: .manifest)
            let isAudioName = OysterunVoiceDraftFolder.isControlledName(name, kind: .audio)
            let kind: OysterunVoiceDraftEntryKind = isAudioName || (!isManifestName && entry.pathExtension == "m4a") ? .audio : .manifest
            do {
                guard isManifestName || isAudioName else {
                    throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: unexpected file name.")
                }
                let owned = try ownedChild(entry, kind: kind)
                guard (try? owned.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
                    throw OysterunVoiceDraftFolder.error("Invalid \(kind.label) path: not a regular file.")
                }
                guard isManifestName else { continue } // An owned recording is reached through its manifest.
                let data = try Data(contentsOf: owned)
                guard data.count <= OysterunVoiceDraftFolder.maximumManifestBytes,
                      let record = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let text = String(data: data, encoding: .utf8) else {
                    throw OysterunVoiceDraftFolder.error("Invalid recording manifest.")
                }
                var fileUrl: String?
                if !(["text_ready", "released"].contains(record["state"] as? String ?? "")),
                   let raw = record["nativeFileUrl"] as? String, let url = URL(string: raw) {
                    do {
                        fileUrl = try ownedChild(url, kind: .audio).absoluteString
                    } catch {
                        // The draft stays listable without an audio handle; the refused reference is reported.
                        listing.rejected.append((name: name, reason: error.localizedDescription))
                    }
                }
                listing.drafts.append((metadata: text, fileUrl: fileUrl))
            } catch {
                listing.rejected.append((name: name, reason: error.localizedDescription))
            }
        }
        return listing
    }

    /// Removes a manifest and the owned recording it names (if any).
    func removeManifest(capture: String) throws {
        let manifest = try manifest(capture: capture)
        guard FileManager.default.fileExists(atPath: manifest.path) else { return }
        let record = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: Any]
        if let raw = record?["nativeFileUrl"] as? String, let url = URL(string: raw),
           let owned = ownedRecording(url), FileManager.default.fileExists(atPath: owned.path) {
            try FileManager.default.removeItem(at: owned)
        }
        try FileManager.default.removeItem(at: manifest)
    }
}
