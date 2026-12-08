import AppKit
import Observation
import SwitchboardCore

enum AppSection: String, Hashable, CaseIterable, Identifiable {
    case dashboard, inbox, todos, memory, handoffs, skills, secrets, harnesses, activity

    var id: String { rawValue }

    var title: String {
        switch self {
        case .dashboard: return "Dashboard"
        case .inbox: return "Inbox"
        case .todos: return "To-dos"
        case .memory: return "Memory"
        case .handoffs: return "Handoffs"
        case .skills: return "Skills"
        case .secrets: return "Secrets"
        case .harnesses: return "Harnesses"
        case .activity: return "Activity"
        }
    }

    var icon: String {
        switch self {
        case .dashboard: return "square.grid.2x2"
        case .inbox: return "tray"
        case .todos: return "checklist"
        case .memory: return "brain"
        case .handoffs: return "arrow.left.arrow.right"
        case .skills: return "wand.and.stars"
        case .secrets: return "key"
        case .harnesses: return "puzzlepiece.extension"
        case .activity: return "list.bullet.rectangle"
        }
    }
}

enum ConnectionState: Equatable {
    case connecting(String)
    case connected
    case failed(String)
}

@Observable
@MainActor
final class AppModel {
    static let homePathKey = "homePath"
    static let cliPathKey = "cliPath"

    var connection: ConnectionState = .connecting("Looking for Switchboard…")
    var section: AppSection? = .dashboard
    private(set) var api: APIClient?
    private(set) var home: HomeLocation
    /// True when this app started `switchboard ui` and will stop it on quit.
    private(set) var ownsServer = false

    var inboxOpen = 0
    var openInboxCards: [InboxCard] = []
    var todosOpen = 0
    var git: GitStatus?
    var toast: String?
    /// Bumped to ask the visible screen to reload (⌘R, after a commit).
    var reloadToken = 0
    /// Memory path or skill name another screen asked to open.
    var pendingTarget: String?

    @ObservationIgnored private var launcher: ServerLauncher?
    @ObservationIgnored private var pollTask: Task<Void, Never>?

    init() {
        home = HomeLocation.resolve(override: UserDefaults.standard.string(forKey: Self.homePathKey))
        Task { await connect() }
    }

    var isConnected: Bool { connection == .connected }

    // MARK: Connection

    func connect() async {
        stopPolling()
        home = HomeLocation.resolve(override: UserDefaults.standard.string(forKey: Self.homePathKey))
        connection = .connecting("Looking for Switchboard in \(home.displayPath)…")

        if let session = home.readSession(), await ping(session) {
            attach(session, owned: false)
            return
        }
        guard home.isInitialized else {
            connection = .failed("There is no Home at \(home.displayPath) yet. Run `switchboard init` there, or pick another folder in Settings.")
            return
        }
        guard let cli = CLILocator.locate(override: UserDefaults.standard.string(forKey: Self.cliPathKey)) else {
            connection = .failed("Switchboard isn't running and the `switchboard` command wasn't found. Install it (npm run build, then link dist/src/cli.js), or set its path in Settings.")
            return
        }
        connection = .connecting("Starting Switchboard…")
        let launcher = ServerLauncher(home: home, cli: cli)
        do {
            let session = try await launcher.start()
            self.launcher = launcher
            attach(session, owned: true)
        } catch {
            launcher.stop()
            connection = .failed(error.localizedDescription)
        }
    }

    private func ping(_ session: UISession) async -> Bool {
        let client = APIClient(session: session)
        do {
            let _: GitStatus = try await client.get("/api/git")
            return true
        } catch {
            return false
        }
    }

    private func attach(_ session: UISession, owned: Bool) {
        let client = APIClient(session: session)
        let home = self.home
        client.refreshSession = { home.readSession() }
        client.onDisconnected = { [weak self] message in
            guard let self, self.isConnected else { return }
            self.stopPolling()
            self.connection = .failed(message)
        }
        api = client
        ownsServer = owned
        connection = .connected
        reloadToken += 1
        startPolling()
    }

    func reconnect() {
        launcher?.stop()
        launcher = nil
        api = nil
        Task { await connect() }
    }

    func shutdown() {
        stopPolling()
        launcher?.stop()
    }

    var serverDescription: String {
        guard let api else { return "Not connected" }
        return ownsServer ? "Started by this app on port \(api.session.port)" : "Attached to the running UI on port \(api.session.port)"
    }

    // MARK: Badges

    private func startPolling() {
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshBadges()
                try? await Task.sleep(for: .seconds(20))
            }
        }
    }

    private func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    func refreshBadges() async {
        guard let api else { return }
        if let inbox: InboxList = try? await api.get("/api/inbox", query: ["view": "open"]) {
            inboxOpen = inbox.counts.open
            openInboxCards = inbox.cards
        }
        if let todos: TodoList = try? await api.get("/api/todos", query: ["limit": "1"]) {
            todosOpen = todos.summary.byStatus.filter { $0.key != "done" }.values.reduce(0, +)
        }
        git = try? await api.get("/api/git")
    }

    func reload() {
        reloadToken += 1
        Task { await refreshBadges() }
    }

    func show(_ message: String) {
        toast = message
        Task {
            try? await Task.sleep(for: .seconds(3))
            if toast == message { toast = nil }
        }
    }

    // MARK: Home git

    func commit(message: String) async throws -> String {
        guard let api else { throw APIError(status: 0, message: "Not connected") }
        let result: CommitResult = try await api.post("/api/commit", body: ["message": .string(message)])
        git = result.git
        reloadToken += 1
        return result.commit
    }

    // MARK: Settings

    func setHomePath(_ path: String) {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        UserDefaults.standard.set(trimmed.isEmpty ? nil : trimmed, forKey: Self.homePathKey)
        reconnect()
    }

    func setCLIPath(_ path: String) {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        UserDefaults.standard.set(trimmed.isEmpty ? nil : trimmed, forKey: Self.cliPathKey)
    }

    func openWebUI() {
        guard let api, let base = api.session.baseURL else { return }
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "token", value: api.session.token)]
        if let url = components.url { NSWorkspace.shared.open(url) }
    }

    func revealHome() {
        NSWorkspace.shared.activateFileViewerSelecting([home.root])
    }
}
