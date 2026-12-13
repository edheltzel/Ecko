import AppKit
import AVFoundation
import Carbon.HIToolbox
import DictationCore
@preconcurrency import Speech

@Observable @MainActor
final class InputMeter {
    var bars = [Float](repeating: 0, count: InputLevels.count)
}

@MainActor
final class Microphone: CaptureIO {
    let client = LocalClient()
    let shortcut = ShortcutMonitor()
    weak var window: DictationPanel?
    private(set) var meter = InputMeter()
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var ownsGuard = false

    var foreground: Bool {
        NSApp.isActive && window?.isKeyWindow == true && window?.occlusionState.contains(.visible) == true
    }

    var input: HoldInput { shortcut.input }

    func clean(_ text: String) async throws -> String { try await TextCleanup.suggest(text) }

    var secureInput: Bool { IsSecureEventInputEnabled() }

    func origin() -> DictationOrigin? { OriginalApplication() }

    func copy(_ text: String) -> Bool {
        let board = NSPasteboard.general
        board.clearContents()
        return board.setString(text, forType: .string)
    }

    func activate() {
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    func authorize(valid: () -> Bool) async -> Bool {
        guard valid(), foreground, await AVCaptureDevice.requestAccess(for: .audio), valid() else { return false }
        let permission = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard valid(), permission == .authorized, let local = SFSpeechRecognizer(), local.supportsOnDeviceRecognition else { return false }
        recognizer = local
        return true
    }

    func acquire(_ id: UUID) async throws -> Date {
        try await client.reservation("acquire", id: id)
    }

    func check(_ id: UUID) async throws -> Date {
        let expiry = try await client.reservation("check", id: id)
        guard capture.stillOwner else { throw CancellationError() }
        return expiry
    }

    func release(_ id: UUID, words: Int) async throws {
        try await client.reservation("release", id: id, words: words)
    }

    func start(vocabulary: [String], completion: @escaping @MainActor (Result<String, SpeechFailure>) -> Void) throws {
        guard foreground, !secureInput, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
              SFSpeechRecognizer.authorizationStatus() == .authorized,
              let recognizer, recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { throw CancellationError() }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.contextualStrings = vocabulary
        request.shouldReportPartialResults = false
        request.taskHint = .dictation
        try capture.publish("recording")
        ownsGuard = true
        let engine = AVAudioEngine()
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CancellationError() }
        self.request = request
        self.engine = engine
        recognition = recognizer.recognitionTask(with: request) { @Sendable result, error in
            guard result?.isFinal == true || error != nil else { return }
            let outcome: Result<String, SpeechFailure>
            if let error { outcome = .failure(SpeechFailure(error as NSError)) }
            else { outcome = .success(result?.bestTranscription.formattedString ?? "") }
            Task { @MainActor in completion(outcome) }
        }
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { @Sendable [weak meter] buffer, _ in
            request.append(buffer)
            guard let samples = buffer.floatChannelData?[0] else { return }
            let bars = InputLevels.measure(samples, frames: Int(buffer.frameLength), stride: buffer.stride)
            Task { @MainActor [weak meter] in meter?.bars = bars }
        }
    }

    func startAudio() throws {
        guard let engine, foreground, !secureInput else { throw CancellationError() }
        try engine.start()
    }

    func finish() throws {
        stopAudio()
        guard capture.stillOwner else { throw CancellationError() }
        try capture.publish("transcribing")
        request?.endAudio()
    }

    private func stopAudio() {
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
        meter = InputMeter()
    }

    func dispose() {
        stopAudio()
        recognition?.cancel()
        recognition = nil
        request = nil
        if ownsGuard && capture.stillOwner {
            do { try capture.publish("idle") }
            catch { NSApp.terminate(nil) }
        }
        ownsGuard = false
    }

    private var capture: DictationGuard { DictationGuard(path: URL(fileURLWithPath: client.guardPath)) }
}

struct DictationGuard {
    let path: URL

    private struct State: Codable {
        let state: String
        let pid: Int32
        let updated_at: String
    }

    private func existing() throws -> State? {
        let descriptor = open(path.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard descriptor >= 0 else {
            if errno == ENOENT { return nil }
            throw CaptureProblem.unsafeGuard
        }
        let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == geteuid(), info.st_nlink == 1, info.st_size <= 4096 else { throw CaptureProblem.unsafeGuard }
        let data = try file.read(upToCount: 4097) ?? Data()
        guard data.count == info.st_size else { throw CaptureProblem.unsafeGuard }
        if let state = try? JSONDecoder().decode(State.self, from: data) { return state }
        if let partial = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if partial["state"] as? String == "idle" { return nil }
            if partial["pid"] != nil || partial["state"] != nil { throw CaptureProblem.unsafeGuard }
        } else if String(decoding: data, as: UTF8.self).contains("pid") {
            throw CaptureProblem.unsafeGuard
        }
        return nil
    }

    var stillOwner: Bool {
        guard let state = try? existing() else { return false }
        return state.pid == getpid() && ["recording", "transcribing"].contains(state.state)
    }

    func publish(_ state: String) throws {
        let files = FileManager.default
        if state == "recording" {
            if let previous = try existing(), previous.state != "idle" {
                guard previous.pid > 0, kill(previous.pid, 0) != 0, errno == ESRCH else { throw CaptureProblem.unsafeGuard }
            }
        } else if !stillOwner {
            throw CaptureProblem.unsafeGuard
        }
        let folder = path.deletingLastPathComponent()
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let tmp = folder.appending(path: UUID().uuidString)
        let value = State(state: state, pid: getpid(), updated_at: Date().ISO8601Format())
        guard files.createFile(atPath: tmp.path, contents: try JSONEncoder().encode(value), attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        guard rename(tmp.path, path.path) == 0 else {
            try? files.removeItem(at: tmp)
            throw CocoaError(.fileWriteUnknown)
        }
    }
}
