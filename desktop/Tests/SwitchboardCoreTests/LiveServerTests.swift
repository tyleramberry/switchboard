import Foundation
import Testing
@testable import SwitchboardCore

/// End to end against the real CLI: init a throwaway Home, have
/// ServerLauncher start `switchboard ui` there, and drive it through
/// APIClient the way the app does. Skipped when the CLI isn't installed.
@Suite(.serialized)
@MainActor
struct LiveServerTests {
    static let cli = CLILocator.locate(override: nil)

    func run(_ cli: URL, _ args: [String], home: URL) throws -> String {
        let p = Process()
        p.executableURL = cli
        p.arguments = args
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = CLILocator.searchPath(environment: env).joined(separator: ":")
        env["SWITCHBOARD_HOME"] = home.path
        p.environment = env
        let out = Pipe()
        p.standardOutput = out
        p.standardError = Pipe()
        try p.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }

    @Test(.enabled(if: cli != nil, "switchboard CLI not found"))
    func testLaunchesServerAndRoundTripsTodosAndInbox() async throws {
        let cli = try #require(Self.cli)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("sb-live-\(UUID().uuidString)/home")
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        _ = try run(cli, ["init"], home: root)
        let home = HomeLocation(root: root)
        #expect(home.isInitialized)

        let launcher = ServerLauncher(home: home, cli: cli)
        let session = try await launcher.start()
        defer { launcher.stop() }
        #expect(session.baseURL != nil)
        #expect(session.port != 7337)

        let api = APIClient(session: session)
        api.refreshSession = { home.readSession() }

        let dashboard: Dashboard = try await api.get("/api/dashboard")
        #expect(dashboard.home == root.path || dashboard.home.hasSuffix(root.path))
        #expect(dashboard.counts.skills > 0)

        let created: TodoEnvelope = try await api.post("/api/todos", body: ["title": "Ship the desktop app", "priority": "p1", "createdBy": "tyler"])
        let _: TodoEnvelope = try await api.patch("/api/todos/\(created.todo.id)", body: ["status": "done", "dueDate": "2026-12-09"])
        let list: TodoList = try await api.get("/api/todos")
        let saved = try #require(list.todos.first { $0.id == created.todo.id })
        #expect(saved.isDone)
        #expect(saved.dueDate == "2026-12-09")
        let _: TodoEnvelope = try await api.patch("/api/todos/\(created.todo.id)", body: ["dueDate": ""])
        let cleared: TodoDetail = try await api.get("/api/todos/\(created.todo.id)")
        #expect(cleared.todo.dueDate == nil)

        _ = try run(cli, ["inbox", "submit", "--title", "Pick a name", "--summary", "Two options", "--option", "Keep", "--option", "Change", "--harness", "codex", "--json"], home: root)
        let inbox: InboxList = try await api.get("/api/inbox", query: ["view": "open"])
        let card = try #require(inbox.cards.first)
        #expect(card.options.count == 2)
        let decided: InboxDecideResult = try await api.post("/api/inbox/\(card.id)/decide", body: ["decision": .string(card.options[1].key), "feedback": "native app test"])
        #expect(decided.card.status == "resolved")
        #expect(decided.card.decisionLabel == "Change")

        let note: JSONValue = try await api.post("/api/memory", body: ["title": "Desktop smoke", "body": "Written by the native app test.", "tags": ["test"]])
        let path = try #require(note["path"]?.stringValue)
        let read: NoteEnvelope = try await api.get("/api/memory/note", query: ["path": path])
        #expect(read.note.tags == ["test"])

        let audit: AuditList = try await api.get("/api/audit", query: ["action": "inbox_decide"])
        #expect(audit.entries.contains { $0.target == card.id })

        launcher.stop()
        #expect(home.readSession() == nil)
    }
}
