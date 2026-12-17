// P303 native regression: compiled together with ios/App/App/OysterunVoiceDraftFolder.swift by
// scripts/test-p303-voice-draft-paths.mjs and run on real files. macOS, like iOS, has /var -> /private/var,
// so both URL forms of the same draft folder are exercised.
import Foundation

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if condition { print("PASS \(name)") } else { failures += 1; print("FAIL \(name)") }
}
func throwsMessage(_ body: () throws -> Void) -> String? {
    do { try body(); return nil } catch { return error.localizedDescription }
}

let fm = FileManager.default
let scratch = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
// Build the two textual forms of the same folder: /var/... and /private/var/...
let canonicalScratch = scratch.resolvingSymlinksInPath().standardizedFileURL.path
let varForm: String
let privateForm: String
// A fixture under /var (macOS temp, iOS device containers) exercises both URL forms. An iOS Simulator
// data container has no /private form; that run uses one form and reports the two-form checks as n/a.
let dualForm = canonicalScratch.hasPrefix("/private/var/") || canonicalScratch.hasPrefix("/var/")
if dualForm {
    let real = (try? fm.destinationOfSymbolicLink(atPath: "/var")) ?? ""
    guard real == "private/var" || real == "/private/var" else { print("FAIL host has no /var -> /private/var link"); exit(1) }
    varForm = canonicalScratch.hasPrefix("/private/var/") ? String(canonicalScratch.dropFirst("/private".count)) : canonicalScratch
    privateForm = "/private" + varForm
} else {
    varForm = canonicalScratch
    privateForm = canonicalScratch
    print("INFO single-form fixture (no /private form here): \(canonicalScratch)")
}
let rootVar = URL(fileURLWithPath: varForm, isDirectory: true).appendingPathComponent("OysterunVoiceDrafts", isDirectory: true)
let rootPrivate = URL(fileURLWithPath: privateForm, isDirectory: true).appendingPathComponent("OysterunVoiceDrafts", isDirectory: true)
try fm.createDirectory(at: rootVar, withIntermediateDirectories: true)
let outside = URL(fileURLWithPath: varForm, isDirectory: true).appendingPathComponent("outside", isDirectory: true)
try fm.createDirectory(at: outside, withIntermediateDirectories: true)
if dualForm { check(rootVar.path.hasPrefix("/var/") && rootPrivate.path.hasPrefix("/private/var/"), "fixture uses /var and /private/var forms of one folder") } else { print("N/A two URL forms (single-form fixture)") }

let folderVar = OysterunVoiceDraftFolder(root: rootVar)
let folderPrivate = OysterunVoiceDraftFolder(root: rootPrivate)
check(folderVar.root == folderPrivate.root, "both root forms give one canonical draft root")
let root = folderVar.root

// Drafts written the way the shipped plugin wrote them (root-based URLs).
let audioName = "oysterun-voice-\(UUID().uuidString).m4a"
let audio = root.appendingPathComponent(audioName)
try Data(repeating: 7, count: 1000).write(to: audio, options: .atomic)
func manifest(_ capture: String, state: String, nativeFileUrl: String?) throws -> URL {
    var record: [String: Any] = ["version": 1, "captureId": capture, "state": state]
    if let nativeFileUrl { record["nativeFileUrl"] = nativeFileUrl }
    let url = try folderVar.manifest(capture: capture)
    try JSONSerialization.data(withJSONObject: record).write(to: url, options: .atomic)
    return url
}
_ = try manifest("stuck-text-ready", state: "text_ready", nativeFileUrl: nil)
_ = try manifest("untranscribed", state: "saved_local", nativeFileUrl: audio.absoluteString)

// Root cause observation: the enumerated form differs from its own resolved form.
let enumerated = try fm.contentsOfDirectory(at: rootVar, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
let anyPrivate = enumerated.contains { $0.path.hasPrefix("/private/") }
print("INFO enumerated manifest form: \(anyPrivate ? "/private/var" : "/var"); old rule accepts: \(enumerated.allSatisfy { $0.resolvingSymlinksInPath() == $0 })")
if dualForm { check(anyPrivate && !enumerated.allSatisfy { $0.resolvingSymlinksInPath() == $0 }, "root cause reproduced: the old resolved-form rule rejects normal enumerated manifests") } else { print("N/A root-cause reproduction (single-form fixture)") }

for (label, folder) in [("/var", folderVar), ("/private/var", folderPrivate)] {
    let listing = try? folder.listManifests()
    let listed = listing?.drafts ?? []
    check(listed.count == 2 && listing?.rejected.isEmpty == true, "\(label) root: existing text_ready and untranscribed manifests are listed, nothing refused")
    let withAudio = listed.first { $0.metadata.contains("untranscribed") }
    check(withAudio?.fileUrl == root.appendingPathComponent(audioName).absoluteString, "\(label) root: owned recording URL is root + name")
}
for (label, form) in [("/var", rootVar), ("/private/var", rootPrivate)] {
    let entry = form.appendingPathComponent("stuck-text-ready.json")
    check((try? folderVar.ownedChild(entry, kind: .manifest)) == root.appendingPathComponent("stuck-text-ready.json"), "\(label) entry accepted and mapped to root + name")
    check(folderVar.ownedRecording(form.appendingPathComponent(audioName)) == root.appendingPathComponent(audioName), "\(label) recording accepted and mapped to root + name")
}

// Budget: every file counted once even when the folder enumerates /private/var URLs.
let manifestBytes = (try fm.attributesOfItem(atPath: root.appendingPathComponent("untranscribed.json").path)[.size] as? NSNumber)?.intValue ?? 0
let stuckBytes = (try fm.attributesOfItem(atPath: root.appendingPathComponent("stuck-text-ready.json").path)[.size] as? NSNumber)?.intValue ?? 0
check((try? folderPrivate.otherBytes(excluding: "untranscribed.json")) == 1000 + stuckBytes, "budget excludes the destination once and counts each other file once")
check((try? folderVar.otherBytes(excluding: "new.json")) == 1000 + stuckBytes + manifestBytes, "budget without the destination counts every file once")

// R1: one valid draft plus a symlinked manifest, a symlinked recording and a wrongly named file. Each bad
// entry is refused individually with its reason; the valid draft stays listable, restorable and removable,
// and no bad entry is followed, modified or removed.
let linkTarget = outside.appendingPathComponent("target.json")
try Data("{\"version\":1,\"captureId\":\"linked\",\"state\":\"text_ready\"}".utf8).write(to: linkTarget)
let linkTargetBytes = try Data(contentsOf: linkTarget)
try fm.createSymbolicLink(at: root.appendingPathComponent("linked.json"), withDestinationURL: linkTarget)
let audioLinkName = "oysterun-voice-\(UUID().uuidString).m4a"
try Data(repeating: 1, count: 10).write(to: outside.appendingPathComponent("outside.m4a"))
try fm.createSymbolicLink(at: root.appendingPathComponent(audioLinkName), withDestinationURL: outside.appendingPathComponent("outside.m4a"))
try Data("{}".utf8).write(to: root.appendingPathComponent("bad name.json"))
let mixed = try folderPrivate.listManifests()
let reasons = Dictionary(uniqueKeysWithValues: mixed.rejected.map { ($0.name, $0.reason) })
check(mixed.drafts.count == 2 && mixed.drafts.contains { $0.metadata.contains("untranscribed") && $0.fileUrl == audio.absoluteString }, "valid drafts are still listed (with their audio handle) next to bad entries")
check(reasons["linked.json"]?.contains("symbolic link refused") == true, "symlinked manifest refused individually: symbolic link refused")
check(reasons[audioLinkName]?.contains("symbolic link refused") == true, "symlinked recording refused individually: symbolic link refused")
check(reasons["bad name.json"]?.contains("unexpected file name") == true, "wrongly named file refused individually: unexpected file name")
check(mixed.rejected.count == 3, "exactly the three bad entries are reported")
check((try? fm.destinationOfSymbolicLink(atPath: root.appendingPathComponent("linked.json").path)) == linkTarget.path && (try? Data(contentsOf: linkTarget)) == linkTargetBytes, "symlinked manifest and its target untouched")
check((try? fm.destinationOfSymbolicLink(atPath: root.appendingPathComponent(audioLinkName).path)) != nil && fm.fileExists(atPath: outside.appendingPathComponent("outside.m4a").path), "symlinked recording and its target untouched")
check((try? Data(contentsOf: root.appendingPathComponent("bad name.json"))) == Data("{}".utf8), "wrongly named file untouched")
check(throwsMessage { _ = try folderVar.manifest(capture: "linked") }?.contains("symbolic link refused") == true, "save/remove addressed at a symlinked manifest is refused")
check(folderVar.ownedRecording(root.appendingPathComponent(audioLinkName)) == nil, "symlinked recording is never an owned handle")
check((try? folderVar.otherBytes(excluding: "none.json")) == 1000 + stuckBytes + manifestBytes + 2, "budget never follows a symlink (counts regular files only, each once)")
_ = try manifest("points-at-link", state: "saved_local", nativeFileUrl: root.appendingPathComponent(audioLinkName).absoluteString)
_ = try manifest("points-outside", state: "saved_local", nativeFileUrl: outside.appendingPathComponent(audioName).absoluteString)
let referencing = try folderVar.listManifests()
check(referencing.drafts.first { $0.metadata.contains("points-at-link") }.map { $0.fileUrl == nil } == true, "a manifest naming a symlinked recording is listed without an audio handle")
check(referencing.rejected.contains { $0.name == "points-outside.json" && $0.reason.contains("outside the draft folder") }, "a manifest naming a recording outside the folder is reported: outside the draft folder")
try folderVar.removeManifest(capture: "points-at-link")
try folderVar.removeManifest(capture: "points-outside")
check(fm.fileExists(atPath: outside.appendingPathComponent("outside.m4a").path), "removal never follows a symlinked recording out of the folder")
try fm.createSymbolicLink(at: root.appendingPathComponent("dangling.json"), withDestinationURL: outside.appendingPathComponent("missing.json"))
check((try? folderVar.listManifests())?.rejected.contains { $0.name == "dangling.json" && $0.reason.contains("symbolic link refused") } == true, "dangling symlinked manifest refused individually")
try Data("not json".utf8).write(to: root.appendingPathComponent("corrupt.json"))
let withCorrupt = try folderVar.listManifests()
check(withCorrupt.rejected.contains { $0.name == "corrupt.json" } && withCorrupt.drafts.count == 2, "an unreadable manifest is refused individually; valid drafts still listed")
for name in ["dangling.json", "corrupt.json"] { try fm.removeItem(at: root.appendingPathComponent(name)) }

check(throwsMessage { _ = try folderVar.ownedChild(outside.appendingPathComponent("stuck-text-ready.json"), kind: .manifest) }?.contains("outside the draft folder") == true, "manifest outside the folder refused")
check(throwsMessage { _ = try folderVar.ownedChild(root.appendingPathComponent("../outside/x.json"), kind: .manifest) }?.contains("outside the draft folder") == true, "path escaping the folder refused")
check(folderVar.ownedRecording(outside.appendingPathComponent(audioName)) == nil, "recording outside the folder is not owned")
for bad in ["bad name.json", "a.b.json", "x.JSON.json", "voice.m4a.json"] {
    check(throwsMessage { _ = try folderVar.ownedChild(root.appendingPathComponent(bad), kind: .manifest) }?.contains("unexpected file name") == true, "non-controlled manifest name refused: \(bad)")
}
check(throwsMessage { _ = try folderVar.child(named: "voice.m4a", kind: .audio) }?.contains("unexpected file name") == true, "non-controlled recording name refused")
check(throwsMessage { _ = try folderVar.manifest(capture: "../x") } == "Invalid recording identity.", "capture identity outside the controlled form refused")

// Stuck manifests are removable with their audio, through the same canonical rule.
try folderPrivate.removeManifest(capture: "stuck-text-ready")
try folderPrivate.removeManifest(capture: "untranscribed")
check(!fm.fileExists(atPath: root.appendingPathComponent("stuck-text-ready.json").path), "stuck text_ready manifest removed")
check(!fm.fileExists(atPath: root.appendingPathComponent("untranscribed.json").path) && !fm.fileExists(atPath: audio.path), "untranscribed manifest and its recording removed")
let afterRemoval = try folderVar.listManifests()
check(afterRemoval.drafts.isEmpty && afterRemoval.rejected.count == 3, "after removing the valid drafts the three bad entries remain, still refused")
for name in ["linked.json", audioLinkName, "bad name.json"] { try fm.removeItem(at: root.appendingPathComponent(name)) }

// Atomic write / read / remove through the canonical URL.
let atomic = try folderPrivate.manifest(capture: "atomic")
try JSONSerialization.data(withJSONObject: ["version": 1, "captureId": "atomic", "state": "saved_local"]).write(to: atomic, options: .atomic)
check(atomic == root.appendingPathComponent("atomic.json") && ((try? folderVar.listManifests())?.drafts.count ?? 0) == 1, "atomic write is read back through the listing")
try folderVar.removeManifest(capture: "atomic")
check(((try? folderVar.listManifests())?.drafts.count ?? -1) == 0, "removed manifest is gone; empty folder lists nothing")

print(failures == 0 ? "P303 native draft folder: all checks passed" : "P303 native draft folder: \(failures) failure(s)")
exit(failures == 0 ? 0 : 1)
