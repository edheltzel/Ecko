import AppKit
import ApplicationServices
import Carbon.HIToolbox
import DictationCore

@MainActor
final class OriginalApplication: DictationOrigin {
    private let app: NSRunningApplication

    init?() {
        guard let front = NSWorkspace.shared.frontmostApplication, front != .current, !front.isTerminated else { return nil }
        app = front
    }

    var isFrontmost: Bool {
        !app.isTerminated && app.isActive && NSWorkspace.shared.frontmostApplication == app
    }

    func destination() -> InsertionTarget? {
        guard isFrontmost else { return nil }
        return OriginalField.capture(app: app)
    }

    func restore(valid: () -> Bool) async -> Bool {
        guard valid(), NSApp.isActive, NSWorkspace.shared.frontmostApplication == .current, !app.isTerminated else { return false }
        NSApp.yieldActivation(to: app)
        guard app.activate(from: .current) else { return false }
        for _ in 0..<16 where !isFrontmost {
            let front = NSWorkspace.shared.frontmostApplication
            guard valid(), front == .current || front == app else { return false }
            try? await Task.sleep(for: .milliseconds(25))
        }
        return valid() && isFrontmost
    }
}

struct FieldIdentity<Element: Equatable>: Equatable {
    let pid: pid_t
    let window: Element
    let field: Element
    let selection: NSRange
}

@MainActor
final class OriginalField: InsertionTarget {
    private let app: NSRunningApplication
    private let identity: FieldIdentity<AXUIElement>

    private init(app: NSRunningApplication, identity: FieldIdentity<AXUIElement>) {
        self.app = app
        self.identity = identity
    }

    static func supports(role: String, status: AXError, subrole: String?) -> Bool {
        guard [kAXTextFieldRole, kAXTextAreaRole].contains(role) else { return false }
        switch status {
        case .attributeUnsupported, .noValue: return subrole == nil
        case .success: return subrole == kAXSearchFieldSubrole
        default: return false
        }
    }

    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private static func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(parent, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    static func capture(app: NSRunningApplication) -> OriginalField? {
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
              NSWorkspace.shared.frontmostApplication == app, app != .current, !app.isTerminated else { return nil }
        let owner = AXUIElementCreateApplication(app.processIdentifier)
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(owner, 0.15) == .success,
              let window = element(owner, kAXFocusedWindowAttribute),
              let field = element(owner, kAXFocusedUIElementAttribute),
              AXUIElementSetMessagingTimeout(field, 0.15) == .success else { return nil }
        var pid: pid_t = 0
        var writable = DarwinBoolean(false)
        var selection = CFRange()
        var subrole: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(field, kAXSubroleAttribute as CFString, &subrole)
        guard AXUIElementGetPid(field, &pid) == .success, pid == app.processIdentifier,
              let role = attribute(field, kAXRoleAttribute) as? String,
              supports(role: role, status: status, subrole: subrole as? String),
              attribute(field, kAXEnabledAttribute) as? Bool == true,
              attribute(field, kAXFocusedAttribute) as? Bool == true,
              let parent = element(field, kAXWindowAttribute), CFEqual(parent, window),
              AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &writable) == .success, writable.boolValue,
              let value = attribute(field, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID(),
              AXValueGetValue(value as! AXValue, .cfRange, &selection), selection.location >= 0, selection.length >= 0,
              AXUIElementSetMessagingTimeout(system, 0.15) == .success,
              let focused = element(system, kAXFocusedUIElementAttribute), CFEqual(focused, field),
              app.isActive else { return nil }
        let identity = FieldIdentity(pid: pid, window: window, field: field,
                                     selection: NSRange(location: selection.location, length: selection.length))
        return OriginalField(app: app, identity: identity)
    }

    var isCurrent: Bool {
        guard let current = Self.capture(app: app) else { return false }
        return current.app == app && current.identity == identity
    }

    func insert(_ text: String, valid: () -> Bool) -> Bool {
        guard valid(), app.isActive, isCurrent, NSWorkspace.shared.frontmostApplication == app,
              !app.isTerminated, app.isActive, !IsSecureEventInputEnabled(), valid() else { return false }
        return AXUIElementSetAttributeValue(identity.field, kAXSelectedTextAttribute as CFString, text as CFString) == .success
    }
}
