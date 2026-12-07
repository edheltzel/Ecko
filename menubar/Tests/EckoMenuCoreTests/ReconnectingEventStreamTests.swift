import Foundation
import Testing
@testable import EckoMenuCore

private actor Connections {
    private var attempts = 0

    func connect() -> AsyncStream<Int> {
        attempts += 1
        let attempt = attempts
        return AsyncStream { continuation in
            continuation.yield(attempt)
            continuation.finish()
        }
    }

    var count: Int { attempts }
}

@Suite struct ReconnectingEventStreamTests {
    @Test func reconnectsAfterEachCleanEOF() async {
        let connections = Connections()
        let events = ReconnectingEventStream.events(retryDelay: .milliseconds(1)) {
            await connections.connect()
        }
        var received: [Int] = []
        for await event in events {
            received.append(event)
            if received.count == 3 { break }
        }
        #expect(received == [1, 2, 3])
    }

    @Test func cancellationStopsReconnects() async throws {
        let connections = Connections()
        let events = ReconnectingEventStream.events(retryDelay: .seconds(60)) {
            await connections.connect()
        }
        let consumer = Task {
            for await _ in events {
                try? await Task.sleep(for: .seconds(60))
            }
        }
        while await connections.count == 0 { await Task.yield() }
        consumer.cancel()
        await consumer.value
        #expect(await connections.count == 1)
    }
}
