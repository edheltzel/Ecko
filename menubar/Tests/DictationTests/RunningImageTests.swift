import DictationCore
import Foundation
import MachO
import Testing

@Test func delayedLaunchRejectsReplacedExecutableAtSamePath() throws {
    let path = String(cString: try #require(_dyld_get_image_name(0)))
    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    try FileManager.default.copyItem(atPath: path, toPath: file.path)
    #expect(RunningImage.matches(path))
    #expect(!RunningImage.matches(file.path))
    #expect(!RunningImage.matches(file.path + ".missing"))
    try Data(contentsOf: URL(fileURLWithPath: "/usr/bin/true")).write(to: file, options: .atomic)
    #expect(!RunningImage.matches(file.path))
}
