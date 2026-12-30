import Foundation
import Testing
@testable import DictationCore

@MainActor
private final class Stub: CaptureIO, DictationOrigin, InsertionTarget {
    var secureInput = false
    var isFrontmost = true
    func origin() -> DictationOrigin? { self }
    var foreground = true
    var held = true
    var input: HoldInput { held ? .held : .released }
    var deny = false
    var expiry = Date().addingTimeInterval(60)
    var loseGrant = false
    var deferGrant = false
    var failFirstRelease = false
    var grant: CheckedContinuation<Void, Never>?
    var begins = 0
    var releaseDuringSetup = false
    var disposed = 0
    var releases = [Int]()
    var acquired: (@MainActor () -> Void)?
    var result: (@MainActor (Result<String, SpeechFailure>) -> Void)?
    var startFailure: SpeechFailure?
    var hints = [String]()
    var cleaned: String?
    var delayCleanup = false
    var pendingCleanup: CheckedContinuation<Void, Never>?
    var returnedCleanup = false
    var cleanupCalls = 0
    func clean(_ text: String) async throws -> String {
        cleanupCalls += 1
        defer { returnedCleanup = true }
        if delayCleanup { await withCheckedContinuation { pendingCleanup = $0 } }
        guard let cleaned else { throw CancellationError() }
        return cleaned
    }
    var canCapture = true
    var needsAccess = false
    var canInsert = true
    var canCopy = true
    var destinations = 0
    var copies = [String]()
    var insertions = [String]()
    var onRestore: (() -> Void)?
    var restores = 0
    func activate() { foreground = true }
    func destination() throws -> InsertionTarget? {
        if !foreground { destinations += 1 }
        if needsAccess { throw CocoaError(.userCancelled) }
        return canCapture ? self : nil
    }
    func restore(valid: () -> Bool) async -> Bool {
        restores += 1
        foreground = false
        onRestore?()
        return valid() && isFrontmost
    }
    func insert(_ text: String, valid: () -> Bool) -> Bool {
        guard valid(), canInsert else { return false }
        insertions.append(text)
        return true
    }
    func copy(_ text: String) -> Bool {
        guard canCopy else { return false }
        copies.append(text)
        return true
    }
    func acquire(_ id: UUID) async throws -> Date {
        if deferGrant { await withCheckedContinuation { grant = $0 } }
        acquired?()
        if deny { throw CancellationError() }
        return expiry
    }
    func check(_ id: UUID) async throws -> Date {
        if loseGrant { throw CancellationError() }
        return expiry
    }
    func start(vocabulary: [String], completion: @escaping @MainActor (Result<String, SpeechFailure>) -> Void) throws {
        if releaseDuringSetup { held = false }
        hints = vocabulary
        result = completion
      if let startFailure { completion(.failure(startFailure)) }
    }
    func startAudio() throws { begins += 1 }
    func finish() throws {}
    func dispose() { disposed += 1 }
    func release(_ id: UUID, words: Int) async throws {
        releases.append(words)
        if failFirstRelease && releases.count == 1 { throw CancellationError() }
    }
}

@Suite @MainActor
struct SessionTests {
    let settings = DictationSettings(shortcut: .rightOption, vocabulary: ["Ecko"])

    private func wait(at location: SourceLocation = #_sourceLocation, until ready: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !ready() && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        try #require(ready(), sourceLocation: location)
    }

    @Test func reportsTheOnDeviceFailureBeforeStartingAudio() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        io.startFailure = SpeechFailure(NSError(domain: "kLSRErrorDomain", code: 201))
        session.begin(hold: false)
        try await wait { !io.releases.isEmpty }
        #expect(session.notice.contains("Keyboard"))
        #expect(io.begins == 0)
        #expect(io.releases == [0])
        #expect(session.text.isEmpty)
        #expect(SpeechFailure(NSError(domain: "other", code: 201)) != .disabled)
        #expect(SpeechFailure(NSError(domain: "kLSRErrorDomain", code: 102)) == .missingLanguage)
    }

    @Test func meterUsesCurrentSamplesOnly() {
        func measure(_ samples: [Float], stride: Int = 1) -> [Float] {
            samples.withUnsafeBufferPointer { InputLevels.measure($0.baseAddress!, frames: $0.count / stride, stride: stride) }
        }
        let silence = measure([Float](repeating: 0, count: 1024))
        #expect(silence == Array(repeating: 0, count: InputLevels.count))
        let soft = measure([Float](repeating: 0.01, count: 1024))
        let loud = measure([Float](repeating: -0.4, count: 1024))
        #expect(loud[0] > soft[0] && soft[0] > 0)
        #expect(measure([Float](repeating: 2, count: 1024)).allSatisfy { $0 == 1 })
        #expect(measure([0, 1, 0, 1], stride: 2) == silence)
        #expect(measure([.nan]) == silence)
        let edge = measure([Float](repeating: 0, count: 1023) + [1])
        #expect(edge.last! > 0 && edge.first == 0)
    }

    @Test func cleanupRejectsCodeAndSemanticChanges() {
        for text in ["git push --force", "cat /tmp/file", "https://example.com", "ed@example.org", "3.14", "config_key", "x.y", "myModule", "status()", "hi\nthere"] {
            #expect(!TextCleanup.accepts(text + ".", original: text))
        }
        #expect(TextCleanup.accepts("Hello, Ed.", original: "Hello Ed"))
        #expect(!TextCleanup.accepts("Hello, Eli.", original: "Hello Ed"))
        #expect(!TextCleanup.accepts("Hello Ed!", original: "Hello Ed?"))
        #expect(!TextCleanup.accepts("Hello,Ed", original: "Hello Ed"))
    }

    @Test(arguments: ["unavailable", "timeout", "cancel", "modified", "unsafe", "disabled", "end"])
    func cleanupKeepsOriginalAndInvalidatesStaleDelivery(_ scenario: String) async throws {
        let io = Stub()
        let session = Session(io: io, cleanupTimeout: scenario == "timeout" ? .milliseconds(250) : .seconds(8))
        io.cleaned = scenario == "unavailable" ? nil : (scenario == "unsafe" ? "Hello Sam" : "Hello, Ed.")
        io.delayCleanup = ["cancel", "timeout", "end"].contains(scenario)
        var prefs = settings
        prefs.afterDictation = .copy
        prefs.cleanup = scenario != "disabled"
        session.arm(prefs, generation: session.generation, approved: .copy)
        session.begin(hold: false)
        try await wait { io.begins == 1 }
        session.finish()
        io.result?(.success("Hello Ed"))
        try await wait { session.phase != .releasing }
        try await wait { scenario == "disabled" || io.cleanupCalls > 0 }
        if scenario == "cancel" { session.cancel() }
        if scenario == "end" { session.disarm() }
        try await wait { session.phase == .idle }
        if io.delayCleanup {
            io.pendingCleanup?.resume()
            try await wait { io.returnedCleanup }
        }
        #expect(session.phase == .idle)
        #expect(io.releases == [2])
        #expect(io.copies == (scenario == "disabled" ? ["Hello Ed"] : []))
        #expect(io.cleanupCalls == (scenario == "disabled" ? 0 : 1))
        if scenario == "modified" {
            #expect(session.text == "Hello, Ed.")
            #expect(session.original == "Hello Ed")
            session.useOriginal()
        }
        #expect(session.text == (["end", "disabled"].contains(scenario) ? "" : "Hello Ed"))
        #expect(session.original.isEmpty)
    }

    @Test(arguments: ["I'm ready", "it's 3 pm", "iPhone", "well-known", "McDonald", "Hello  Ed", "hello\nthere"])
    func skippingPunctuationPreservesApprovedCopy(_ words: String) async throws {
        let io = Stub()
        let session = Session(io: io)
        var prefs = settings
        prefs.cleanup = true
        prefs.afterDictation = .copy
        session.arm(prefs, generation: session.generation, approved: .copy)
        session.begin(hold: false)
        try await wait { io.begins == 1 }
        session.finish()
        io.result?(.success(words))
        try await wait { session.phase == .idle }
        #expect(io.cleanupCalls == 0 && io.copies == [words])
        #expect(session.text.isEmpty)
    }

    @Test func deliveryNeedsASeparateLocalGrantAndManualStartNeverPastes() async throws {
        for (requested, approved, copies) in [(AfterDictation.copy, AfterDictation.review, 0), (.copy, .paste, 0), (.review, .copy, 1), (.copy, .copy, 1), (.insert, .insert, 0), (.paste, .paste, 0)] {
            let io = Stub()
            let session = Session(io: io)
            var prefs = settings
            prefs.afterDictation = requested
            session.arm(prefs, generation: session.generation, approved: approved)
            session.begin(hold: false)
            try await wait { io.begins == 1 }
            session.finish()
            io.result?(.success("hello"))
            try await wait { session.phase == .idle }
            #expect(io.copies.count == copies)
            #expect(io.insertions.isEmpty && io.destinations == 0)
            #expect(session.text == (copies == 0 ? "hello" : ""))
        }
    }

    @Test(arguments: ["matched", "unavailable", "changed", "revoked", "cancelled", "clipboard", "secure", "menuDismissed", "lostFocus"], [AfterDictation.insert, .paste])
    func pasteOnlyToOriginalTarget(_ scenario: String, mode: AfterDictation) async throws {
        let io = Stub()
        io.foreground = false
        io.canCapture = scenario != "unavailable"
        io.canInsert = scenario != "changed"
        io.canCopy = scenario != "clipboard"
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .paste
        session.arm(prefs, generation: session.generation, approved: mode)
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        #expect(io.destinations == 1 && io.begins == 1)
        if scenario == "cancelled" { session.cancel() } else { session.finish() }
        io.onRestore = {
            session.lostFocus()
            if scenario == "revoked" { session.disarm() }
            if scenario == "secure" { io.secureInput = true }
            if scenario == "menuDismissed" { io.canInsert = false }
            if scenario == "lostFocus" { io.isFrontmost = false }
        }
        io.result?(.success("hello"))
        try await wait { session.phase == .idle }
        let inserted = ["matched", "clipboard"].contains(scenario)
        let copied = mode == .paste && scenario == "matched"
        #expect(io.insertions == (inserted ? ["hello"] : []))
        #expect(io.copies == (copied ? ["hello"] : []))
        #expect(session.delivered == (mode == .insert ? inserted : copied))
        let discarded = scenario == "cancelled" || scenario == "revoked"
        #expect(session.text == (session.delivered || discarded ? "" : "hello"))
        if scenario == "menuDismissed" { #expect(session.notice.contains("Copy")) }
    }

    @Test(arguments: ["tap", "chord", "hold"])
    func pasteReadsTheFieldOnlyAfterTheHold(_ gesture: String) async throws {
        let io = Stub()
        io.foreground = false
        io.canCapture = false
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .paste
        session.arm(prefs, generation: session.generation, approved: .paste)
        session.begin(hold: true)
        try await Task.sleep(for: .milliseconds(50))
        #expect(io.destinations == 0)
        if gesture != "hold" {
            io.held = false
            if gesture == "tap" { session.finish() } else { session.cancel() }
            try await Task.sleep(for: .milliseconds(350))
            #expect(io.destinations == 0 && io.begins == 0)
            return
        }
        io.canCapture = true
        try await wait { session.phase == .listening }
        session.finish()
        io.result?(.success("hello"))
        try await wait { session.phase == .idle }
        #expect(io.destinations == 1 && io.insertions == ["hello"])
    }

    @Test func permissionPromptDoesNotActivateOrRecord() async throws {
        let io = Stub()
        io.foreground = false
        io.needsAccess = true
        let session = Session(io: io)
        session.arm(settings, generation: session.generation, approved: .insert)
        session.begin(hold: true)
        try await wait { session.phase == .idle }
        #expect(io.destinations == 1 && !io.foreground && io.begins == 0)
        #expect(session.notice.contains("hold again"))
        io.needsAccess = false
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        session.finish()
        io.result?(.success("hello"))
        try await wait { session.phase == .idle }
        #expect(io.insertions == ["hello"] && io.copies.isEmpty)
    }

    @Test func clipboardHoldReturnsFocusWithoutReadingTheField() async throws {
        let io = Stub()
        io.foreground = false
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .copy
        session.arm(prefs, generation: session.generation, approved: .copy)
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        session.finish()
        io.result?(.success("copied"))
        try await wait { session.phase == .idle }
        #expect(io.copies == ["copied"])
        #expect(io.destinations == 0)
        #expect(io.restores == 1)
        #expect(!io.foreground)
    }

    @Test(arguments: ["secure", "switched"])
    func unsafeOriginCannotStart(_ scenario: String) async throws {
        let io = Stub()
        io.foreground = false
        io.secureInput = scenario == "secure"
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .paste
        session.arm(prefs, generation: session.generation, approved: .paste)
        session.begin(hold: true)
        if scenario == "switched" { io.isFrontmost = false }
        try await wait { session.phase == .idle }
        #expect(io.destinations == 0 && io.begins == 0 && io.restores == 0)
        #expect(io.copies.isEmpty && io.insertions.isEmpty)
    }

    @Test(arguments: [true, false])
    func secureInputExplainsWhyCaptureDidNotStart(_ hold: Bool) async throws {
        let io = Stub()
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .copy
        session.arm(prefs, generation: session.generation, approved: .copy)
        session.begin(hold: false)
        try await wait { session.phase == .listening }
        session.finish()
        io.result?(.success("first"))
        try await wait { session.phase == .idle }
        #expect(session.delivered)
        io.secureInput = true
        session.begin(hold: hold)
        #expect(session.phase == .idle && !session.delivered)
        #expect(session.notice.contains("Secure Input") && session.notice.contains("try again"))
        #expect(io.begins == 1 && io.releases == [1] && io.copies == ["first"])
    }

    @Test(arguments: [AfterDictation.review, .copy, .insert, .paste])
    func losingFocusDuringReleaseKeepsFinalForManualReviewOnly(_ mode: AfterDictation) async throws {
        let io = Stub()
        io.foreground = false
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = mode
        session.arm(prefs, generation: session.generation, approved: mode)
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        session.finish()
        io.result?(.success("finished"))
        #expect(session.phase == .releasing)
        io.foreground = false
        session.lostFocus()
        session.lostFocus()
        io.foreground = true
        try await wait { session.phase == .idle }
        #expect(session.text == "finished" && session.notice.contains("review"))
        #expect(!session.delivered && io.restores == 0 && io.copies.isEmpty && io.insertions.isEmpty)
        #expect(io.releases == [1])
        session.disarm()
        #expect(session.text.isEmpty && session.notice.isEmpty)
    }

    @Test(arguments: [true, false])
    func cancelDuringReleaseSuppressesAutomaticDelivery(_ endSession: Bool) async throws {
        let io = Stub()
        let session = Session(io: io)
        var prefs = settings
        prefs.afterDictation = .copy
        session.arm(prefs, generation: session.generation, approved: .copy)
        session.begin(hold: false)
        try await wait { io.begins == 1 }
        session.finish()
        io.result?(.success("private"))
        session.lostFocus()
        if endSession { session.disarm() } else { session.cancel() }
        try await wait { session.phase == .idle }
        #expect(session.text.isEmpty && session.notice.isEmpty)
        #expect(io.copies.isEmpty)
        #expect(io.releases == [1])
    }

    @Test func preHeldInputCannotStartARecording() {
        let key: UInt16 = 61
        #expect(HoldInput.sample(key: key, monitoring: true, mouseButtons: 0) { $0 == key } == .held)
        #expect(HoldInput.sample(key: key, monitoring: true, mouseButtons: 0) { $0 == key || $0 == 53 } == .invalid)
        #expect(HoldInput.sample(key: key, monitoring: true, mouseButtons: 1) { $0 == key } == .invalid)
        #expect(HoldInput.sample(key: key, monitoring: false, mouseButtons: 0) { _ in false } == .invalid)
    }

    @Test func wordsDoNotRequireSpaces() {
        #expect(Session.words("今日はいい天気です") > 1)
        #expect(Session.words("Hello, Ecko! ...") == 2)
    }

    @Test func unarmedAndDenied() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.begin(hold: false)
        await Task.yield()
        #expect(io.begins == 0)
        session.arm(settings, generation: session.generation)
        io.deny = true
        session.begin(hold: false)
        try await wait { !io.releases.isEmpty }
        #expect(io.begins == 0)
        #expect(io.releases == [0])
    }

    @Test func expiredOrRevokedGrantFailsBeforeAudio() async throws {
        for expired in [true, false] {
            let io = Stub()
            if expired { io.expiry = .distantPast } else { io.loseGrant = true }
            let session = Session(io: io)
            session.arm(settings, generation: session.generation)
            session.begin(hold: false)
            try await wait { !io.releases.isEmpty }
            #expect(io.releases == [0])
            #expect(io.begins == 0)
        }
    }

    @Test func endInvalidatesPendingConsent() async throws {
        let io = Stub()
        let session = Session(io: io)
        let pending = session.generation
        let response = Task { session.arm(settings, generation: pending) }
        session.disarm()
        #expect(await response.value == false)
        #expect(session.settings == nil)
    }

    @Test func lateGrantAfterFailedEarlyReleaseIsReleasedAgain() async throws {
        let io = Stub()
        io.deferGrant = true
        io.failFirstRelease = true
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: false)
        try await wait { io.grant != nil }
        let grant = try #require(io.grant)
        session.cancel()
        try await wait { !io.releases.isEmpty }
        #expect(io.releases == [0])
        grant.resume()
        try await wait { io.releases.count == 2 }
        #expect(io.releases == [0, 0])
        #expect(io.begins == 0)
    }

    @Test func cancelWhileGrantPending() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        io.acquired = { session.cancel() }
        io.deny = true
        session.begin(hold: false)
        try await wait { !io.releases.isEmpty }
        #expect(io.begins == 0)
        #expect(io.releases == [0])
    }

    @Test func foregroundRequiredAndLateResultsDiscarded() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        io.acquired = { io.foreground = false }
        session.begin(hold: false)
        try await wait { !io.releases.isEmpty }
        #expect(io.begins == 0)
        io.acquired = nil
        io.foreground = true
        session.begin(hold: false)
        try await wait { io.begins == 1 }
        #expect(io.begins == 1)
        session.cancel()
        io.result?(.success("private text"))
        try await wait { io.releases.count == 2 }
        #expect(io.releases == [0, 0])
        #expect(session.text.isEmpty)
    }

    @Test func releaseFinishesAndCountsOnlyFinal() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        #expect(io.hints == ["Ecko"])
        session.finish()
        io.result?(.success("Hello, Ecko!"))
        io.result?(.success("duplicate"))
        try await wait { session.phase == .idle }
        #expect(io.releases == [2])
        #expect(session.text == "Hello, Ecko!")
        #expect(io.disposed == 1)
    }

    @Test func physicalReleaseBeforeTapCallbackStillFinishes() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: true)
        try await wait { session.phase == .listening }
        io.held = false
        try await wait { session.phase == .transcribing }
        #expect(session.phase == .transcribing)
        session.finish()
        io.result?(.success("Hello"))
        try await wait { session.phase == .idle }
        #expect(io.releases == [1])
    }

    @Test func releaseDuringAudioSetupDoesNotStart() async throws {
        let io = Stub()
        io.releaseDuringSetup = true
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: true)
        try await wait { !io.releases.isEmpty }
        #expect(io.begins == 0)
        #expect(io.releases == [0])
    }

    @Test func resultIsCommittedBeforeCleanupAndCannotReappear() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: false)
        try await wait { io.begins == 1 }
        session.finish()
        io.result?(.success("Done"))
        #expect(session.phase == .releasing)
        #expect(session.text == "Done")
        session.disarm()
        #expect(!session.arm(settings, generation: session.generation))
        try await wait { session.phase == .idle }
        #expect(session.text.isEmpty)
        #expect(session.settings == nil)
    }

    @Test func earlyReleaseNeverOpens() async throws {
        let io = Stub()
        let session = Session(io: io)
        session.arm(settings, generation: session.generation)
        session.begin(hold: true)
        session.finish()
        try await wait { session.phase == .idle }
        #expect(io.begins == 0)
        #expect(io.releases.isEmpty)
    }
}
