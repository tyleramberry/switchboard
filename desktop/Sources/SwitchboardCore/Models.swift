import Foundation

// Response shapes from src/ui/server.ts and the modules it returns from.
// Fields the app never shows are left out; decoding ignores them.

public struct OKResponse: Decodable, Sendable {
    public var ok: Bool?
}

// MARK: Dashboard and git

public struct GitChange: Decodable, Hashable, Sendable {
    public var status: String
    public var path: String
}

public struct GitStatus: Decodable, Sendable {
    public var repo: Bool
    public var clean: Bool
    public var changes: [GitChange]
}

public struct CommitResult: Decodable, Sendable {
    public var commit: String
    public var git: GitStatus
}

public struct DoctorFinding: Decodable, Hashable, Sendable {
    public var severity: String
    public var secret: String?
    public var message: String
    public var hint: String?
}

public struct AttentionItem: Decodable, Hashable, Sendable {
    public var kind: String
    public var message: String
    public var target: String?
}

public struct DashboardCounts: Decodable, Sendable {
    public var notes: Int
    public var handoffs: Int
    public var skills: Int
    public var secrets: Int
    public var harnesses: Int
    public var inbox: Int
}

public struct Dashboard: Decodable, Sendable {
    public var inboxOpenCount: Int
    public var home: String
    public var doctor: [DoctorFinding]
    public var pin: String
    public var git: GitStatus
    public var counts: DashboardCounts
    public var attention: [AttentionItem]
}

// MARK: Inbox

public struct InboxOption: Decodable, Hashable, Sendable {
    public var key: String
    public var label: String
}

public struct InboxArtifact: Decodable, Hashable, Sendable {
    public var file: String
    public var caption: String
}

public struct InboxCard: Decodable, Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var summary: String
    public var details: String?
    public var harness: String
    public var agent: String
    public var project: String
    public var priority: String
    public var blockingCount: Int
    public var status: String
    public var options: [InboxOption]
    public var artifacts: [InboxArtifact]
    public var createdAt: String
    public var snoozedUntil: String?
    public var decision: String?
    public var decisionLabel: String?
    public var feedback: String?
    public var decidedAt: String?
    public var pickedUpAt: String?
    public var savedAsRule: Bool
    public var session: InboxSession?
    public var origin: String?
    public var wake: CardWake?
}

/// The harness session that asked this card, so deciding can resume it.
public struct InboxSession: Decodable, Hashable, Sendable {
    public var id: String
    public var cwd: String
}

/// What happened when a decided card resumed its harness session.
public struct CardWake: Decodable, Hashable, Sendable {
    public var status: String
    public var reply: String
    public var error: String
    public var startedAt: String?
    public var finishedAt: String?
}

public struct InboxCounts: Decodable, Sendable {
    public var open: Int
    public var snoozed: Int
    public var resolved: Int
}

public struct InboxList: Decodable, Sendable {
    public var view: String
    public var counts: InboxCounts
    public var cards: [InboxCard]
}

public struct InboxDecideResult: Decodable, Sendable {
    public struct Rule: Decodable, Sendable { public var path: String }
    public var card: InboxCard
    public var rule: Rule?
}

public enum InboxView: String, CaseIterable, Identifiable, Sendable {
    case open, snoozed, resolved
    public var id: String { rawValue }
    public var title: String { rawValue.capitalized }
}

// MARK: To-dos

public struct Todo: Decodable, Identifiable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var description: String
    public var project: String
    public var section: String
    public var ownerType: String
    public var assignee: String
    public var status: String
    public var priority: String
    public var dueDate: String?
    public var createdBy: String
    public var createdAt: String
    public var updatedAt: String
    public var completedAt: String?

    public var isDone: Bool { status == "done" }
}

public struct TodoComment: Decodable, Identifiable, Hashable, Sendable {
    public var id: String
    public var author: String
    public var body: String
    public var createdAt: String
}

public struct TodoSummary: Decodable, Sendable {
    public var byOwner: [String: Int]
    public var byStatus: [String: Int]
}

public struct TodoList: Decodable, Sendable {
    public var todos: [Todo]
    public var total: Int
    public var summary: TodoSummary
}

public struct TodoEnvelope: Decodable, Sendable {
    public var todo: Todo
}

public struct TodoDetail: Decodable, Sendable {
    public var todo: Todo
    public var comments: [TodoComment]
    public var dispatch: [DispatchRow]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        todo = try c.decode(Todo.self, forKey: .todo)
        comments = try c.decode([TodoComment].self, forKey: .comments)
        dispatch = try c.decodeIfPresent([DispatchRow].self, forKey: .dispatch) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case todo, comments, dispatch
    }
}

/// `POST /api/todos/import` returns the tasks it created.
public struct TodoImportResult: Decodable, Sendable {
    public var created: [Todo]
}

/// One row of a dispatch plan or report.
public struct DispatchPlanItem: Decodable, Hashable, Sendable {
    public var todoId: String
    public var title: String
    public var harness: String?
    public var action: String
    public var reason: String
    public var workdir: String
    public var dispatchId: String?
}

/// `POST /api/todos/dispatch` returns this whether or not it was a dry run.
public struct DispatchReport: Decodable, Sendable {
    public var dryRun: Bool
    public var section: String?
    public var items: [DispatchPlanItem]
    public var started: Int
    public var queued: Int
    public var skipped: Int
    public var maxPerHarness: Int
}

/// A single dispatch attempt recorded against a to-do (todo_dispatches row).
public struct DispatchRow: Decodable, Identifiable, Hashable, Sendable {
    public var id: String
    public var todoId: String
    public var attempt: Int
    public var harness: String
    public var reason: String
    public var pinned: Bool
    public var status: String
    public var delegationId: String?
    public var runnerPid: Int?
    public var workdir: String
    public var timeoutMs: Int
    public var outcome: String
    public var summary: String
    public var error: String
    public var cardId: String?
    public var cardApplied: Bool
    public var createdAt: String
    public var startedAt: String?
    public var finishedAt: String?
    public var updatedAt: String
}

public enum TodoStatus: String, CaseIterable, Identifiable, Sendable {
    case todo, inProgress = "in_progress", blocked, done
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .todo: return "To do"
        case .inProgress: return "In progress"
        case .blocked: return "Blocked"
        case .done: return "Done"
        }
    }
}

public enum TodoPriority: String, CaseIterable, Identifiable, Sendable {
    case p0, p1, p2, p3
    public var id: String { rawValue }
    public var title: String { rawValue.uppercased() }
}

/// Agents the to-do list offers as assignees (ui/public/app.js TD_AGENTS).
public let todoAgents = ["hermes", "claude-code", "codex", "grokbot", "backend-dev", "frontend-dev", "qa-tester", "pm"]

// MARK: Memory and handoffs

public struct NoteSummary: Decodable, Identifiable, Hashable, Sendable {
    public var path: String
    public var title: String
    public var type: String
    public var tags: [String]
    public var date: String
    public var source: String?
    /// List mode sends `excerpt`; search mode sends `snippet` with [matches] bracketed.
    public var excerpt: String?
    public var snippet: String?

    public var id: String { path }
    public var preview: String { (excerpt ?? snippet ?? "").replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: "") }
}

public struct MemoryList: Decodable, Sendable {
    public var mode: String
    public var results: [NoteSummary]
}

public struct Note: Decodable, Hashable, Sendable {
    public var path: String
    public var title: String
    public var type: String
    public var tags: [String]
    public var date: String
    public var body: String
    public var source: String?
}

public struct NoteEnvelope: Decodable, Sendable {
    public var note: Note
}

public struct Handoff: Decodable, Identifiable, Hashable, Sendable {
    public var path: String
    public var title: String
    public var type: String
    public var tags: [String]
    public var date: String
    public var body: String
    public var source: String?
    public var resolved: Bool

    public var id: String { path }
}

// MARK: Skills

public struct SkillVisibility: Decodable, Hashable, Sendable {
    public var hermes: Bool
    public var claude: Bool
    public var codex: Bool
}

public struct Skill: Decodable, Identifiable, Hashable, Sendable {
    public var name: String
    public var description: String
    public var files: [String]
    public var visibility: SkillVisibility?

    public var id: String { name }
}

public struct SkillFile: Decodable, Sendable {
    public var name: String
    public var file: String
    public var content: String
}

// MARK: Secrets

/// `present` is true/false, or a string when the store could not be asked.
public enum SecretPresence: Decodable, Hashable, Sendable {
    case present, missing, unknown(String)

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let flag = try? c.decode(Bool.self) {
            self = flag ? .present : .missing
        } else {
            self = .unknown((try? c.decode(String.self)) ?? "unknown")
        }
    }
}

public struct SecretCommand: Decodable, Hashable, Sendable {
    public var program: String
    public var args: [String]?
}

public struct SecretEntry: Decodable, Identifiable, Hashable, Sendable {
    public struct HTTP: Decodable, Hashable, Sendable {
        public var header: String
        public var template: String?
    }

    public var name: String
    public var purpose: String
    public var env: String?
    public var store: String
    public var service: String?
    public var account: String?
    public var hosts: [String]
    public var http: HTTP?
    public var commands: [SecretCommand]
    public var timeout_sec: Int?

    public var id: String { name }
}

public struct SecretStatus: Decodable, Hashable, Sendable {
    public var name: String
    public var present: SecretPresence
}

public struct SecretsState: Decodable, Sendable {
    public var pin: String
    public var findings: [DoctorFinding]
    public var secrets: [SecretStatus]
    public var entries: [SecretEntry]
    public var error: String?

    public func presence(of name: String) -> SecretPresence {
        secrets.first { $0.name == name }?.present ?? .unknown("not listed")
    }
}

// MARK: Harnesses

public struct Harness: Decodable, Identifiable, Hashable, Sendable {
    public var id: String
    public var label: String
    public var tested: String
    public var state: String
    public var changedFiles: [String]
    public var newLinks: Int
    public var notes: [String]
}

public struct HarnessDiff: Decodable, Sendable {
    public struct File: Decodable, Hashable, Sendable {
        public var path: String
        public var isNew: Bool
        public var diff: String
    }
    public struct Link: Decodable, Hashable, Sendable {
        public var link: String
        public var target: String
    }
    public var id: String
    public var tested: String
    public var files: [File]
    public var links: [Link]
    public var notes: [String]
}

public struct HarnessApplyResult: Decodable, Sendable {
    public var id: String
    public var log: [String]
}

public struct HarnessTestResult: Decodable, Sendable {
    public var id: String
    public var ok: Bool
    public var command: String
    public var output: String

    public init(id: String, ok: Bool, command: String, output: String) {
        self.id = id
        self.ok = ok
        self.command = command
        self.output = output
    }
}

// MARK: Activity

public struct AuditEntry: Decodable, Identifiable, Hashable, Sendable {
    public var ts: String
    public var action: String
    public var harness: String?
    public var target: String?
    public var outcome: String
    public var summary: String?
    public var detail: JSONValue?

    public var id: String { "\(ts)|\(action)|\(target ?? "")|\(summary ?? "")" }
}

public struct AuditList: Decodable, Sendable {
    public struct Summary: Decodable, Sendable {
        public var byAction: [String: Int]
        public var byOutcome: [String: Int]
    }
    public var entries: [AuditEntry]
    public var total: Int
    public var summary: Summary
}
