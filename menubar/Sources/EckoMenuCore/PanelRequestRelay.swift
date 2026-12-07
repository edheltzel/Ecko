import Foundation

@MainActor
public final class PanelRequestRelay: NSObject {
    private static let name = Notification.Name("com.ecko.menu.open-panel")
    private let target: String
    private var openPanel: (() -> Void)?

    public init(target: String) {
        self.target = target
        super.init()
    }

    public func listen(openPanel: @escaping () -> Void) {
        self.openPanel = openPanel
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(received(_:)), name: Self.name,
            object: target, suspensionBehavior: .deliverImmediately
        )
    }

    public func request() {
        DistributedNotificationCenter.default().postNotificationName(
            Self.name, object: target, userInfo: nil, deliverImmediately: true
        )
    }

    @objc private func received(_ notification: Notification) {
        openPanel?()
    }

    deinit {
        DistributedNotificationCenter.default().removeObserver(self)
    }
}
