import AppKit
import Carbon.HIToolbox
import DictationCore
import SwiftUI

@MainActor
final class DictationPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init() {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 460, height: 360),
                   styleMask: [.borderless], backing: .buffered, defer: true)
        title = "Ecko Dictation"
        collectionBehavior = [.canJoinAllApplications, .moveToActiveSpace, .transient, .ignoresCycle]
        isReleasedWhenClosed = false
        isRestorable = false
        hidesOnDeactivate = false
        isOpaque = false
        backgroundColor = .clear
        animationBehavior = .none
        isMovableByWindowBackground = true
        level = .floating
    }

    func host<Content: View>(_ content: Content) {
        let view = NSHostingView(rootView: content)
        view.sizingOptions = [.intrinsicContentSize]
        contentView = view
        fit(view.fittingSize)
    }

    func prioritize(_ active: Bool) {
        level = active ? .statusBar : .floating
    }

    func fit(_ size: CGSize) {
        guard size.width > 0, size.height > 0, let bounds = (screen ?? NSScreen.main)?.visibleFrame else { return }
        let frame = NSRect(x: bounds.midX - size.width / 2, y: bounds.minY + 32, width: size.width, height: size.height)
        setFrame(constrainFrameRect(frame.integral, to: screen), display: true, animate: false)
        invalidateShadow()
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
           event.keyCode == kVK_ANSI_Q || event.keyCode == kVK_ANSI_W {
            close()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }
}

@main @MainActor
final class Delegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    static func main() {
        let app = NSApplication.shared
        let support = NSHomeDirectory() + "/Library/Application Support/ecko"
        guard let lock = acquireLock(directory: support, executable: Bundle.main.executablePath) else {
            let alert = NSAlert()
            alert.messageText = "Ecko Dictation is unavailable"
            alert.informativeText = "Wait for Ecko maintenance to finish, then choose Dictate again. If this continues, reinstall the menu bar app."
            app.activate()
            alert.runModal()
            return
        }
        defer { Darwin.close(lock) }
        let delegate = Delegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private let panel = DictationPanel()

    func applicationDidFinishLaunching(_ notification: Notification) {
        mic.window = panel
        panel.delegate = self
        panel.host(DictationView(mic: mic, session: session))
        mic.activate()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        mic.activate()
        return false
    }

    func windowDidResignKey(_ notification: Notification) { session.lostFocus() }
    func applicationDidResignActive(_ notification: Notification) { session.lostFocus() }
    func windowWillClose(_ notification: Notification) {
        end()
        NSApp.terminate(nil)
    }

    static func acquireLock(directory: String, executable: String?) -> Int32? {
        let lock = Darwin.open(directory, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard lock >= 0 else { return nil }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0, let executable, RunningImage.matches(executable) else {
            Darwin.close(lock)
            return nil
        }
        return lock
    }

    let mic = Microphone()
    lazy var session = Session(io: mic)

    func end() {
        mic.shortcut.stop()
        session.disarm()
    }

    func applicationWillTerminate(_ notification: Notification) { end() }
}

private struct DictationView: View {
    let mic: Microphone
    let session: Session
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var global = false
    @State private var arming = false
    @State private var notice = ""
    @State private var preview: DictationSettings?
    @State private var approved: AfterDictation = .review

    private var status: String {
        switch session.phase {
        case .idle: session.settings == nil ? "Private dictation" : session.text.isEmpty ? "Ready" : "Your dictation"
        case .holding, .preparing: "Preparing…"
        case .listening: "Listening"
        case .transcribing: "Transcribing on this Mac…"
        case .releasing: "Finishing…"
        case .cleaning: "Cleaning up on this Mac…"
        }
    }

    private var busy: Bool { session.phase != .idle && session.phase != .holding }

    private var compact: Bool {
        session.settings != nil && (busy || (session.text.isEmpty && (session.notice.isEmpty || session.delivered)))
    }

    private func end() {
        mic.shortcut.stop()
        session.disarm()
        notice = ""
    }

    var body: some View {
        Group {
            if compact {
                DictationIsland(meter: mic.meter, appearance: session.settings?.appearance ?? .original,
                                accent: session.settings?.accent ?? .neutral, phase: session.phase,
                                shortcut: global ? session.settings?.shortcut : nil, holding: session.usingKey,
                                action: session.action, delivered: session.delivered,
                                cancel: { session.cancel() }, finish: { session.finish() },
                                start: { session.begin(hold: false) }, end: end, reduceMotion: reduceMotion)
            } else {
                panel.background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
            }
        }
        .fixedSize()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { mic.window?.fit($0) }
        .onChange(of: busy) { _, active in mic.window?.prioritize(active) }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in end() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in end() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in end() }
        .onReceive(DistributedNotificationCenter.default().publisher(for: Notification.Name("com.apple.screenIsLocked"))) { _ in end() }
        .onChange(of: session.generation) { approved = .review }
        .onChange(of: global) { approved = .review }
        .task { preview = try? await mic.client.settings() }
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Label("Ecko · \(status)", systemImage: "mic")
                    .font(.title2.bold())
                Spacer()
                if session.settings != nil {
                    Button("End session", action: end)
                }
                Button { mic.window?.close() } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).accessibilityLabel("Quit Ecko Dictation").help("Quit Ecko Dictation")
            }
            if session.settings != nil {
                if !session.text.isEmpty {
                    ScrollView {
                        Text(session.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(height: 130)
                    reviewActions
                } else {
                    Button("Back to island") { session.discard(); notice = "" }
                }
                Text(notice.isEmpty ? session.notice : notice).foregroundStyle(.secondary)
            } else {
                consent
            }
        }
        .padding(24)
        .frame(width: 460, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var reviewActions: some View {
        HStack {
            if !session.original.isEmpty {
                Button("Use original") { session.useOriginal(); notice = "" }
            }
            Button("Discard") { session.discard(); notice = "" }
            Spacer()
            Button("Copy") {
                notice = mic.copy(session.text) ? "Copied to the clipboard." : "Could not copy."
            }.buttonStyle(.borderedProminent)
        }.disabled(session.phase != .idle)
    }

    @ViewBuilder private var consent: some View {
        Text("Allow the microphone and on-device speech for this window’s session. Wait for Listening before speaking. Release the shortcut or select ✓ to finish (40 seconds maximum). Review and copy manually unless you opt in below.")
        Toggle("Use global hold shortcut: \(preview?.shortcut.label ?? "checking…")", isOn: $global)
            .disabled(arming)
        Text("Optional Input Monitoring observes modifier changes and other key presses to cancel chords. No keys are saved or blocked. The island takes focus during a hold. A menu may close. Leaving the island cancels recording.")
            .foregroundStyle(.secondary)
        if preview?.cleanup == true {
            Text("On-device punctuation cleanup is on. Review any changes before copying. No audio goes to the model.")
        }
        if let action = preview?.afterDictation, action != .review {
            let paste = action == .paste
            Toggle(paste ? "Insert into the original field and copy this session" : "Copy each result to the clipboard this session",
                   isOn: Binding(get: { approved == action }, set: { approved = $0 ? action : .review }))
                .disabled(arming || (paste && !global))
            Text(paste ? "Needs the global shortcut, Accessibility and a supported field. Replaces the selection and clipboard, never submits. Otherwise review manually." : "Other apps and Universal Clipboard may access copied text.")
                .foregroundStyle(.secondary)
        }
        HStack {
            Link("Dictation settings", destination: mic.client.dashboard)
            Spacer()
            Button(arming ? "Checking…" : "Allow for this session") { arm() }
                .disabled(arming || session.phase != .idle).buttonStyle(.borderedProminent)
        }
        if !notice.isEmpty { Text(notice).foregroundStyle(.secondary) }
    }

    private func arm() {
        guard !arming, session.phase == .idle else { return }
        arming = true
        notice = ""
        let generation = session.generation
        Task {
            defer { arming = false }
            guard let settings = try? await mic.client.settings() else {
                notice = "Check that the updated Ecko daemon is running."
                return
            }
            guard session.generation == generation else { return }
            let changed = preview?.shortcut != settings.shortcut
            let actionChanged = preview?.afterDictation != settings.afterDictation || preview?.cleanup != settings.cleanup
            preview = settings
            if actionChanged {
                approved = .review
                notice = "After dictation changed. Review the new setting before arming."
                return
            }
            if global && changed {
                notice = "Shortcut changed. Confirm the new key before arming."
                return
            }
            guard await mic.authorize(valid: { session.generation == generation }) else {
                guard session.generation == generation else { return }
                notice = "Check Microphone, Speech Recognition and support for on-device speech in your language."
                return
            }
            guard session.generation == generation, mic.foreground else { notice = "Return here and allow again."; return }
            if global && !mic.shortcut.start(key: settings.shortcut, session: session) {
                mic.shortcut.stop()
                notice = "Allow Input Monitoring for Ecko Dictation and reopen it, or turn off the shortcut."
                return
            }
            guard session.generation == generation, mic.foreground else { mic.shortcut.stop(); return }
            if !session.arm(settings, generation: generation, approved: approved) { mic.shortcut.stop() }
            approved = .review
        }
    }
}
