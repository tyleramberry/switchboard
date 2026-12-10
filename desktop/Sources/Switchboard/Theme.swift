import AppKit
import CoreText
import SwiftUI

extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }

    /// Light and dark values, resolved dynamically by the window's appearance.
    init(light: UInt32, dark: UInt32, lightAlpha: CGFloat = 1, darkAlpha: CGFloat = 1) {
        self.init(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let hex = isDark ? dark : light
            let alpha = isDark ? darkAlpha : lightAlpha
            return NSColor(
                srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: alpha
            )
        })
    }
}

/// Registers bundled Geist, Geist Mono, and Instrument Serif fonts at launch.
enum SBFonts {
    private static var didRegister = false

    static func register() {
        guard !didRegister else { return }
        didRegister = true

        var candidateDirs: [URL] = []
        if let bundleFonts = Bundle.main.resourceURL?.appendingPathComponent("Fonts") {
            candidateDirs.append(bundleFonts)
        }
        if let spmFonts = Bundle.module.resourceURL?.appendingPathComponent("Resources/Fonts") {
            candidateDirs.append(spmFonts)
        }
        if let spmRoot = Bundle.module.resourceURL?.appendingPathComponent("Fonts") {
            candidateDirs.append(spmRoot)
        }

        let fm = FileManager.default
        for dir in candidateDirs where fm.fileExists(atPath: dir.path) {
            guard let files = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { continue }
            for url in files where url.pathExtension.lowercased() == "ttf" || url.pathExtension.lowercased() == "otf" {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
    }
}

/// Semantic typography scale built on Geist, Geist Mono, and Instrument Serif.
enum SBFont {
    static func serif(_ size: CGFloat, italic: Bool = false) -> Font {
        .custom(italic ? "InstrumentSerif-Italic" : "InstrumentSerif-Regular", size: size)
    }

    static func sans(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "Geist-Bold"
        case .semibold: name = "Geist-SemiBold"
        case .medium: name = "Geist-Medium"
        case .light, .thin, .ultraLight: name = "Geist-Light"
        default: name = "Geist-Regular"
        }
        return .custom(name, size: size)
    }

    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "GeistMono-Bold"
        case .semibold: name = "GeistMono-SemiBold"
        case .medium: name = "GeistMono-Medium"
        default: name = "GeistMono-Regular"
        }
        return .custom(name, size: size)
    }

    // Named semantic styles
    static let pageTitle = sans(21, weight: .semibold)
    static let sectionTitle = sans(15, weight: .semibold)
    static let cardTitle = sans(14, weight: .semibold)
    static let rowTitle = sans(13, weight: .medium)
    static let body = sans(13.5, weight: .regular)
    static let bodyMedium = sans(13, weight: .medium)
    static let callout = sans(12.5, weight: .regular)
    static let caption = sans(11.5, weight: .regular)
    static let captionMedium = sans(11.5, weight: .medium)
    static let micro = sans(10.5, weight: .semibold)
    static let monoBody = mono(12, weight: .regular)
    static let monoSmall = mono(11, weight: .regular)
    static let monoMicro = mono(10, weight: .semibold)
}

/// Refined warm-monochrome surface system with subtle elevation and hairline
/// contrast in both light and dark modes.
enum Theme {
    static let canvas = Color(light: 0xFAF9F6, dark: 0x0D0D0C)
    static let sidebar = Color(light: 0xF2F0EB, dark: 0x121211)
    static let surface = Color(light: 0xFFFFFF, dark: 0x1A1A18)
    static let surfaceElevated = Color(light: 0xFFFFFF, dark: 0x22221F)
    static let surface2 = Color(light: 0xEFECE6, dark: 0x21211E)
    static let surfaceHover = Color(light: 0xE8E5DD, dark: 0x282824)
    static let selection = Color(light: 0xEAE7E0, dark: 0x272723)

    static let border = Color(light: 0xE5E1D9, dark: 0x2D2D29)
    static let borderStrong = Color(light: 0xCFCBC1, dark: 0x3F3F3A)
    static let hairline = Color(light: 0x000000, dark: 0xFFFFFF, lightAlpha: 0.06, darkAlpha: 0.08)

    static let ink = Color(light: 0x141413, dark: 0xF4F3EF)
    static let ink2 = Color(light: 0x52504A, dark: 0xABA9A1)
    static let ink3 = Color(light: 0x716E66, dark: 0x87857E)
    static let inkInverted = Color(light: 0xFAF9F6, dark: 0x111110)

    static let accent = Color(light: 0x4F46E5, dark: 0x818CF8)
    static let accentSoft = Color(light: 0x4F46E5, dark: 0x818CF8, lightAlpha: 0.10, darkAlpha: 0.15)
    static let danger = Color(light: 0xC93B34, dark: 0xF06A63)
    static let warn = Color(light: 0xB4690E, dark: 0xE5A84B)
    static let ok = Color(light: 0x227A4B, dark: 0x4FC080)

    static let shadow = Color(light: 0x000000, dark: 0x000000, lightAlpha: 0.05, darkAlpha: 0.35)
    static let modalShadow = Color(light: 0x000000, dark: 0x000000, lightAlpha: 0.18, darkAlpha: 0.65)

    static func priority(_ p: String) -> Color {
        switch p.lowercased() {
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
