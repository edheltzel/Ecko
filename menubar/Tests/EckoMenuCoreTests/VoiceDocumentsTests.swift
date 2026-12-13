import Foundation
import Testing
@testable import EckoMenuCore

@Suite struct VoiceDocumentsTests {
    @Test func distinguishesSetupRepairAndEditableMappings() throws {
        let files = FileManager.default
        let home = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: home) }
        let config = home.appendingPathComponent("config.json")
        let env = ["ECKO_CONFIG_FILE": config.path, "HOME": home.path]
        func state() -> VoiceDocuments { VoiceDocuments.read(environment: env) }
        func setPath(_ path: String) throws {
            try JSONSerialization.data(withJSONObject: ["VOICES_PATH": path]).write(to: config)
        }
        #expect(state() == .missingConfig)
        try Data("{".utf8).write(to: config)
        #expect(state() == .invalidConfig)
        try Data("{}".utf8).write(to: config)
        #expect(state() == .noOverride)
        try setPath("relative.json")
        #expect(state() == .unusableOverride)
        let custom = home.appendingPathComponent("my voices;$(false).json")
        try setPath(custom.path)
        #expect(state() == .unusableOverride)
        try Data("{}".utf8).write(to: custom)
        guard case let .file(selected) = state() else { Issue.record("Configured file was not editable"); return }
        #expect(try Data(contentsOf: selected) == Data("{}".utf8))
        #expect(selected.lastPathComponent == custom.lastPathComponent)
        let staged = home.appendingPathComponent("Library/Application Support/ecko/payload/current/core/voices.json")
        try files.createDirectory(at: staged.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: staged)
        try files.removeItem(at: custom)
        try files.createSymbolicLink(at: custom, withDestinationURL: staged)
        #expect(state() == .staged)
        try files.removeItem(at: custom)
        try files.linkItem(at: staged, to: custom)
        #expect(state() == .unusableOverride)
    }
}
