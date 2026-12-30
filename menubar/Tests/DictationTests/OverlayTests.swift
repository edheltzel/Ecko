import AppKit
import Testing
@testable import EckoDictation

@MainActor
@Test func overlayPriorityDoesNotSubstituteForActivation() {
    _ = NSApplication.shared
    let panel = DictationPanel()
    let island = DictationIsland(meter: InputMeter(), appearance: .original, accent: .blue, phase: .listening,
                                 shortcut: .rightOption, holding: true, action: .paste, delivered: false,
                                 cancel: {}, finish: {}, start: {}, end: {}, reduceMotion: false)
    panel.host(island)
    #expect(panel.frame.size == CGSize(width: 318, height: 54))
    #expect(panel.canBecomeKey && !panel.canBecomeMain)
    #expect(!panel.styleMask.contains(.titled))
    #expect(!panel.styleMask.contains(.nonactivatingPanel))
    #expect(panel.collectionBehavior.contains(.canJoinAllApplications))
    #expect(panel.collectionBehavior.contains(.moveToActiveSpace))
    #expect(panel.collectionBehavior.isDisjoint(with: [.primary, .auxiliary]))
    panel.prioritize(true)
    #expect(panel.level == .statusBar)
    panel.prioritize(false)
    #expect(panel.level == .floating)
    #expect(!panel.isVisible && !panel.isKeyWindow)
}

@MainActor
@Test func movedPanelKeepsItsTitlePositionThroughResizeAndRecording() throws {
    _ = NSApplication.shared
    let panel = DictationPanel()
    let screen = try #require(NSScreen.main).visibleFrame
    panel.fit(CGSize(width: 480, height: 300))
    let top = NSPoint(x: screen.minX + 20, y: screen.maxY - 20)
    panel.setFrameTopLeftPoint(top)
    panel.fit(CGSize(width: 480, height: 420))
    #expect(panel.frame.minX == top.x && panel.frame.maxY == top.y)
    panel.fit(CGSize(width: 318, height: 54), compact: true)
    #expect(panel.frame.minY == screen.minY + 32)
    panel.fit(CGSize(width: 480, height: 300))
    #expect(panel.frame.minX == top.x && panel.frame.maxY == top.y)
}

@MainActor
@Test func writableTextAreasCanOmitEnabledButCannotOverrideDisabledOrFailedReads() {
    for missing in [AXError.attributeUnsupported, .noValue] {
        #expect(OriginalField.allowsEditing(role: kAXTextAreaRole, status: missing, enabled: nil, writable: true))
        #expect(!OriginalField.allowsEditing(role: kAXTextAreaRole, status: missing, enabled: nil, writable: false))
        #expect(!OriginalField.allowsEditing(role: kAXTextFieldRole, status: missing, enabled: nil, writable: true))
    }
    #expect(!OriginalField.allowsEditing(role: kAXTextAreaRole, status: .success, enabled: false, writable: true))
    #expect(!OriginalField.allowsEditing(role: kAXTextAreaRole, status: .cannotComplete, enabled: nil, writable: true))
}

@MainActor
@Test func onlyTheOriginalWindowFieldAndRangeAreEligible() {
    func editor(_ pid: pid_t = 3, window: Int = 1, field: Int = 7, start: Int = 20, length: Int = 0) -> FieldIdentity<Int> {
        FieldIdentity(pid: pid, window: window, field: field, selection: NSRange(location: start, length: length))
    }
    let menuSearch = editor()
    #expect(OriginalField.supports(role: kAXTextFieldRole, status: .success, subrole: kAXSearchFieldSubrole))
    #expect(OriginalField.supports(role: kAXTextAreaRole, status: .noValue, subrole: nil))
    #expect(!OriginalField.supports(role: kAXTextFieldRole, status: .success, subrole: kAXSecureTextFieldSubrole))
    #expect(!OriginalField.supports(role: kAXTextFieldRole, status: .cannotComplete, subrole: nil))
    #expect(!OriginalField.supports(role: kAXMenuItemRole, status: .noValue, subrole: nil))
    #expect(menuSearch == editor())
    for changed in [editor(4), editor(window: 2), editor(field: 8), editor(start: 21), editor(length: 1)] {
        #expect(menuSearch != changed)
    }
}

@MainActor
@Test func maintenanceOrReplacedImagePreventsLaunch() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let image = try #require(Bundle.main.executablePath)
    #expect(Delegate.acquireLock(directory: folder.path, executable: "/usr/bin/true") == nil)
    let owner = try #require(Delegate.acquireLock(directory: folder.path, executable: image))
    defer { Darwin.close(owner) }
    #expect(Delegate.acquireLock(directory: folder.path, executable: image) == nil)
}

@Test func privateGuardRecoversOnlyWhenSafe() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let files = FileManager.default
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: folder) }
    let path = folder.appending(path: "config.json.dictation-capture.json")
    let capture = DictationGuard(path: path)
    for invalid in ["", "{}", "broken", #"{"state":"idle"}"#, #"{"state":"recording","pid":2147483647,"updated_at":"old"}"#] {
        try Data(invalid.utf8).write(to: path)
        try capture.publish("recording")
        #expect(capture.stillOwner)
        #expect(throws: (any Error).self) { try capture.publish("recording") }
        try capture.publish("transcribing")
        try capture.publish("idle")
        #expect(!capture.stillOwner)
    }
    for unsafe in ["{\"pid\":\(getpid())}", #"{"state":"recording"}"#, #"{"state":"transcribing","pid":1,"updated_at":"now"}"#] {
        try Data(unsafe.utf8).write(to: path)
        #expect(throws: (any Error).self) { try capture.publish("recording") }
        #expect(try Data(contentsOf: path) == Data(unsafe.utf8))
    }
    let external = folder.appending(path: "external.json")
    try files.moveItem(at: path, to: external)
    try Data("{}".utf8).write(to: external)
    try files.createSymbolicLink(at: path, withDestinationURL: external)
    #expect(throws: (any Error).self) { try capture.publish("recording") }
    #expect(try files.destinationOfSymbolicLink(atPath: path.path) == external.path)
    #expect(try Data(contentsOf: external) == Data("{}".utf8))
}
