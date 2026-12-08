#if DEBUG
import AppKit
import SwitchboardCore

/// Debug-only harness: with SWITCHBOARD_SNAPSHOT_DIR set, walk every
/// section once connected, write the window to PNGs, then quit. Only
/// navigates; it never changes anything in Home. SWITCHBOARD_SNAPSHOT_DARK=1
/// renders in dark mode.
@MainActor
enum DebugSnapshots {
    static func runIfRequested(_ model: AppModel) {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["SWITCHBOARD_SNAPSHOT_DIR"] else { return }
        if env["SWITCHBOARD_SNAPSHOT_DARK"] == "1" { NSApp.appearance = NSAppearance(named: .darkAqua) }
        let out = URL(fileURLWithPath: dir)
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        Task {
            for _ in 0..<60 where !model.isConnected {
                if case .failed = model.connection { break }
                try? await Task.sleep(for: .milliseconds(500))
            }
            guard model.isConnected else {
                capture(to: out.appendingPathComponent("connect.png"))
                NSApp.terminate(nil)
                return
            }
            try? await Task.sleep(for: .seconds(1))
            for section in AppSection.allCases {
                model.section = section
                try? await Task.sleep(for: .seconds(2))
                capture(to: out.appendingPathComponent("\(section.rawValue).png"))
            }
            model.connection = .failed("Switchboard stopped running. Reconnect to start it again.")
            try? await Task.sleep(for: .seconds(1))
            capture(to: out.appendingPathComponent("connect.png"))
            NSApp.terminate(nil)
        }
    }

    private static func capture(to url: URL) {
        guard let view = NSApp.windows.first(where: { $0.isVisible && $0.canBecomeMain })?.contentView,
              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
    }
}
#endif
