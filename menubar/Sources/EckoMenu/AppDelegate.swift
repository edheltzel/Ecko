import AppKit
import UserNotifications

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusBar: StatusBarController?
    private var notifications: NotificationRouter?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let router = NotificationRouter()
        notifications = router
        UNUserNotificationCenter.current().delegate = router
        let duplicate = Bundle.main.bundleIdentifier.map { identifier in
            NSRunningApplication.runningApplications(withBundleIdentifier: identifier).contains { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier && !$0.isTerminated }
        } ?? false
        if duplicate {
            router.afterClick = { NSApp.terminate(nil) }
            Task {
                try? await Task.sleep(for: .seconds(5))
                NSApp.terminate(nil)
            }
            return
        }
        statusBar = StatusBarController()
        router.openPanel = { [weak self] in self?.statusBar?.open() }
        router.start()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard statusBar != nil else { return }
        Task { await notifications?.refreshAuthorization() }
    }
}
