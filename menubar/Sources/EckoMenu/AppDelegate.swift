import AppKit
import EckoMenuCore
import UserNotifications

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusBar: StatusBarController?
    private var notifications: NotificationRouter?
    private var panelRelay: PanelRequestRelay?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let router = NotificationRouter()
        notifications = router
        UNUserNotificationCenter.current().delegate = router
        let existing = Bundle.main.bundleIdentifier.flatMap { identifier in
            NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier && !$0.isTerminated }
        }
        if let existing {
            let relay = PanelRequestRelay(target: String(existing.processIdentifier))
            panelRelay = relay
            router.openPanel = { relay.request() }
            router.afterClick = { NSApp.terminate(nil) }
            Task {
                try? await Task.sleep(for: .seconds(5))
                NSApp.terminate(nil)
            }
            return
        }
        statusBar = StatusBarController()
        let relay = PanelRequestRelay(target: String(ProcessInfo.processInfo.processIdentifier))
        panelRelay = relay
        relay.listen { [weak self] in self?.statusBar?.open() }
        router.openPanel = { [weak self] in self?.statusBar?.open() }
        router.start()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard statusBar != nil else { return }
        Task { await notifications?.refreshAuthorization() }
    }
}
