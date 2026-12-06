import Foundation
import Testing
@testable import EckoMenuCore

@Suite @MainActor struct PanelRequestRelayTests {
    @Test func duplicateClickOpensTheRunningInstancesPanel() async throws {
        let target = UUID().uuidString
        let running = PanelRequestRelay(target: target)
        let duplicate = PanelRequestRelay(target: target)
        var opened = 0
        running.listen { opened += 1 }

        duplicate.request()

        for _ in 0..<100 {
            if opened > 0 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(opened == 1)
    }

    @Test func anotherInstanceCannotReceiveThePanelRequest() async throws {
        let running = PanelRequestRelay(target: UUID().uuidString)
        let duplicate = PanelRequestRelay(target: UUID().uuidString)
        var opened = false
        running.listen { opened = true }

        duplicate.request()
        try await Task.sleep(for: .milliseconds(100))

        #expect(!opened)
    }
}
