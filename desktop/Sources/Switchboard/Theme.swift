import AppKit
import SwiftUI

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    /// Light and dark values, resolved by the window's appearance.
    init(light: UInt32, dark: UInt32) {
        self.init(nsColor: NSColor(name: nil) { appearance in
            let hex = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(
                srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

/// Palette from ui/public/styles.css, so the native app and the Web UI read
/// as one product.
enum Theme {
    static let canvas = Color(light: 0xFAF9F7, dark: 0x111110)
    static let surface = Color(light: 0xFFFFFF, dark: 0x181817)
    static let surface2 = Color(light: 0xF4F3F0, dark: 0x1F1F1D)
    static let border = Color(light: 0xE7E5E0, dark: 0x2A2A28)
    static let borderStrong = Color(light: 0xD6D3CC, dark: 0x3A3A37)
    static let ink = Color(light: 0x1C1B19, dark: 0xEDEDEB)
    static let ink2 = Color(light: 0x5F5D58, dark: 0xA5A39E)
    static let ink3 = Color(light: 0x8F8C85, dark: 0x75736E)
    static let accent = Color(light: 0x4F5BD5, dark: 0x8B94F0)
    static let danger = Color(light: 0xC4413A, dark: 0xE5726B)
    static let warn = Color(light: 0xA86A12, dark: 0xD9A24A)
    static let ok = Color(light: 0x2F7D4F, dark: 0x5FB683)

    static func priority(_ p: String) -> Color {
        switch p {
        case "p0": return danger
        case "p1": return warn
        default: return ink3
        }
    }

    static func severity(_ s: String) -> Color {
        switch s {
        case "error": return danger
        case "warning": return warn
        default: return ink3
        }
    }

    static func outcome(_ o: String) -> Color {
        switch o {
        case "ok": return ok
        case "denied", "refused": return warn
        case "error": return danger
        default: return ink3
        }
    }
}

enum Tone {
    case neutral, accent, ok, warn, danger

    var color: Color {
        switch self {
        case .neutral: return Theme.ink2
        case .accent: return Theme.accent
        case .ok: return Theme.ok
        case .warn: return Theme.warn
        case .danger: return Theme.danger
        }
    }
}
