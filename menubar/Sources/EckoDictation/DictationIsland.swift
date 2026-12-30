import DictationCore
import SwiftUI

private extension Color {
    init(rgb: UInt32) {
        self.init(.sRGB, red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

struct DictationIsland: View {
    let meter: InputMeter
    let appearance: IslandAppearance
    let accent: IslandAccent
    let phase: Session.Phase
    let shortcut: HoldKey?
    let holding: Bool
    let action: AfterDictation
    let delivered: Bool
    let cancel: () -> Void
    let finish: () -> Void
    let start: () -> Void
    let end: () -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    let reduceMotion: Bool

    @Environment(\.accessibilityReduceTransparency) private var opaque

    private var dark: Bool { appearance == .original ? scheme == .dark : appearance != .clear }
    private var ink: Color { Color(rgb: dark ? 0xf7f7fa : 0x161922) }
    private var tint: Color {
        switch accent {
        case .neutral: ink
        case .blue: Color(rgb: dark ? 0x8fcaff : 0x1557aa)
        case .mint: Color(rgb: dark ? 0x71e8bd : 0x00644c)
        case .coral: Color(rgb: dark ? 0xffaca3 : 0xa3293d)
        case .violet: Color(rgb: dark ? 0xccafff : 0x6431ac)
        }
    }
    private var background: [Color] {
        switch appearance {
        case .original: [Color(rgb: dark ? 0x121723 : 0xf7f7f8)]
        case .smoked: [Color(rgb: 0x222935)]
        case .clear: [Color(rgb: 0xf5f9ff).opacity(opaque || contrast == .increased ? 1 : 0.92)]
        case .velvet: [Color(rgb: 0x411e3e), Color(rgb: 0x29182f)]
        case .aurora: [Color(rgb: 0x0e333e), Color(rgb: 0x27234b)]
        }
    }

    private var ready: Bool { phase == .idle || phase == .holding }
    private var listening: Bool { phase == .listening }
    private var status: String {
        switch phase {
        case .idle, .holding:
            if delivered { return action == .paste ? "Inserted & copied" : action == .insert ? "Inserted" : "Copied" }
            return "Ready"
        case .preparing: return "Preparing…"
        case .listening: return "Listening"
        case .transcribing: return "Transcribing…"
        case .cleaning: return "Cleaning up…"
        case .releasing: return "Finishing…"
        }
    }

    private var mode: String {
        switch action {
        case .review: "Review"
        case .copy: "Clipboard"
        case .insert: ready || holding ? "Insert" : "Review"
        case .paste: ready || holding ? "Insert + copy" : "Review"
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: ready ? end : cancel) {
                Image(systemName: "xmark")
                    .frame(width: 32, height: 32)
                    .background(ink.opacity(0.09), in: Circle())
            }
            .keyboardShortcut(ready ? nil : .cancelAction)
            .accessibilityLabel(ready ? "End session" : "Cancel dictation")
            .help(ready ? "End session" : "Cancel (Esc)")

            VStack(spacing: 3) {
                HStack(spacing: 5) {
                    if listening {
                        Circle().fill(.red).frame(width: 6, height: 6)
                    }
                    Text("Ecko · \(status)")
                }
                HStack(spacing: 6) {
                    if listening { waveform }
                    if ready, let shortcut {
                        Text("Hold \(shortcut.label) · \(mode)")
                    } else {
                        Text(mode)
                    }
                }.font(.caption).foregroundStyle(tint)
            }
            .frame(width: 210)
            .accessibilityElement(children: .combine)
            .accessibilityHint(listening && holding ? "Release the shortcut to finish" : "")

            if ready {
                Button(action: start) {
                    Image(systemName: "mic.fill")
                        .foregroundStyle(dark ? Color.black : Color.white)
                        .frame(width: 32, height: 32)
                        .background(tint, in: Circle())
                }
                .accessibilityLabel("Start dictation")
                .help(action.inserts ? "Start for manual review. Hold the shortcut to insert." : "Start dictation")
            } else if listening && !holding {
                Button(action: finish) {
                    Image(systemName: "checkmark")
                        .foregroundStyle(dark ? Color.black : Color.white)
                        .frame(width: 32, height: 32)
                        .background(tint, in: Circle())
                }
                .keyboardShortcut(.defaultAction)
                .accessibilityLabel("Finish dictation")
                .help("Finish (Return)")
            } else {
                Image(systemName: listening ? "arrow.up.to.line" : "text.alignleft")
                    .frame(width: 32, height: 32)
                    .accessibilityHidden(true)
            }
        }
        .font(.system(size: 13, weight: .semibold, design: .rounded))
        .buttonStyle(.plain)
        .padding(.horizontal, 10)
        .frame(height: 54)
        .foregroundStyle(ink)
        .background(LinearGradient(colors: background, startPoint: .leading, endPoint: .trailing), in: Capsule())
        .overlay(Capsule().strokeBorder(ink.opacity(contrast == .increased ? 0.8 : 0.16)))
    }

    private var waveform: some View {
        HStack(spacing: 2) {
            ForEach(meter.bars.indices, id: \.self) { index in
                let amplitude = CGFloat(meter.bars[index])
                Capsule()
                    .frame(width: 3, height: reduceMotion ? 12 : 3 + 15 * amplitude)
                    .opacity(reduceMotion ? 0.22 + 0.78 * amplitude : 1)
            }
        }
        .foregroundStyle(tint)
        .frame(height: 18)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.08), value: meter.bars)
        .accessibilityHidden(true)
    }
}
