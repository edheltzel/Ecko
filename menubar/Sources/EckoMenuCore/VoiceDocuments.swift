import Foundation

public enum VoiceDocuments: Equatable {
    case missingConfig, invalidConfig, noOverride, unusableOverride, staged
    case file(URL)

    public static func read(environment: [String: String] = ProcessInfo.processInfo.environment) -> Self {
        let files = FileManager.default
        let path = EckoPort.configPath(environment: environment)
        guard files.fileExists(atPath: path) else { return .missingConfig }
        guard let config = EckoPort.configDocumentURL(environment: environment),
              let data = try? Data(contentsOf: config),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .invalidConfig }
        guard let override = json["VOICES_PATH"] else { return .noOverride }
        guard let path = override as? String, path.hasPrefix("/") else { return .unusableOverride }
        let url = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath()
        let home = URL(fileURLWithPath: environment["HOME"] ?? NSHomeDirectory())
        let payload = home.appendingPathComponent("Library/Application Support/ecko/payload").resolvingSymlinksInPath()
        guard !url.path.hasPrefix(payload.path + "/") else { return .staged }
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
              let attributes = try? files.attributesOfItem(atPath: url.path),
              (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
              (attributes[.referenceCount] as? NSNumber)?.intValue == 1,
              files.isWritableFile(atPath: url.path) else { return .unusableOverride }
        return .file(url)
    }
}
