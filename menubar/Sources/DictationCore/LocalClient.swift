import EckoMenuCore
import Foundation

public final class LocalClient: NSObject, URLSessionTaskDelegate {
    public let dashboard = DaemonSession.baseURL(port: EckoPort.resolve())
    public let guardPath = EckoPort.configPath() + ".dictation-capture.json"

    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    private func post<T: Decodable>(_ path: String, body: Data) async throws -> T {
        var request = URLRequest(url: dashboard.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = 1.5
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Ecko-Local")
        request.httpBody = body
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request, delegate: self)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(T.self, from: data)
    }

    public func settings() async throws -> DictationSettings {
        try await post("dashboard/dictation", body: Data("{}".utf8))
    }

    private struct Reply: Decodable {
        let id: UUID
        let expires: Double?
        let `guard`: String?
    }

    @discardableResult
    public func reservation(_ action: String, id: UUID, words: Int = 0) async throws -> Date {
        let body = try JSONSerialization.data(withJSONObject: ["id": id.uuidString, "pid": getpid(), "action": action, "words": words])
        let reply: Reply = try await post("capture/idle", body: body)
        guard reply.id == id else { throw URLError(.badServerResponse) }
        if action == "release" { return .distantPast }
        guard reply.guard == guardPath else { throw CaptureProblem.configMismatch }
        guard let expires = reply.expires else { throw URLError(.badServerResponse) }
        return Date(timeIntervalSince1970: expires / 1000)
    }
}

public enum CaptureProblem: Error { case configMismatch, unsafeGuard }
