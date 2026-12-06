import Foundation
import Testing
@testable import EckoMenuCore

@Suite struct NativeNotifications {
    private let id = "4b63941e-1277-42d5-88d6-164a218981a6"

    private func event(focus: String = "null", expires: String = "2026-12-06T12:00:02.000Z", identifier: String? = nil, slot: String = "done") throws -> NotifyEvent {
        try NotifyEvent.decode(Data("""
        {"id":"\(identifier ?? id)","title":"Ecko","body":"Test","slot":"\(slot)","expires_at":"\(expires)","focus":\(focus)}
        """.utf8))
    }

    @Test func decodesTheDaemonEventAndExpiresAtTheBoundary() throws {
        let value = try event()
        #expect(value.id == id)
        #expect(value.body == "Test")
        #expect(value.slot == .done)
        #expect(!value.isExpired(at: value.expiresAt.addingTimeInterval(-0.001)))
        #expect(value.isExpired(at: value.expiresAt))
    }

    @Test func malformedDatesIDsAndSlotsAreRejected() {
        #expect(throws: (any Error).self) { try event(expires: "yesterday") }
        #expect(throws: (any Error).self) { try event(identifier: "../../visual") }
        #expect(throws: (any Error).self) { try event(slot: "surprise") }
        #expect(throws: (any Error).self) { try NotifyEvent.decode(Data("{}".utf8)) }
    }

    @Test func onlyFullAuthorizationWithAlertsCanPost() {
        for authorization in ["denied", "notDetermined", "provisional", "ephemeral", "unknown"] {
            #expect(VisualAck.outcome(authorization: authorization, alertsEnabled: true) == .denied)
        }
        #expect(VisualAck.outcome(authorization: "authorized", alertsEnabled: true) == .posted)
        #expect(VisualAck.outcome(authorization: "authorized", alertsEnabled: false) == .denied)
    }

    @Test func ackRequestHasABoundedBodyAndUsesTheIsolatedPort() throws {
        let value = try event()
        let ack = VisualAck(outcome: .posted, authorization: "authorized", listed: false, detail: String(repeating: "x", count: 250))
        let request = try ack.request(id: value.id, port: 8998)
        #expect(request.url?.absoluteString == "http://127.0.0.1:8998/visual/\(id)")
        #expect(request.httpMethod == "POST")
        let data = try #require(request.httpBody)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["outcome"] as? String == "posted")
        #expect(body["listed"] as? Bool == false)
        #expect((body["detail"] as? String)?.count == 200)
    }

    @Test func focusValidationRejectsPayloadCommandsAndEscapingSockets() throws {
        #expect(FocusHint.validApp("com.apple.Terminal"))
        for app in ["Terminal", "com.apple.Terminal;open", "-evil", "a..b", "com.apple.Terminal\n"] { #expect(!FocusHint.validApp(app)) }
        #expect(FocusHint.validTmuxPane("%12"))
        #expect(!FocusHint.validTmuxPane("%12;open"))
        #expect(!FocusHint.validTmuxPane("%12\n"))
        #expect(FocusHint.validHerdrPane("pane-12"))
        #expect(!FocusHint.validHerdrPane("../12"))
        let root = URL(fileURLWithPath: "/Users/test/.config/herdr/sessions", isDirectory: true)
        #expect(FocusHint.allowedSocket("/Users/test/.config/herdr/sessions/a/herdr.sock", root: root))
        #expect(!FocusHint.allowedSocket("/Users/test/.config/herdr/sessions/../evil.sock", root: root))
        #expect(!FocusHint.allowedSocket("/Users/test/.config/herdr/sessions-other/a.sock", root: root))
        #expect(!FocusHint.allowedSocket("/tmp/evil.sock", root: root))
    }

    @Test func socketSymlinksCannotEscapeTheSessionsDirectory() throws {
        let scratch = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let root = scratch.appending(path: "sessions")
        let outside = scratch.appending(path: "outside")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: root.appending(path: "escape"), withDestinationURL: outside)
        #expect(!FocusHint.allowedSocket(root.appending(path: "escape/herdr.sock").path, root: root))
    }

    @Test func aVisualSubscriptionIsExplicit() {
        #expect(DaemonSession.eventsRequest(port: 8998, visual: true).url?.query == "visual=1")
        #expect(DaemonSession.eventsRequest(port: 8998).url?.query == nil)
    }
}
