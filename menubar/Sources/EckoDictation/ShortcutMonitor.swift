import AppKit
import Carbon.HIToolbox
import DictationCore

private extension HoldKey {
    var code: CGKeyCode {
        switch self {
        case .rightOption: CGKeyCode(kVK_RightOption)
        case .leftOption: CGKeyCode(kVK_Option)
        case .rightControl: CGKeyCode(kVK_RightControl)
        case .leftControl: CGKeyCode(kVK_Control)
        }
    }

    var flag: CGEventFlags {
        switch self {
        case .rightOption, .leftOption: .maskAlternate
        case .rightControl, .leftControl: .maskControl
        }
    }
}

@MainActor
final class ShortcutMonitor {
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var key = HoldKey.rightOption
    private weak var session: Session?
    private var down = false

    var input: HoldInput {
        guard let tap else { return .invalid }
        let monitoring = CGEvent.tapIsEnabled(tap: tap) && CGPreflightListenEventAccess() && !IsSecureEventInputEnabled()
        return HoldInput.sample(key: key.code, monitoring: monitoring, mouseButtons: NSEvent.pressedMouseButtons) {
            CGEventSource.keyState(.combinedSessionState, key: $0)
        }
    }

    func start(key: HoldKey, session: Session) -> Bool {
        stop()
        guard CGPreflightListenEventAccess() || CGRequestListenEventAccess() else { return false }
        let mask = [CGEventType.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
            .reduce(CGEventMask(0)) { $0 | 1 << $1.rawValue }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
                                          eventsOfInterest: mask, callback: { _, type, event, context in
            if let context {
                MainActor.assumeIsolated {
                    let owner = Unmanaged<ShortcutMonitor>.fromOpaque(context).takeUnretainedValue()
                    owner.receive(type: type, event: event)
                }
            }
            return Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(self).toOpaque()), let source = CFMachPortCreateRunLoopSource(nil, tap, 0) else { return false }
        self.key = key
        self.session = session
        self.tap = tap
        self.source = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return CGEvent.tapIsEnabled(tap: tap)
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        source = nil
        tap = nil
        down = false
        session = nil
    }

    private func receive(type: CGEventType, event: CGEvent) {
        guard let session else { return }
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            session.disarm()
            stop()
            return
        }
        guard type == .flagsChanged, event.getIntegerValueField(.keyboardEventKeycode) == Int64(key.code) else {
            if down && session.usingKey { session.cancel() }
            return
        }
        let state = input
        if state != .held {
            if down && session.usingKey {
                if state == .invalid { session.cancel() }
                else { session.finish() }
            }
            down = false
            return
        }
        guard !down else { return }
        down = true
        let modifiers: CGEventFlags = [.maskAlternate, .maskControl, .maskCommand, .maskShift, .maskSecondaryFn]
        guard event.flags.intersection(modifiers) == key.flag else { return }
        session.begin(hold: true)
    }
}
