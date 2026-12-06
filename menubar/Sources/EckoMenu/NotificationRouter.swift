import AppKit
import EckoMenuCore
import UserNotifications
import Darwin

@MainActor
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private var stream: Task<Void, Never>?
    private var monitor: Task<Void, Never>?
    private var port: Int?
    private var refreshing = false
    private var requestedPermission = false
    var openPanel: (() -> Void)?
    var afterClick: (() -> Void)?

    func start() {
        center.delegate = self
        let focus = UNNotificationAction(identifier: "focus", title: "Focus terminal", options: [.foreground])
        let dashboard = UNNotificationAction(identifier: "dashboard", title: "Open dashboard", options: [.foreground])
        center.setNotificationCategories([UNNotificationCategory(identifier: "ecko.notice", actions: [focus, dashboard], intentIdentifiers: [])])
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshAuthorization()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    func refreshAuthorization() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        var settings = await center.notificationSettings()
        let resolvedPort = EckoPort.resolve()
        if settings.authorizationStatus == .notDetermined, !requestedPermission,
           await DaemonClient(port: resolvedPort).health().health?.banner?.enabled == true {
            requestedPermission = true
            _ = try? await center.requestAuthorization(options: [.alert])
            settings = await center.notificationSettings()
        }
        let authorized = settings.authorizationStatus == .authorized && settings.alertSetting == .enabled
        if !authorized || port != resolvedPort {
            stream?.cancel()
            stream = nil
            port = nil
        }
        guard authorized, stream == nil else { return }
        port = resolvedPort
        let client = DaemonClient(port: resolvedPort)
        stream = Task { [weak self] in
            while !Task.isCancelled {
                for await event in client.events(visual: true) {
                    if Task.isCancelled { return }
                    switch event {
                    case let .notify(notice):
                        Task { await self?.post(notice, client: client) }
                    case .state, .opened:
                        await self?.refreshAuthorization()
                    }
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func post(_ event: NotifyEvent, client: DaemonClient) async {
        let settings = await center.notificationSettings()
        let authorization = Self.authorization(settings.authorizationStatus)
        var outcome = VisualAck.outcome(authorization: authorization, alertsEnabled: settings.alertSetting == .enabled)
        var listed: Bool?
        var detail: String?
        if event.isExpired() {
            outcome = .expired
        } else if outcome == .posted {
            do {
                let content = UNMutableNotificationContent()
                content.title = event.title
                content.body = event.body
                content.categoryIdentifier = "ecko.notice"
                content.userInfo = ["event": try event.encoded(), "port": client.port]
                guard !event.isExpired() else {
                    await acknowledge(event, client: client, ack: VisualAck(outcome: .expired, authorization: authorization))
                    return
                }
                try await center.add(UNNotificationRequest(identifier: event.id, content: content, trigger: nil))
                if event.isExpired() {
                    center.removeDeliveredNotifications(withIdentifiers: [event.id])
                    outcome = .expired
                } else {
                    listed = await center.deliveredNotifications().contains { $0.request.identifier == event.id }
                }
            } catch {
                outcome = .failed
                detail = error.localizedDescription
            }
        }
        await acknowledge(event, client: client, ack: VisualAck(outcome: outcome, authorization: authorization, listed: listed, detail: detail))
        if outcome == .denied { await refreshAuthorization() }
    }

    private func acknowledge(_ event: NotifyEvent, client: DaemonClient, ack: VisualAck) async {
        guard let request = try? ack.request(id: event.id, port: client.port) else { return }
        var result = await client.transport.exchange(request)
        if case .problem(.unreachable) = result {
            result = await client.transport.exchange(request)
        } else if case .problem(.timedOut) = result {
            result = await client.transport.exchange(request)
        }
        if case .problem(.rejected(409, _)) = result {
            center.removePendingNotificationRequests(withIdentifiers: [event.id])
            center.removeDeliveredNotifications(withIdentifiers: [event.id])
        }
    }

    private static func authorization(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized: "authorized"
        case .denied: "denied"
        case .notDetermined: "notDetermined"
        case .provisional: "provisional"
        case .ephemeral: "ephemeral"
        @unknown default: "denied"
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let data = info["event"] as? Data
        let port = info["port"] as? Int
        let action = response.actionIdentifier
        await clicked(action: action, data: data, port: port)
    }

    private func clicked(action: String, data: Data?, port: Int?) async {
        defer { afterClick?() }
        guard action != UNNotificationDismissActionIdentifier else { return }
        if action == "dashboard" {
            let targetPort = port.flatMap { (1...65535).contains($0) ? $0 : nil } ?? EckoPort.resolve()
            NSWorkspace.shared.open(DaemonSession.baseURL(port: targetPort).appending(path: "dashboard"))
            return
        }
        guard action == "focus" || action == UNNotificationDefaultActionIdentifier else { return }
        guard let data, let event = try? NotifyEvent.decode(data), let hint = event.focus else {
            openPanel?()
            return
        }
        if let herdr = hint.herdr, FocusHint.validHerdrPane(herdr.pane_id) {
            await Self.focusHerdr(herdr)
        } else if let tmux = hint.tmux, FocusHint.validTmuxPane(tmux.pane) {
            await Self.focusTmux(tmux.pane)
        }
        guard let app = hint.app, FocusHint.validApp(app),
              let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app) else {
            openPanel?()
            return
        }
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: app).first {
            running.activate(options: [])
        } else {
            _ = try? await NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
        }
    }

    private static func focusHerdr(_ hint: FocusHint.Herdr) async {
        let env = ProcessInfo.processInfo.environment
        let directory = env["HERDR_CONFIG_PATH"].map { URL(fileURLWithPath: $0).deletingLastPathComponent() }
            ?? FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config/herdr")
        let root = directory.appending(path: "sessions")
        guard FocusHint.allowedSocket(hint.socket, root: root),
              let attributes = try? FileManager.default.attributesOfItem(atPath: hint.socket),
              attributes[.type] as? FileAttributeType == .typeSocket else { return }
        guard let request = try? JSONSerialization.data(withJSONObject: ["id": UUID().uuidString, "method": "pane.focus", "params": ["pane_id": hint.pane_id]]) else { return }
        let path = hint.socket
        await Task.detached {
            var address = sockaddr_un()
            address.sun_family = sa_family_t(AF_UNIX)
            let bytes = Array(path.utf8) + [0]
            guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { return }
            withUnsafeMutableBytes(of: &address.sun_path) { destination in destination.copyBytes(from: bytes) }
            address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            guard fd >= 0 else { return }
            defer { Darwin.close(fd) }
            var timeout = timeval(tv_sec: 1, tv_usec: 0)
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            var noSignal: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
            let flags = fcntl(fd, F_GETFL)
            guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 else { return }
            let connected = withUnsafePointer(to: &address) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
            }
            if connected != 0 {
                guard errno == EINPROGRESS else { return }
                var descriptor = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
                guard poll(&descriptor, 1, 1000) > 0 else { return }
                var error: Int32 = 0
                var length = socklen_t(MemoryLayout<Int32>.size)
                guard getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0, error == 0 else { return }
            }
            (request + Data([10])).withUnsafeBytes { bytes in
                _ = Darwin.send(fd, bytes.baseAddress, bytes.count, 0)
            }
        }.value
    }

    private static func focusTmux(_ pane: String) async {
        let candidates = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"]
        guard let binary = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else { return }
        await Task.detached {
            for command in ["select-window", "select-pane"] {
                let process = Process()
                process.executableURL = URL(fileURLWithPath: binary)
                process.arguments = [command, "-t", pane]
                process.standardOutput = FileHandle.nullDevice
                process.standardError = FileHandle.nullDevice
                guard (try? process.run()) != nil else { return }
                let deadline = Date().addingTimeInterval(1)
                while process.isRunning && Date() < deadline { try? await Task.sleep(for: .milliseconds(20)) }
                if process.isRunning { process.terminate(); return }
                process.waitUntilExit()
                guard process.terminationStatus == 0 else { return }
            }
        }.value
    }
}
