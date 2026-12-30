import AppKit
@preconcurrency import ApplicationServices
import Carbon.HIToolbox
import DictationCore
import SwiftUI

@MainActor
final class DictationPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    private var compact: Bool?
    private var panelTopLeft: NSPoint?
    private var islandOrigin: NSPoint?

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

    func fit(_ size: CGSize, compact: Bool = false) {
        guard size.width > 0, size.height > 0, let bounds = (screen ?? NSScreen.main)?.visibleFrame else { return }
        if self.compact == true {
            islandOrigin = frame.origin
        } else if self.compact == false {
            panelTopLeft = NSPoint(x: frame.minX, y: frame.maxY)
        }
        self.compact = compact
        let origin: NSPoint
        if compact {
            origin = islandOrigin ?? NSPoint(x: bounds.midX - size.width / 2, y: bounds.minY + 32)
        } else {
            let top = panelTopLeft ?? NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY + size.height / 2)
            origin = NSPoint(x: top.x, y: top.y - size.height)
        }
        var next = NSRect(origin: origin, size: size).integral
        next.origin.x = max(bounds.minX, min(next.minX, bounds.maxX - next.width))
        next.origin.y = max(bounds.minY, min(next.minY, bounds.maxY - next.height))
        setFrame(next, display: true, animate: false)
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

private struct PanelDragArea: NSViewRepresentable {
    final class Handle: NSView {
        override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    }

    func makeNSView(context: Context) -> Handle { Handle() }
    func updateNSView(_ view: Handle, context: Context) {}
}

private struct AppDragIcon: NSViewRepresentable {
    @Binding var notice: String

    final class Icon: NSView, NSDraggingSource {
        var notice: Binding<String>?
        override var mouseDownCanMoveWindow: Bool { false }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func draw(_ dirtyRect: NSRect) {
            NSApp.applicationIconImage.draw(in: bounds)
        }

        override func mouseDragged(with event: NSEvent) {
            let item = NSDraggingItem(pasteboardWriter: Bundle.main.bundleURL as NSURL)
            item.setDraggingFrame(bounds, contents: NSApp.applicationIconImage)
            beginDraggingSession(with: [item], event: event, source: self)
        }

        func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
            [.copy, .link, .generic]
        }

        func draggingSession(_ session: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
            notice?.wrappedValue = operation.isEmpty
                ? "Drop not accepted. Use + in System Settings and choose Ecko Dictation."
                : "Check System Settings to finish granting access."
        }
    }

    func makeNSView(context: Context) -> Icon {
        let icon = Icon()
        icon.setAccessibilityElement(true)
        icon.setAccessibilityRole(.image)
        icon.setAccessibilityLabel("Drag Ecko Dictation into System Settings")
        return icon
    }

    func updateNSView(_ view: Icon, context: Context) { view.notice = $notice }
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
    @State private var delivery: AfterDictation = .review
    @State private var accessibility = AXIsProcessTrusted()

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
                panel
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20))
                    .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(.separator).allowsHitTesting(false))
            }
        }
        .fixedSize()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { mic.window?.fit($0, compact: compact) }
        .onChange(of: busy) { _, active in mic.window?.prioritize(active) }
        .onChange(of: delivery) { notice = "" }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in end() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in end() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in end() }
        .onReceive(DistributedNotificationCenter.default().publisher(for: Notification.Name("com.apple.screenIsLocked"))) { _ in end() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            accessibility = AXIsProcessTrusted()
        }
        .onChange(of: session.generation) { delivery = preview?.afterDictation ?? .review }
        .task {
            preview = try? await mic.client.settings()
            delivery = preview?.afterDictation ?? .review
        }
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                HStack(spacing: 10) {
                    Image(nsImage: NSApp.applicationIconImage)
                        .resizable().frame(width: 42, height: 42).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Ecko Dictation").font(.title2.bold())
                        Text(session.settings == nil ? "On-device speech recognition" : status)
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    Spacer()
                }
                .overlay(PanelDragArea().accessibilityHidden(true))
                if session.settings != nil {
                    Button("End session", action: end)
                }
                Button { mic.window?.close() } label: {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold))
                        .frame(width: 26, height: 26).background(.quinary, in: Circle())
                }
                .buttonStyle(.plain).accessibilityLabel("Quit Ecko Dictation")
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
        .padding(20)
        .frame(width: 480, alignment: .leading)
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
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: $global) {
                Label("Hold \(preview?.shortcut.label ?? "shortcut") to dictate", systemImage: "keyboard")
                    .font(.headline)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch).disabled(arming)
            Text(global
                ? "Input Monitoring cancels a hold if you press another key. No keys are saved or blocked. Leaving the island cancels recording."
                : "Use the microphone button instead. Wait for Listening, then speak for up to 40 seconds.")
                .font(.callout).foregroundStyle(.secondary)
        }
        .padding(12)
        .background(.quinary, in: RoundedRectangle(cornerRadius: 12))
        if preview?.cleanup == true {
            Text("On-device punctuation cleanup is on. Review any changes before copying. No audio goes to the model.")
        }
        VStack(alignment: .leading, spacing: 8) {
            Text("After dictation").font(.headline)
            Picker("After dictation this session", selection: $delivery) {
                Text("Review").tag(AfterDictation.review)
                Text("Copy").tag(AfterDictation.copy)
                Text("Insert").tag(AfterDictation.insert)
                Text("Insert + copy").tag(AfterDictation.paste)
            }
            .labelsHidden().pickerStyle(.segmented).controlSize(.large).disabled(arming || preview == nil)
            if delivery == .review {
                Text("Read each result before copying or discarding it.")
            }
            if delivery.inserts {
                Text(global
                    ? "Hold the shortcut to replace the selection in the original field. Ecko never presses Send."
                    : "Turn on the hold shortcut to insert. The microphone button always opens review in this mode.")
            }
            if delivery == .copy || delivery == .paste {
                Text("Replaces the clipboard. Other apps and Universal Clipboard may read it.")
            }
        }
        .font(.callout)
        if delivery.inserts && !accessibility {
            HStack(spacing: 12) {
                AppDragIcon(notice: $notice).frame(width: 52, height: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Allow access to the destination app").font(.headline)
                    Text(OriginalApplication.scopedAccess
                        ? "Hold in the destination app to request access, then hold again to dictate. For manual setup, use + in System Settings and drag this icon into the file picker."
                        : "Drag this icon into the Accessibility list, then turn on Ecko Dictation.")
                        .font(.callout).foregroundStyle(.secondary)
                    HStack {
                        Button("Open System Settings…") {
                            if !OriginalApplication.scopedAccess {
                                let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                                _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
                            }
                            NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
                        }
                        Button("Show in Finder") {
                            NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
                        }
                    }
                    .controlSize(.small).padding(.top, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(.quinary, in: RoundedRectangle(cornerRadius: 12))
        }
        Divider()
        HStack {
            Link(destination: mic.client.dashboard) {
                Label("Settings", systemImage: "gearshape")
            }
            Spacer()
            Button(arming ? "Checking…" : allowTitle) { arm() }
                .disabled(arming || session.phase != .idle || (delivery.inserts && !global))
                .buttonStyle(.borderedProminent).controlSize(.large)
        }
        if !notice.isEmpty { Text(notice).foregroundStyle(.secondary) }
    }

    private var allowTitle: String {
        switch delivery {
        case .review: "Allow for this session"
        case .copy: "Allow auto-copy this session"
        case .insert: "Allow insertion this session"
        case .paste: "Allow insert + copy this session"
        }
    }

    private func arm() {
        guard !arming, session.phase == .idle else { return }
        let approved = delivery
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
                delivery = settings.afterDictation ?? .review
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
        }
    }
}
