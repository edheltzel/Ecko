import Foundation

public struct NotifyEvent: Codable, Equatable, Sendable {
    public enum Slot: String, Codable, Sendable { case request, done, generic }

    public let id: String
    public let title: String
    public let body: String
    public let slot: Slot
    public let expiresAt: Date
    public let focus: FocusHint?

    enum CodingKeys: String, CodingKey {
        case id, title, body, slot, focus
        case expiresAt = "expires_at"
    }

    public static func decode(_ data: Data) throws -> NotifyEvent {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = formatter.date(from: text) { return date }
            formatter.formatOptions = [.withInternetDateTime]
            guard let date = formatter.date(from: text) else { throw CocoaError(.coderReadCorrupt) }
            return date
        }
        let event = try decoder.decode(Self.self, from: data)
        guard UUID(uuidString: event.id) != nil, event.title.count <= 1000, event.body.count <= 10000 else {
            throw CocoaError(.coderReadCorrupt)
        }
        return event
    }

    public func isExpired(at now: Date = Date()) -> Bool { now >= expiresAt }

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(self)
    }
}

public struct FocusHint: Codable, Equatable, Sendable {
    public struct Herdr: Codable, Equatable, Sendable {
        public let socket: String
        public let pane_id: String
    }
    public struct Tmux: Codable, Equatable, Sendable { public let pane: String }
    public let app: String?
    public let herdr: Herdr?
    public let tmux: Tmux?

    public static func validApp(_ value: String) -> Bool {
        value.count <= 255 && value.range(of: "^[A-Za-z0-9][A-Za-z0-9-]*(?:\\.[A-Za-z0-9][A-Za-z0-9-]*)+\\z", options: .regularExpression) != nil
    }

    public static func validTmuxPane(_ value: String) -> Bool {
        value.range(of: "^%[0-9]{1,10}\\z", options: .regularExpression) != nil
    }

    public static func validHerdrPane(_ value: String) -> Bool {
        value.range(of: "^(?:%[0-9]+|[A-Za-z0-9][A-Za-z0-9_-]{0,127})\\z", options: .regularExpression) != nil
    }

    public static func allowedSocket(_ value: String, root: URL) -> Bool {
        guard value.hasPrefix("/"), value.count <= 1024, !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return false }
        let candidate = URL(fileURLWithPath: value).standardizedFileURL
        let path = candidate.deletingLastPathComponent().resolvingSymlinksInPath()
            .appending(path: candidate.lastPathComponent).resolvingSymlinksInPath().path
        let base = root.standardizedFileURL.resolvingSymlinksInPath().path + "/"
        return path.hasPrefix(base)
    }
}

public struct VisualAck: Encodable, Equatable, Sendable {
    public enum Outcome: String, Encodable, Sendable { case posted, denied, failed, expired }
    public let outcome: Outcome
    public let authorization: String
    public let listed: Bool?
    public let detail: String?

    public init(outcome: Outcome, authorization: String, listed: Bool? = nil, detail: String? = nil) {
        self.outcome = outcome
        self.authorization = authorization
        self.listed = listed
        self.detail = detail.map { String(decoding: $0.utf16.prefix(200), as: UTF16.self) }
    }

    public static func outcome(authorization: String, alertsEnabled: Bool) -> Outcome {
        authorization == "authorized" && alertsEnabled ? .posted : .denied
    }

    public func request(id: String, port: Int) throws -> URLRequest {
        guard UUID(uuidString: id) != nil, (1...65535).contains(port) else { throw CocoaError(.coderInvalidValue) }
        var request = URLRequest(url: DaemonSession.baseURL(port: port).appending(path: "visual/\(id)"))
        request.httpMethod = "POST"
        request.timeoutInterval = 2
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(self)
        return request
    }
}
