import Foundation
import Observation
import NaturalLanguage

public enum HoldKey: String, Codable, Sendable {
    case rightOption, leftOption, rightControl, leftControl

    public var label: String {
        switch self {
        case .rightOption: "Right Option (Alt)"
        case .leftOption: "Left Option (Alt)"
        case .rightControl: "Right Control"
        case .leftControl: "Left Control"
        }
    }
}

public enum HoldInput: Sendable {
    case held, released, invalid

    public static func sample(key: UInt16, monitoring: Bool, mouseButtons: Int, pressed: (UInt16) -> Bool) -> Self {
        guard monitoring, mouseButtons == 0,
              !(UInt16(0)...127).contains(where: { $0 != key && pressed($0) }) else { return .invalid }
        return pressed(key) ? .held : .released
    }
}

public enum IslandAppearance: String, Decodable, Sendable { case original, smoked, clear, velvet, aurora }
public enum IslandAccent: String, Decodable, Sendable { case neutral, blue, mint, coral, violet }

public enum AfterDictation: String, Decodable, Sendable {
    case review, copy, insert, paste

    public var inserts: Bool { self == .insert || self == .paste }
}

@MainActor
public protocol InsertionTarget: AnyObject {
    func insert(_ text: String, valid: () -> Bool) -> Bool
}

@MainActor
public protocol DictationOrigin: AnyObject {
    var isFrontmost: Bool { get }
    func destination() throws -> InsertionTarget?
    func restore(valid: () -> Bool) async -> Bool
}

public struct DictationSettings: Decodable, Sendable {
    public let shortcut: HoldKey
    public let vocabulary: [String]
    public var appearance: IslandAppearance?
    public var accent: IslandAccent?
    public var afterDictation: AfterDictation?
    public var cleanup: Bool?
}

public enum SpeechFailure: Error {
    case disabled, missingLanguage, unauthorized, noSpeech, unavailable

    public init(_ error: NSError) {
        switch (error.domain, error.code) {
        case ("kLSRErrorDomain", 201): self = .disabled
        case ("kLSRErrorDomain", 102): self = .missingLanguage
        case ("kAFAssistantErrorDomain", 1700): self = .unauthorized
        case ("kAFAssistantErrorDomain", 1110): self = .noSpeech
        default: self = .unavailable
        }
    }

    var message: String {
        switch self {
        case .disabled: "macOS reports Siri or Dictation is off. Check System Settings → Keyboard → Dictation, then reopen this app."
        case .missingLanguage: "Wait for your Dictation language to download in System Settings → Keyboard, then try again."
        case .unauthorized: "Allow Speech Recognition in System Settings → Privacy & Security, then reopen Dictation."
        case .noSpeech: "No final speech detected. Try again."
        case .unavailable: "On-device speech recognition stopped. Check your Dictation language and try again."
        }
    }
}

@MainActor
public protocol CaptureIO: AnyObject {
    var foreground: Bool { get }
    var input: HoldInput { get }
    var secureInput: Bool { get }
    func origin() -> DictationOrigin?
    func copy(_ text: String) -> Bool
    func clean(_ text: String) async throws -> String
    func activate()
    func acquire(_ id: UUID) async throws -> Date
    func check(_ id: UUID) async throws -> Date
    func start(vocabulary: [String], completion: @escaping @MainActor (Result<String, SpeechFailure>) -> Void) throws
    func startAudio() throws
    func finish() throws
    func dispose()
    func release(_ id: UUID, words: Int) async throws
}

@Observable @MainActor
public final class Session {
    public enum Phase { case idle, holding, preparing, listening, transcribing, releasing, cleaning }
    public private(set) var phase = Phase.idle
    public private(set) var text = ""
    public private(set) var original = ""
    public private(set) var notice = ""
    public private(set) var settings: DictationSettings?
    public private(set) var usingKey = false
    public private(set) var action: AfterDictation = .review
    public private(set) var delivered = false
    private var returningFocus = false
    private var reviewOnly = false
    private var origin: DictationOrigin?
    private var destination: InsertionTarget?
    private let io: any CaptureIO
    private var attempt: UUID?
    private var watchdog: Task<Void, Never>?
    private var checking: Task<Void, Never>?

    private var cleanup: Task<Void, Never>?
    private var cleanupID: UUID?
    private let cleanupTimeout: Duration

    public init(io: any CaptureIO, cleanupTimeout: Duration = .seconds(8)) {
        self.io = io
        self.cleanupTimeout = cleanupTimeout
    }

    public private(set) var generation = UUID()

    @discardableResult
    public func arm(_ settings: DictationSettings, generation: UUID, approved: AfterDictation = .review) -> Bool {
        guard phase == .idle, self.settings == nil, generation == self.generation else { return false }
        self.settings = settings
        action = approved
        notice = ""
        return true
    }

    public func disarm() {
        generation = UUID()
        settings = nil
        action = .review
        delivered = false
        cancel()
        discard()
    }

    public func discard() { text = ""; original = ""; notice = "" }

    public func useOriginal() {
        guard !original.isEmpty else { return }
        text = original
        original = ""
        notice = "Original dictation."
    }

    public func begin(hold: Bool) {
        guard let settings, phase == .idle, text.isEmpty else { return }
        delivered = false
        guard !io.secureInput else {
            notice = "Secure Input is on. Leave the password field or close the app using it, then try again."
            return
        }
        origin = hold && action != .review && !io.foreground ? io.origin() : nil
        let id = UUID()
        attempt = id
        usingKey = hold
        phase = hold ? .holding : .preparing
        notice = ""
        Task { [self] in
            if hold {
                try? await Task.sleep(for: .milliseconds(350))
                guard attempt == id else { return }
                guard io.input == .held else { cancel(); return }
                guard origin?.isFrontmost != false else { cancel(); return }
                if action.inserts {
                    do { destination = try origin?.destination() }
                    catch {
                        cancel()
                        notice = "Allow access to the destination app, then hold again. Or end this session and choose Copy."
                        return
                    }
                }
                guard io.input == .held, origin?.isFrontmost != false else { cancel(); return }
                io.activate()
                for _ in 0..<12 where !io.foreground {
                    try? await Task.sleep(for: .milliseconds(40))
                    guard attempt == id else { return }
                    guard io.input == .held else { cancel(); return }
                }
            }
            guard attempt == id else { return }
            guard io.foreground else { cancel("Bring Dictation to the front and try again."); return }
            phase = .preparing
            do {
                let deadline = ContinuousClock.now + .seconds(6)
                let expiry = try await io.acquire(id)
                guard attempt == id else {
                    try? await io.release(id, words: 0)
                    return
                }
                guard expiry.timeIntervalSinceNow >= 50, ContinuousClock.now < deadline,
                      io.foreground, !hold || io.input == .held else { cancel(); return }
                try io.start(vocabulary: settings.vocabulary) { [weak self] result in
                    guard let self, self.attempt == id else { return }
                    switch result {
                    case .failure(let failure): self.cancel(failure.message)
                    case .success(let text) where self.phase == .transcribing && !text.isEmpty:
                        self.close(id, result: text, message: "Review and copy your text.")
                    case .success: self.cancel(SpeechFailure.noSpeech.message)
                    }
                }
                guard attempt == id else { return }
                let confirmed = try await io.check(id)
                guard attempt == id else { return }
                guard expiry == confirmed, confirmed.timeIntervalSinceNow >= 50, ContinuousClock.now < deadline,
                      io.foreground, !hold || io.input == .held else { cancel(); return }
                try io.startAudio()
                phase = .listening
                monitor(id)
            } catch CaptureProblem.unsafeGuard {
                if attempt == id { cancel("Stop other captures, quit Dictation and check config.json.dictation-capture.json beside your config. Move it aside only if no capture is active.") }
            } catch CaptureProblem.configMismatch {
                if attempt == id { cancel("Use the same config.json location for the daemon and Dictation, then reopen the app.") }
            } catch {
                if attempt == id { cancel("Check Ecko, microphone mute, other captures and on-device speech.") }
            }
        }
    }

    private func monitor(_ id: UUID) {
        watchdog = Task {
            let deadline = ContinuousClock.now + .seconds(40)
            while attempt == id && phase == .listening {
                guard io.foreground, !io.secureInput else { cancel(); return }
                if usingKey {
                    switch io.input {
                    case .held: break
                    case .released: finish(); return
                    case .invalid: cancel(); return
                    }
                }
                if ContinuousClock.now >= deadline { finish(); return }
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        checking = Task {
            while attempt == id {
                do {
                    try await Task.sleep(for: .milliseconds(350))
                    guard attempt == id else { return }
                    _ = try await io.check(id)
                } catch {
                    if attempt == id { cancel("Microphone muted or capture reservation lost.") }
                    return
                }
            }
        }
    }

    public func finish() {
        guard let id = attempt else { return }
        if phase == .holding || phase == .preparing { cancel(); return }
        guard phase == .listening else { return }
        phase = .transcribing
        watchdog?.cancel()
        do { try io.finish() } catch { cancel(); return }
        watchdog = Task {
            try? await Task.sleep(for: .seconds(8))
            if attempt == id { cancel("Transcription timed out.") }
        }
    }

    public func lostFocus() {
        guard !returningFocus else { return }
        if phase == .releasing {
            reviewOnly = true
            if !text.isEmpty { notice = "Focus changed. Your text is here for review." }
            return
        }
        cancel()
    }

    public func cancel(_ message: String = "") {
        if phase == .releasing {
            discard()
            notice = message
            return
        }
        if phase == .cleaning {
            cleanup?.cancel()
            cleanup = nil
            cleanupID = nil
            watchdog?.cancel()
            phase = .idle
            usingKey = false
            notice = message.isEmpty ? "Original kept for review." : "\(message) Original kept for review."
            return
        }
        guard let id = attempt else { return }
        close(id, result: nil, message: phase == .holding ? "" : message)
    }

    static func words(_ text: String) -> Int {
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = text
        return tokenizer.tokens(for: text.startIndex..<text.endIndex).count
    }

    private func close(_ id: UUID, result: String?, message: String) {
        attempt = nil
        let target = destination
        let source = origin
        destination = nil
        origin = nil
        watchdog?.cancel()
        checking?.cancel()
        notice = message
        if phase == .holding { usingKey = false; phase = .idle; return }
        reviewOnly = false
        phase = .releasing
        io.dispose()
        if settings != nil, let result { text = result }
        let words = result.map(Self.words) ?? 0
        let token = generation
        Task {
            defer { if phase == .releasing { phase = .idle; usingKey = false } }
            do { try await io.release(id, words: words) }
            catch {
                if generation == token { notice = "Could not confirm release or usage. Review your text before trying again." }
                return
            }
            guard let result, generation == token, text == result, !reviewOnly, io.foreground else { return }
            if settings?.cleanup == true && TextCleanup.prose(result) {
                startCleanup(result, id: id, token: token, origin: source, target: target)
            } else {
                await deliver(result, token: token, origin: source, target: target)
            }
        }
    }

    private func startCleanup(_ result: String, id: UUID, token: UUID, origin: DictationOrigin?, target: InsertionTarget?) {
        phase = .cleaning
        cleanupID = id
        let deadline = ContinuousClock.now + cleanupTimeout
        watchdog = Task {
            try? await Task.sleep(until: deadline, clock: .continuous)
            if cleanupID == id { cancel("Cleanup timed out.") }
        }
        cleanup = Task {
            guard cleanupID == id else { return }
            let suggestion = try? await io.clean(result)
            guard cleanupID == id, generation == token else { return }
            guard ContinuousClock.now < deadline else { cancel("Cleanup timed out."); return }
            cleanupID = nil
            cleanup = nil
            watchdog?.cancel()
            phase = .idle
            defer { usingKey = false }
            guard io.foreground, let suggestion, TextCleanup.accepts(suggestion, original: result) else {
                notice = "Cleanup unavailable or unsafe. Original kept for review."
                return
            }
            if suggestion != result {
                original = result
                text = suggestion
                notice = "Review the suggested punctuation before copying."
                return
            }
            phase = .releasing
            await deliver(result, token: token, origin: origin, target: target)
            phase = .idle
        }
    }

    private func deliver(_ result: String, token: UUID, origin: DictationOrigin?, target: InsertionTarget?) async {
        guard action != .review, io.foreground else { return }
        func valid() -> Bool { generation == token && text == result && !io.secureInput }
        guard valid() else { return }
        returningFocus = true
        defer { returningFocus = false }
        if action.inserts {
            guard let origin, let target else {
                notice = "Use Copy. To insert, allow Accessibility and hold the shortcut in a supported, non-private text field."
                return
            }
            guard await origin.restore(valid: valid), valid(), origin.isFrontmost,
                  target.insert(result, valid: valid) else {
                if valid() { notice = "Could not verify insertion. Check the original field, then use Copy if needed." }
                return
            }
        }
        guard valid() else { return }
        if action != .insert && !io.copy(result) {
            notice = action == .paste ? "Inserted, but the clipboard failed. Copy manually if needed." : "Could not copy. Your text is here for review."
            return
        }
        delivered = true
        text = ""
        notice = switch action {
        case .insert: "Inserted."
        case .paste: "Inserted and copied."
        case .copy: "Copied to the clipboard."
        case .review: ""
        }
        if action == .copy, let origin, io.foreground {
            _ = await origin.restore { self.generation == token && self.delivered && !self.io.secureInput }
        }
    }
}
