import AppKit

if CommandLine.arguments.dropFirst().first == "--login-item" {
    let arguments = CommandLine.arguments.dropFirst(2)
    do { exit(try LoginControl.command(arguments.first ?? "", label: arguments.dropFirst().first)) }
    catch { FileHandle.standardError.write(Data("Ecko Open at Login: \(error.localizedDescription)\n".utf8)); exit(1) }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
