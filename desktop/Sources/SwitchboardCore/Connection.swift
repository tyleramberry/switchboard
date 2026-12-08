import Foundation

/// `.switchboard/ui-session.json`, written (mode 0600) by `switchboard ui`
/// for each launch and removed when that launch stops. See
/// src/ui/server.ts `UiSession`.
public struct UISession: Codable, Equatable, Sendable {
    public var url: String
    public var port: Int
    public var token: String
    public var pid: Int

    public init(url: String, port: Int, token: String, pid: Int) {
        self.url = url
        self.port = port
        self.token = token
        self.pid = pid
    }

    public var baseURL: URL? {
        guard let url = URL(string: url), url.host == "127.0.0.1" || url.host == "localhost" else { return nil }
        return url
    }
}

/// Where Home is and how to reach `switchboard ui` there. Mirrors
/// src/home.ts: `$SWITCHBOARD_HOME`, else `~/agent-home`.
public struct HomeLocation: Equatable, Sendable {
    public var root: URL

    public init(root: URL) {
        self.root = root.standardizedFileURL
    }

    public static func resolve(override: String?, environment: [String: String] = ProcessInfo.processInfo.environment) -> HomeLocation {
        for candidate in [override, environment["SWITCHBOARD_HOME"]] {
            if let raw = candidate?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
                return HomeLocation(root: URL(fileURLWithPath: (raw as NSString).expandingTildeInPath))
            }
        }
        return HomeLocation(root: FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("agent-home"))
    }

    public var sessionFile: URL { root.appendingPathComponent(".switchboard/ui-session.json") }
    public var isInitialized: Bool { FileManager.default.fileExists(atPath: root.appendingPathComponent("AGENTS.md").path) }

    public func readSession() -> UISession? {
        guard let data = try? Data(contentsOf: sessionFile) else { return nil }
        return try? JSONDecoder().decode(UISession.self, from: data)
    }

    /// `~/agent-home` rather than the full path, for display.
    public var displayPath: String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return root.path.hasPrefix(home) ? "~" + root.path.dropFirst(home.count) : root.path
    }
}

public enum CLILocator {
    /// Apps launched from Finder get a bare PATH, so look where npm,
    /// Homebrew and `~/.local/bin` installs put the CLI (and node) too.
    public static func searchPath(environment: [String: String] = ProcessInfo.processInfo.environment) -> [String] {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extra = ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "\(home)/.npm-global/bin", "\(home)/.volta/bin"]
        let inherited = (environment["PATH"] ?? "/usr/bin:/bin").split(separator: ":").map(String.init)
        var seen = Set<String>()
        return (extra + inherited).filter { seen.insert($0).inserted }
    }

    public static func locate(override: String?, environment: [String: String] = ProcessInfo.processInfo.environment) -> URL? {
        let fm = FileManager.default
        if let raw = override?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            let path = (raw as NSString).expandingTildeInPath
            return fm.isExecutableFile(atPath: path) ? URL(fileURLWithPath: path) : nil
        }
        if let raw = environment["SWITCHBOARD_CLI"], fm.isExecutableFile(atPath: raw) {
            return URL(fileURLWithPath: raw)
        }
        for dir in searchPath(environment: environment) {
            let path = (dir as NSString).appendingPathComponent("switchboard")
            if fm.isExecutableFile(atPath: path) { return URL(fileURLWithPath: path) }
        }
        return nil
    }
}

public struct LaunchError: LocalizedError, Sendable {
    public var message: String
    public var errorDescription: String? { message }
}

/// Runs `switchboard ui --no-open --port 0` for Home when no UI is already
/// running there, and waits for the discovery file it writes. The app owns
/// this process and stops it on quit; a UI started elsewhere (a terminal,
/// a LaunchAgent) is only attached to, never stopped.
public final class ServerLauncher: @unchecked Sendable {
    public let home: HomeLocation
    public let cli: URL
    private var process: Process?
    private let logPipe = Pipe()
    private var log = Data()
    private let lock = NSLock()

    public init(home: HomeLocation, cli: URL) {
        self.home = home
        self.cli = cli
    }

    public var isRunning: Bool { process?.isRunning ?? false }

    public func start(timeout: TimeInterval = 20) async throws -> UISession {
        let previous = home.readSession()
        let process = Process()
        process.executableURL = cli
        process.arguments = ["ui", "--no-open", "--port", "0"]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = CLILocator.searchPath(environment: env).joined(separator: ":")
        env["SWITCHBOARD_HOME"] = home.root.path
        process.environment = env
        process.standardOutput = logPipe
        process.standardError = logPipe
        process.standardInput = FileHandle.nullDevice
        logPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self, !chunk.isEmpty else { return }
            self.lock.lock()
            self.log.append(chunk)
            if self.log.count > 16_000 { self.log.removeFirst(self.log.count - 16_000) }
            self.lock.unlock()
        }
        do {
            try process.run()
        } catch {
            throw LaunchError(message: "Could not run \(cli.path): \(error.localizedDescription)")
        }
        self.process = process

        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let session = home.readSession(), session.token != previous?.token {
                return session
            }
            if !process.isRunning {
                throw LaunchError(message: "switchboard ui exited (\(process.terminationStatus)). \(recentLog())")
            }
            try await Task.sleep(for: .milliseconds(150))
        }
        stop()
        throw LaunchError(message: "switchboard ui did not start within \(Int(timeout)) seconds. \(recentLog())")
    }

    public func recentLog() -> String {
        lock.lock()
        defer { lock.unlock() }
        return String(decoding: log, as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "\n").suffix(4).joined(separator: " ")
    }

    /// SIGTERM lets the server remove its discovery file.
    public func stop() {
        logPipe.fileHandleForReading.readabilityHandler = nil
        guard let process, process.isRunning else { return }
        process.terminate()
        let deadline = Date().addingTimeInterval(3)
        while process.isRunning && Date() < deadline { usleep(50_000) }
        self.process = nil
    }
}
