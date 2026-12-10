import Foundation
import Testing
@testable import SwitchboardCore

struct ConnectionTests {
    @Test func testDecodesDiscoveryFileAndAcceptsOnlyLoopback() throws {
        let json = #"{"url":"http://127.0.0.1:7337","port":7337,"token":"abc","pid":42}"#
        let session = try JSONDecoder().decode(UISession.self, from: Data(json.utf8))
        #expect(session.port == 7337)
        #expect(session.baseURL?.absoluteString == "http://127.0.0.1:7337")
        #expect(UISession(url: "http://localhost:9", port: 9, token: "t", pid: 1).baseURL != nil)
        #expect(UISession(url: "http://evil.example:7337", port: 7337, token: "t", pid: 1).baseURL == nil)
    }

    @Test func testHomeResolvesOverrideThenEnvThenDefault() {
        #expect(HomeLocation.resolve(override: "/tmp/a", environment: ["SWITCHBOARD_HOME": "/tmp/b"]).root.path == "/tmp/a")
        #expect(HomeLocation.resolve(override: "  ", environment: ["SWITCHBOARD_HOME": "/tmp/b"]).root.path == "/tmp/b")
        let fallback = HomeLocation.resolve(override: nil, environment: [:])
        #expect(fallback.root.lastPathComponent == "agent-home")
        #expect(fallback.displayPath == "~/agent-home")
        #expect(fallback.sessionFile.path.hasSuffix("agent-home/.switchboard/ui-session.json"))
    }

    @Test func testReadsSessionFromHome() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("sb-home-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let home = HomeLocation(root: root)
        #expect(home.readSession() == nil)
        try FileManager.default.createDirectory(at: home.sessionFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"url":"http://127.0.0.1:1234","port":1234,"token":"tok","pid":7}"#.utf8).write(to: home.sessionFile)
        #expect(home.readSession() == UISession(url: "http://127.0.0.1:1234", port: 1234, token: "tok", pid: 7))
    }

    @Test func testCLILocatorHonorsOverrideAndSearchPath() {
        #expect(CLILocator.locate(override: "/bin/ls") == URL(fileURLWithPath: "/bin/ls"))
        #expect(CLILocator.locate(override: "/definitely/not/here") == nil)
        let path = CLILocator.searchPath(environment: ["PATH": "/usr/bin:/opt/homebrew/bin"])
        #expect(path.contains("/opt/homebrew/bin"))
        #expect(path.filter { $0 == "/opt/homebrew/bin" }.count == 1)
    }
}

struct ModelDecodingTests {
    func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test func testDashboard() throws {
        let d = try decode(Dashboard.self, #"""
        {"inboxOpenCount":1,"home":"/Users/x/agent-home","doctor":[{"severity":"warning","message":"manifest is not pinned","hint":""}],
         "pin":"unpinned","git":{"repo":true,"clean":false,"changes":[{"status":"M","path":"skills/a/SKILL.md"}]},
         "counts":{"notes":66,"handoffs":9,"skills":44,"secrets":1,"harnesses":3,"inbox":1},
         "attention":[{"kind":"inbox","message":"1 decision waiting in the Inbox"},{"kind":"skill","message":"no link","target":"a"}]}
        """#)
        #expect(d.counts.notes == 66)
        #expect(d.git.changes.first?.path == "skills/a/SKILL.md")
        #expect(d.attention[1].target == "a")
        #expect(d.doctor.first?.severity == "warning")
    }

    @Test func testInboxCard() throws {
        let list = try decode(InboxList.self, #"""
        {"view":"open","pruned":0,"counts":{"open":1,"snoozed":0,"resolved":2},
         "cards":[{"id":"ib_1","title":"Pick a name","summary":"**Two** options","harness":"codex","agent":"pm","project":"Switchboard",
                   "priority":"p1","blockingCount":2,"status":"open","options":[{"key":"1","label":"Keep"},{"key":"2","label":"Change"}],
                   "artifacts":[{"file":"shot.png","caption":"before"}],"createdAt":"2026-12-05T23:43:13.251Z","snoozedUntil":null,
                   "decision":null,"decisionLabel":null,"feedback":null,"decidedAt":null,"pickedUpAt":null,"distilledAt":null,"savedAsRule":false}]}
        """#)
        #expect(list.counts.resolved == 2)
        #expect(list.cards[0].options.map(\.label) == ["Keep", "Change"])
        #expect(list.cards[0].artifacts.first?.file == "shot.png")
    }

    @Test func testInboxCardDetailsSessionOriginAndWake() throws {
        let list = try decode(InboxList.self, #"""
        {"view":"resolved","counts":{"open":0,"snoozed":0,"resolved":1},
         "cards":[{"id":"ib_2","title":"MySI naming","summary":"Pick one","details":"## Options\n- A\n- B","harness":"mysi","agent":"mysi","project":"","priority":"p2",
                   "blockingCount":0,"status":"resolved","options":[{"key":"1","label":"A"}],"artifacts":[],
                   "createdAt":"2026-12-06T00:00:00Z","snoozedUntil":null,"decision":"1","decisionLabel":"A","feedback":null,
                   "decidedAt":"2026-12-06T01:00:00Z","pickedUpAt":null,"savedAsRule":false,
                   "session":{"id":"sess-1","cwd":"/tmp/x"},"origin":"auto",
                   "wake":{"status":"woken","reply":"named it A","error":"","startedAt":"2026-12-06T01:00:01Z","finishedAt":"2026-12-06T01:00:30Z"}}]}
        """#)
        let card = try #require(list.cards.first)
        #expect(card.details?.contains("Options") == true)
        #expect(card.harness == "mysi")
        #expect(card.session?.id == "sess-1")
        #expect(card.session?.cwd == "/tmp/x")
        #expect(card.origin == "auto")
        #expect(card.wake?.status == "woken")
        #expect(card.wake?.reply == "named it A")
        #expect(card.wake?.finishedAt != nil)
    }

    @Test func testTodoDetailDecodesDispatch() throws {
        let d = try decode(TodoDetail.self, #"""
        {"todo":{"id":"td_1","title":"Fix the bug","description":"","project":"General","section":"Today","ownerType":"agent","assignee":"codex",
                 "status":"blocked","priority":"p1","dueDate":null,"createdBy":"tyler","createdAt":"2026-12-06T00:00:00Z",
                 "updatedAt":"2026-12-06T01:00:00Z","completedAt":null},
         "comments":[],
         "dispatch":[{"id":"dx_1","todoId":"td_1","attempt":1,"harness":"codex","reason":"code work","pinned":false,"status":"failed",
                      "delegationId":"dl_1","runnerPid":null,"workdir":"","timeoutMs":900000,"outcome":"timed_out","summary":"","error":"timed out",
                      "cardId":"ib_2","cardApplied":false,"createdAt":"2026-12-06T00:00:00Z","startedAt":"2026-12-06T00:00:01Z",
                      "finishedAt":"2026-12-06T00:15:01Z","updatedAt":"2026-12-06T00:15:01Z"}]}
        """#)
        #expect(d.dispatch.count == 1)
        let row = try #require(d.dispatch.first)
        #expect(row.harness == "codex")
        #expect(row.outcome == "timed_out")
        #expect(row.delegationId == "dl_1")
        #expect(row.cardId == "ib_2")
    }

    @Test func testTodoDetailDispatchDefaultsToEmpty() throws {
        let d = try decode(TodoDetail.self, #"""
        {"todo":{"id":"td_2","title":"Done task","description":"","project":"General","section":"Today","ownerType":"personal","assignee":"tyler",
                 "status":"done","priority":"p2","dueDate":null,"createdBy":"tyler","createdAt":"2026-12-06T00:00:00Z",
                 "updatedAt":"2026-12-06T01:00:00Z","completedAt":"2026-12-06T01:00:00Z"},
         "comments":[]}
        """#)
        #expect(d.dispatch.isEmpty)
    }

    @Test func testSecretsPresenceCanBeAString() throws {
        let s = try decode(SecretsState.self, #"""
        {"pin":"pinned","findings":[],"error":null,
         "secrets":[{"name":"A","present":true},{"name":"B","present":false},{"name":"C","present":"unknown: keychain locked"}],
         "entries":[{"name":"A","purpose":"p","env":"A","store":"keychain","service":"switchboard","account":"A","hosts":["httpbin.org"],
                     "http":{"header":"Authorization","template":"Bearer {value}"},"commands":[{"program":"/usr/bin/curl","args":["-s"]}],
                     "timeout_sec":30,"unsafe_allow_interpreter":false}]}
        """#)
        #expect(s.presence(of: "A") == .present)
        #expect(s.presence(of: "B") == .missing)
        #expect(s.presence(of: "C") == .unknown("unknown: keychain locked"))
        #expect(s.entries[0].http?.template == "Bearer {value}")
    }

    @Test func testMemorySearchUsesSnippet() throws {
        let m = try decode(MemoryList.self, #"""
        {"mode":"search","results":[{"path":"a.md","title":"A","type":"note","tags":["x"],"date":"2026-12-01","snippet":"the [handoff] note","score":1.5}]}
        """#)
        #expect(m.results[0].preview == "the handoff note")
        #expect(m.results[0].source == nil)
    }

    @Test func testAuditDetailIsFreeform() throws {
        let a = try decode(AuditList.self, #"""
        {"entries":[{"ts":"2026-12-08T02:24:18.597Z","action":"secret_run","harness":"hermes","target":"A","outcome":"denied",
                     "detail":{"argv":["/usr/bin/curl"],"exit":1},"summary":"host not allowed"}],
         "total":145,"summary":{"byAction":{"secret_run":1},"byOutcome":{"denied":1}}}
        """#)
        #expect(a.entries[0].detail?["exit"] == .int(1))
        #expect(a.summary.byOutcome["denied"] == 1)
    }
}

struct TodoLogicTests {
    func todo(_ id: String, section: String = "Today", status: String = "todo", priority: String = "p2", due: String? = nil) -> Todo {
        Todo(id: id, title: id, description: "", project: "General", section: section, ownerType: "personal", assignee: "tyler",
             status: status, priority: priority, dueDate: due, createdBy: "tyler", createdAt: "2026-12-01T00:00:00Z",
             updatedAt: "2026-12-01T00:00:00Z", completedAt: nil)
    }

    @Test func testGroupsKeepServerSectionOrderAndPutDoneLast() {
        let groups = TodoLogic.groups([
            todo("a", section: "This Week"), todo("b", section: "Today", priority: "p0"),
            todo("c", section: "This Week", status: "done"), todo("d", section: "This Week", priority: "p1"),
        ])
        #expect(groups.map(\.title) == ["This Week", "Today", "Done"])
        #expect(groups[0].todos.map(\.id) == ["d", "a"])
        #expect(groups[2].todos.map(\.id) == ["c"])
    }

    @Test func testDueState() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "America/Denver")!
        let today = ISODate.parseDay("2026-12-07", calendar: cal)!
        #expect(TodoLogic.dueState(todo("a", due: "2026-12-06"), today: today, calendar: cal) == .overdue)
        #expect(TodoLogic.dueState(todo("a", due: "2026-12-07"), today: today, calendar: cal) == .today)
        #expect(TodoLogic.dueState(todo("a", due: "2026-12-09"), today: today, calendar: cal) == .soon)
        #expect(TodoLogic.dueState(todo("a", due: "2026-12-20"), today: today, calendar: cal) == .later)
        #expect(TodoLogic.dueState(todo("a", status: "done", due: "2026-12-01"), today: today, calendar: cal) == .none)
        #expect(ISODate.day(today, calendar: cal) == "2026-12-07")
    }

    @Test func testRelativeTimeAndLists() {
        let now = ISODate.parse("2026-12-08T02:00:00Z")!
        #expect(RelativeTime.ago("2026-12-08T01:59:30.000Z", now: now) == "just now")
        #expect(RelativeTime.ago("2026-12-08T01:15:00Z", now: now) == "45m ago")
        #expect(RelativeTime.ago("2026-12-07T23:00:00Z", now: now) == "3h ago")
        #expect(RelativeTime.ago("2026-12-05T02:00:00Z", now: now) == "3d ago")
        #expect(TextLists.split("a, b\n,c ,") == ["a", "b", "c"])
    }
}

// MARK: APIClient against a stubbed URLSession

final class StubProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) -> (Int, Data))?
    nonisolated(unsafe) static var seen: [URLRequest] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.seen.append(request)
        let (status, data) = Self.handler?(request) ?? (500, Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["content-type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Suite(.serialized)
@MainActor
struct APIClientTests {
    let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: config)
    }()

    @Test func testSendsTokenHeaderAndNoOrigin() async throws {
        StubProtocol.seen = []
        StubProtocol.handler = { _ in (200, Data(#"{"repo":true,"clean":true,"changes":[]}"#.utf8)) }
        let client = APIClient(session: UISession(url: "http://127.0.0.1:7337", port: 7337, token: "tok-1", pid: 1), urlSession: session)
        let git: GitStatus = try await client.get("/api/git")
        #expect(git.clean)
        let request = try #require(StubProtocol.seen.first)
        #expect(request.value(forHTTPHeaderField: "x-switchboard-token") == "tok-1")
        #expect(request.value(forHTTPHeaderField: "Origin") == nil)
        #expect(request.url?.absoluteString == "http://127.0.0.1:7337/api/git")
    }

    @Test func testRetriesOnceWithFreshTokenAfterServerRestart() async throws {
        StubProtocol.seen = []
        StubProtocol.handler = { req in
            req.value(forHTTPHeaderField: "x-switchboard-token") == "new"
                ? (200, Data(#"{"repo":true,"clean":false,"changes":[]}"#.utf8))
                : (401, Data(#"{"error":"missing or bad token"}"#.utf8))
        }
        let client = APIClient(session: UISession(url: "http://127.0.0.1:7337", port: 7337, token: "old", pid: 1), urlSession: session)
        client.refreshSession = { UISession(url: "http://127.0.0.1:7337", port: 7337, token: "new", pid: 2) }
        let git: GitStatus = try await client.get("/api/git")
        #expect(!git.clean)
        #expect(StubProtocol.seen.count == 2)
        #expect(client.session.token == "new")
    }

    @Test func testSurfacesServerErrorMessageAndReportsDisconnect() async {
        StubProtocol.handler = { _ in (401, Data(#"{"error":"missing or bad token"}"#.utf8)) }
        let client = APIClient(session: UISession(url: "http://127.0.0.1:7337", port: 7337, token: "old", pid: 1), urlSession: session)
        var disconnected: String?
        client.onDisconnected = { disconnected = $0 }
        await #expect(throws: APIError.self) {
            let _: GitStatus = try await client.get("/api/git")
        }
        #expect(disconnected != nil)

        StubProtocol.handler = { _ in (422, Data(#"{"error":"refused: text contains a stored secret value"}"#.utf8)) }
        do {
            let _: JSONValue = try await client.post("/api/memory", body: ["title": "x"])
            Issue.record("expected an error")
        } catch let error as APIError {
            #expect(error.status == 422)
            #expect(error.message == "refused: text contains a stored secret value")
        } catch {
            Issue.record("unexpected \(error)")
        }
    }

    @Test func testEncodesQueryAndBody() async throws {
        StubProtocol.seen = []
        StubProtocol.handler = { _ in (200, Data(#"{"ok":true}"#.utf8)) }
        let client = APIClient(session: UISession(url: "http://127.0.0.1:7337", port: 7337, token: "t", pid: 1), urlSession: session)
        let _: OKResponse = try await client.delete("/api/memory/note", query: ["path": "a b/c.md"])
        let url = try #require(StubProtocol.seen.last?.url)
        #expect(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value == "a b/c.md")
        #expect(StubProtocol.seen.last?.httpMethod == "DELETE")
    }
}
