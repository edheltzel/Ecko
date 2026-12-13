import AppKit
import EckoMenuCore
import ServiceManagement

enum LoginState: String {
    case approval
    case unavailable
    case on
    case off
}

struct Shell: Sendable {
    static func run(_ executable: String, _ arguments: [String], environment: [String: String] = [:]) async -> ShimRun {
        await Task.detached {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: executable)
            process.arguments = arguments
            process.environment = ProcessInfo.processInfo.environment.merging(environment) { $1 }
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            do {
                try process.run()
            } catch {
                return ShimRun(code: -1, output: error.localizedDescription)
            }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return ShimRun(code: process.terminationStatus, output: String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
        }.value
    }
}

struct LoginControl: Sendable {
    var state: LoginState {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return .unavailable }
        switch SMAppService.mainApp.status {
        case .enabled: return .on
        case .notRegistered, .notFound: return .off
        case .requiresApproval: return .approval
        @unknown default: return .unavailable
        }
    }

    func set(_ on: Bool) throws {
        let previous = state
        guard previous != .unavailable else {
            throw CocoaError(.featureUnsupported, userInfo: [NSLocalizedDescriptionKey: "Run the installed Ecko.app to change Open at Login."])
        }
        if on && previous == .off { try SMAppService.mainApp.register() }
        if !on && previous != .off { try SMAppService.mainApp.unregister() }
        let current = state
        guard on ? (current == .on || current == .approval) : current == .off else {
            throw NSError(domain: "Ecko", code: 2, userInfo: [NSLocalizedDescriptionKey: "macOS did not apply the change. Check System Settings > General > Login Items & Extensions."])
        }
    }

    static func openSettings() { SMAppService.openSystemSettingsLoginItems() }

    static func command(_ verb: String, label: String?) throws -> Int32 {
        let control = Self()
        switch verb {
        case "status": print(control.state.rawValue)
        case "on", "off":
            try control.set(verb == "on")
            if control.state == .approval { print("Allow Ecko in System Settings > General > Login Items & Extensions.") }
        case "approval":
            if control.state == .on { try control.set(false) }
            print("Check Ecko’s permission in System Settings > General > Login Items & Extensions.")
        case "running", "quit":
            let peers = NSWorkspace.shared.runningApplications.filter {
                $0.processIdentifier != getpid() && $0.bundleURL?.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL && !$0.isTerminated
            }
            if verb == "running" { return peers.isEmpty ? 1 : 0 }
            for peer in peers { _ = peer.terminate() }
            let deadline = Date().addingTimeInterval(5)
            while peers.contains(where: { !$0.isTerminated }) && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
            if peers.contains(where: { !$0.isTerminated }) {
                throw NSError(domain: "Ecko", code: 3, userInfo: [NSLocalizedDescriptionKey: "Quit the Ecko menu bar app and try again."])
            }
        case "legacy-status":
            let data = FileHandle.standardInput.readDataToEndOfFile()
            print(LoginItem.enabled(printDisabled: String(decoding: data, as: UTF8.self), label: label ?? LoginItem.label) ? "on" : "off")
        default: return 64
        }
        return 0
    }
}

struct DoctorControl: Sendable {
    var cli: String? {
        guard let url = Bundle.main.url(forResource: "ecko-source", withExtension: nil),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        let path = "\(source.trimmingCharacters(in: .whitespacesAndNewlines))/cli/ecko"
        return FileManager.default.isExecutableFile(atPath: path) ? path : nil
    }

    func run() async -> DoctorReport {
        guard let cli else {
            return DoctorReport(output: "This build has no Ecko source. Install Ecko Menu with scripts/menubar.sh install.", code: 127)
        }
        let run = await Shell.run("/bin/bash", [cli, "doctor"], environment: ["NO_COLOR": "1"])
        return DoctorReport(output: run.output, code: run.code)
    }
}

enum Places {
    static var log: URL {
        URL(fileURLWithPath: "\(NSHomeDirectory())/Library/Logs/ecko.log")
    }

    static var appVersion: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    }
}
