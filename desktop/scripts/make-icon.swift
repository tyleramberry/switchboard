// Renders Resources/AppIcon.icns: the Web UI's square mark with three
// patched-in connections, on a night tile.
//   swift scripts/make-icon.swift
import AppKit

let root = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().deletingLastPathComponent()
let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")
try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)

func color(_ hex: UInt32) -> NSColor {
    NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
}

func render(_ size: Int) -> Data {
    let s = CGFloat(size)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    let inset = s * 0.1
    let tile = NSRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    color(0x111110).setFill()
    NSBezierPath(roundedRect: tile, xRadius: tile.width * 0.225, yRadius: tile.width * 0.225).fill()

    // Patch cords from three jacks on the left into the hub.
    let hub = NSPoint(x: s * 0.6, y: s * 0.5)
    let jacks = [0.68, 0.5, 0.32].map { NSPoint(x: s * 0.27, y: s * $0) }
    let cord = NSBezierPath()
    cord.lineWidth = max(1, s * 0.035)
    cord.lineCapStyle = .round
    for jack in jacks {
        cord.move(to: jack)
        cord.curve(to: hub, controlPoint1: NSPoint(x: s * 0.42, y: jack.y), controlPoint2: NSPoint(x: s * 0.45, y: hub.y))
    }
    color(0x8B94F0).setStroke()
    cord.stroke()
    color(0xEDEDEB).setFill()
    for jack in jacks {
        let r = s * 0.045
        NSBezierPath(ovalIn: NSRect(x: jack.x - r, y: jack.y - r, width: r * 2, height: r * 2)).fill()
    }

    // The hub is the Web UI's mark: a filled square with a cut-out center.
    let mark = s * 0.24
    let markRect = NSRect(x: hub.x - mark * 0.15, y: hub.y - mark / 2, width: mark, height: mark)
    color(0xEDEDEB).setFill()
    NSBezierPath(roundedRect: markRect, xRadius: mark * 0.22, yRadius: mark * 0.22).fill()
    color(0x111110).setFill()
    let hole = markRect.insetBy(dx: mark * 0.31, dy: mark * 0.31)
    NSBezierPath(roundedRect: hole, xRadius: mark * 0.08, yRadius: mark * 0.08).fill()

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

for base in [16, 32, 128, 256, 512] {
    try render(base).write(to: iconset.appendingPathComponent("icon_\(base)x\(base).png"))
    try render(base * 2).write(to: iconset.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}

let task = Process()
task.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
task.arguments = ["-c", "icns", iconset.path, "-o", root.appendingPathComponent("Resources/AppIcon.icns").path]
try task.run()
task.waitUntilExit()
print(task.terminationStatus == 0 ? "Wrote Resources/AppIcon.icns" : "iconutil failed")
