import SwiftUI
import SwitchboardCore

struct TodosView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<TodoList> = .loading
    @State private var owner = ""
    @State private var status = ""
    @State private var search = ""
    @State private var quickAdd = ""
    @State private var quickOwner = "personal"
    @State private var quickAssignee = "hermes"
    @State private var selection: Todo.ID?
    @State private var error: String?

    @State private var showingImport = false
    @State private var showingDispatch = false

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "To-dos", subtitle: summary) {
                Picker("Owner", selection: $owner) {
                    Text("Everyone").tag("")
                    Text("Personal").tag("personal")
                    Text("Agents").tag("agent")
                }
                .labelsHidden()
                .frame(width: 130)
                Picker("Status", selection: $status) {
                    Text("Any status").tag("")
                    ForEach(TodoStatus.allCases) { Text($0.title).tag($0.rawValue) }
                }
                .labelsHidden()
                .frame(width: 130)
                Button("Import list") { showingImport = true }
                Button("Dispatch") { showingDispatch = true }
            }
            HStack(spacing: 10) {
                Image(systemName: "plus.circle").foregroundStyle(Theme.ink3)
                TextField("Add a to-do and press Return", text: $quickAdd)
                    .textFieldStyle(.plain)
                    .onSubmit { Task { await add() } }
                Picker("Teammate", selection: $quickOwner) {
                    Text("Personal").tag("personal")
                    Text("Agent").tag("agent")
                }
                .labelsHidden()
                .frame(width: 100)
                if quickOwner == "agent" {
                    TextField("assignee", text: $quickAssignee)
                        .textFieldStyle(.plain)
                        .frame(width: 120)
                }
                Divider().frame(height: 16)
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.ink3)
                TextField("Search", text: $search)
                    .textFieldStyle(.plain)
                    .frame(width: 180)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
            .padding(.horizontal, 28)
            .padding(.bottom, 12)
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 8) }

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                HSplitView {
                    listView(list)
                        .frame(minWidth: 360, idealWidth: 460)
                    Group {
                        if let id = selection, list.todos.contains(where: { $0.id == id }) {
                            TodoDetailView(todoID: id, onChange: { Task { await load() } })
                                .id(id)
                        } else {
                            EmptyStateView(title: "No to-do selected", systemImage: "checklist", message: "Personal tasks stay with you. Agent tasks are assigned to an agent, which claims and completes them through the todo tools.")
                        }
                    }
                    .frame(minWidth: 380, maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .task(id: "\(model.reloadToken)|\(owner)|\(status)|\(search)") {
            if !search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await load()
        }
        .sheet(isPresented: $showingImport) {
            ImportSheet(onImported: { Task { await load() } })
        }
        .sheet(isPresented: $showingDispatch) {
            DispatchSheet(onDone: { Task { await load() } })
        }
    }

    private var summary: String {
        guard let list = state.value else { return "Personal and agent tasks" }
        let open = list.summary.byStatus.filter { $0.key != "done" }.values.reduce(0, +)
        return "\(open) open · \(list.summary.byOwner["personal"] ?? 0) personal · \(list.summary.byOwner["agent"] ?? 0) agent"
    }

    @ViewBuilder
    private func listView(_ list: TodoList) -> some View {
        if list.todos.isEmpty {
            EmptyStateView(title: "No to-dos", systemImage: "checkmark.circle", message: search.isEmpty ? "Add one above." : "Nothing matches “\(search)”.")
        } else {
            List(selection: $selection) {
                ForEach(TodoLogic.groups(list.todos), id: \.title) { group in
                    Section(group.title) {
                        ForEach(group.todos) { todo in
                            TodoRow(todo: todo) { done in Task { await toggle(todo, done: done) } }
                                .tag(todo.id)
                        }
                    }
                }
            }
        }
    }

    private func load() async {
        guard let api = model.api else { return }
        var query: [String: String] = [:]
        if !owner.isEmpty { query["owner"] = owner }
        if !status.isEmpty { query["status"] = status }
        if !search.trimmingCharacters(in: .whitespaces).isEmpty { query["q"] = search }
        do {
            let list: TodoList = try await api.get("/api/todos", query: query)
            state = .ready(list)
            if selection == nil { selection = TodoLogic.groups(list.todos).first?.todos.first?.id }
            model.todosOpen = list.summary.byStatus.filter { $0.key != "done" }.values.reduce(0, +)
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func add() async {
        let title = quickAdd.trimmingCharacters(in: .whitespaces)
        guard let api = model.api, !title.isEmpty else { return }
        let assignee = quickOwner == "agent" ? (quickAssignee.trimmingCharacters(in: .whitespaces).isEmpty ? "hermes" : quickAssignee.trimmingCharacters(in: .whitespaces)) : "tyler"
        do {
            let created: TodoEnvelope = try await api.post("/api/todos", body: [
                "title": .string(title),
                "ownerType": .string(quickOwner),
                "assignee": .string(assignee),
                "createdBy": "tyler",
            ])
            quickAdd = ""
            error = nil
            selection = created.todo.id
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func toggle(_ todo: Todo, done: Bool) async {
        guard let api = model.api else { return }
        do {
            let _: TodoEnvelope = try await api.patch("/api/todos/\(todo.id)", body: ["status": .string(done ? "done" : "todo")])
            error = nil
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Paste a plain list of tasks; each line becomes a personal or agent task.
private struct ImportSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let onImported: () -> Void

    @State private var text = ""
    @State private var section = "Today"
    @State private var error: String?
    @State private var working = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Import a to-do list").font(.headline)
            Text("One task per line. @codex @claude @hermes @grokbot pin a harness, @me keeps it yours, !p1 sets priority.")
                .font(.caption)
                .foregroundStyle(Theme.ink2)
            TextEditor(text: $text)
                .font(.system(size: 12, design: .monospaced))
                .frame(minHeight: 160)
                .padding(6)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border))
            HStack {
                Text("Section").font(.callout).foregroundStyle(Theme.ink2)
                TextField("Today", text: $section)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 160)
            }
            if let error { ErrorBanner(message: error) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                Button("Import") { Task { await run() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || working)
            }
        }
        .padding(20)
        .frame(width: 540)
    }

    private func run() async {
        guard let api = model.api else { return }
        working = true
        defer { working = false }
        let sec = section.trimmingCharacters(in: .whitespaces).isEmpty ? "Today" : section.trimmingCharacters(in: .whitespaces)
        do {
            let result: TodoImportResult = try await api.post("/api/todos/import", body: ["text": .string(text), "section": .string(sec)])
            model.show("Imported \(result.created.count) task\(result.created.count == 1 ? "" : "s")")
            dismiss()
            onImported()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Preview the dispatch plan, then confirm to run it for real.
private struct DispatchSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let onDone: () -> Void

    @State private var plan: DispatchReport?
    @State private var error: String?
    @State private var running = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Dispatch Today's agent tasks").font(.headline)
            if let plan {
                planRows(plan)
                Text("Each task runs in the background; results land as comments and the task is completed, or blocked with an Inbox card.")
                    .font(.caption)
                    .foregroundStyle(Theme.ink3)
            } else if let error {
                ErrorBanner(message: error)
            } else {
                ProgressView().controlSize(.small)
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                if let plan, plan.started + plan.queued > 0 {
                    Button(running ? "Dispatching…" : "Dispatch \(plan.started + plan.queued)") { Task { await run() } }
                        .keyboardShortcut(.defaultAction)
                        .disabled(running)
                }
            }
        }
        .padding(20)
        .frame(width: 560)
        .task { await preview() }
    }

    private func planRows(_ plan: DispatchReport) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if plan.items.isEmpty {
                    Text("No open agent tasks to dispatch in Today.")
                        .foregroundStyle(Theme.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    ForEach(plan.items, id: \.todoId) { item in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                if let harness = item.harness {
                                    Tag(text: item.action == "queue" ? "queued for \(harness)" : harness)
                                } else {
                                    Tag(text: "skipped")
                                }
                                Text(item.title).lineLimit(2)
                            }
                            Text(item.reason).font(.caption).foregroundStyle(Theme.ink3)
                        }
                        .padding(.vertical, 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .frame(maxHeight: 320)
    }

    private func preview() async {
        guard let api = model.api else { return }
        do {
            plan = try await api.post("/api/todos/dispatch", body: ["dryRun": .bool(true)])
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func run() async {
        guard let api = model.api else { return }
        running = true
        defer { running = false }
        do {
            let report: DispatchReport = try await api.post("/api/todos/dispatch", body: ["dryRun": .bool(false)])
            model.show("Started \(report.started)\(report.queued > 0 ? ", queued \(report.queued)" : "")")
            dismiss()
            onDone()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct TodoRow: View {
    let todo: Todo
    let onToggle: (Bool) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Button {
                onToggle(!todo.isDone)
            } label: {
                Image(systemName: todo.isDone ? "checkmark.circle.fill" : todo.status == "blocked" ? "exclamationmark.circle" : todo.status == "in_progress" ? "circle.lefthalf.filled" : "circle")
                    .foregroundStyle(todo.isDone ? Theme.ok : todo.status == "blocked" ? Theme.danger : Theme.ink3)
                    .font(.system(size: 15))
            }
            .buttonStyle(.plain)
            VStack(alignment: .leading, spacing: 3) {
                Text(todo.title)
                    .strikethrough(todo.isDone)
                    .foregroundStyle(todo.isDone ? Theme.ink3 : Theme.ink)
                    .lineLimit(2)
                HStack(spacing: 6) {
                    PriorityBadge(priority: todo.priority)
                    Label(todo.assignee, systemImage: todo.ownerType == "agent" ? "cpu" : "person")
                    if !todo.project.isEmpty { Text("· \(todo.project)") }
                }
                .font(.caption)
                .foregroundStyle(Theme.ink3)
            }
            Spacer()
            DueLabel(todo: todo)
        }
        .padding(.vertical, 3)
    }
}

private struct DueLabel: View {
    let todo: Todo

    var body: some View {
        if let due = todo.dueDate, let date = ISODate.parseDay(due) {
            let state = TodoLogic.dueState(todo)
            Text(state == .today ? "Today" : date.formatted(.dateTime.month(.abbreviated).day()))
                .font(.caption)
                .foregroundStyle(state == .overdue ? Theme.danger : state == .today ? Theme.warn : Theme.ink3)
        }
    }
}

private struct TodoDetailView: View {
    @Environment(AppModel.self) private var model
    let todoID: String
    let onChange: () -> Void

    @State private var detail: TodoDetail?
    @State private var error: String?
    @State private var title = ""
    @State private var notes = ""
    @State private var status = "todo"
    @State private var priority = "p2"
    @State private var ownerType = "personal"
    @State private var assignee = "tyler"
    @State private var project = ""
    @State private var section = ""
    @State private var hasDue = false
    @State private var due = Date()
    @State private var comment = ""
    @State private var confirmingDelete = false

    var body: some View {
        ScrollView {
            if let detail {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("Title", text: $title, axis: .vertical)
                        .font(.system(size: 18, weight: .semibold))
                        .textFieldStyle(.plain)
                    Form {
                        Picker("Status", selection: $status) {
                            ForEach(TodoStatus.allCases) { Text($0.title).tag($0.rawValue) }
                        }
                        Picker("Priority", selection: $priority) {
                            ForEach(TodoPriority.allCases) { Text($0.title).tag($0.rawValue) }
                        }
                        Picker("Owner", selection: $ownerType) {
                            Text("Personal").tag("personal")
                            Text("Agent").tag("agent")
                        }
                        if ownerType == "agent" {
                            Picker("Assignee", selection: $assignee) {
                                ForEach(agentChoices, id: \.self) { Text($0).tag($0) }
                            }
                        } else {
                            TextField("Assignee", text: $assignee)
                        }
                        TextField("Project", text: $project)
                        TextField("Section", text: $section)
                        Toggle("Due date", isOn: $hasDue)
                        if hasDue {
                            DatePicker("Due", selection: $due, displayedComponents: .date)
                        }
                    }
                    .formStyle(.grouped)
                    .scrollDisabled(true)
                    .frame(minHeight: hasDue ? 380 : 340)

                    VStack(alignment: .leading, spacing: 6) {
                        SectionHeader(title: "Notes")
                        TextEditor(text: $notes)
                            .font(.system(size: 13))
                            .frame(minHeight: 90)
                            .padding(6)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6))
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border))
                    }

                    HStack {
                        Text("Created by \(detail.todo.createdBy) \(RelativeTime.ago(detail.todo.createdAt)) · updated \(RelativeTime.ago(detail.todo.updatedAt))")
                            .font(.caption)
                            .foregroundStyle(Theme.ink3)
                        Spacer()
                        Button("Delete", role: .destructive) { confirmingDelete = true }
                        Button("Save") { Task { await save() } }
                            .keyboardShortcut("s", modifiers: .command)
                            .disabled(!isDirty(detail.todo))
                    }
                    if let error { ErrorBanner(message: error) }

                    if !detail.dispatch.isEmpty {
                        DispatchHistoryCard(rows: detail.dispatch)
                    }

                    Divider()
                    SectionHeader(title: "Comments", trailing: detail.comments.isEmpty ? nil : "\(detail.comments.count)")
                    ForEach(detail.comments) { c in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(c.author).font(.system(size: 12, weight: .semibold))
                                Text(RelativeTime.ago(c.createdAt)).font(.caption).foregroundStyle(Theme.ink3)
                            }
                            Text(c.body).textSelection(.enabled)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
                    }
                    HStack {
                        TextField("Add a comment", text: $comment)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { Task { await addComment() } }
                        Button("Comment") { Task { await addComment() } }
                            .disabled(comment.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                .padding(24)
            } else if let error {
                ErrorBanner(message: error).padding(24)
            } else {
                LoadingView().frame(height: 200)
            }
        }
        .task { await load() }
        .confirmationDialog("Delete this to-do?", isPresented: $confirmingDelete) {
            Button("Delete", role: .destructive) { Task { await delete() } }
        } message: {
            Text("This removes it and its comments.")
        }
    }

    private var agentChoices: [String] {
        todoAgents.contains(assignee) ? todoAgents : [assignee] + todoAgents
    }

    private var dueString: String? { hasDue ? ISODate.day(due) : nil }

    private func isDirty(_ t: Todo) -> Bool {
        title != t.title || notes != t.description || status != t.status || priority != t.priority
            || ownerType != t.ownerType || assignee != t.assignee || project != t.project || section != t.section
            || dueString != t.dueDate
    }

    private func fill(_ t: Todo) {
        title = t.title
        notes = t.description
        status = t.status
        priority = t.priority
        ownerType = t.ownerType
        assignee = t.assignee
        project = t.project
        section = t.section
        hasDue = t.dueDate != nil
        due = ISODate.parseDay(t.dueDate) ?? Date()
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            let d: TodoDetail = try await api.get("/api/todos/\(todoID)")
            detail = d
            fill(d.todo)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func save() async {
        guard let api = model.api else { return }
        let body: JSONValue = [
            "title": .string(title), "description": .string(notes), "status": .string(status),
            "priority": .string(priority), "ownerType": .string(ownerType), "assignee": .string(assignee),
            "project": .string(project), "section": .string(section),
            "dueDate": .string(dueString ?? ""),
        ]
        do {
            let updated: TodoEnvelope = try await api.patch("/api/todos/\(todoID)", body: body)
            detail?.todo = updated.todo
            fill(updated.todo)
            error = nil
            model.show("Saved")
            onChange()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func addComment() async {
        let text = comment.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api = model.api, !text.isEmpty else { return }
        do {
            let _: JSONValue = try await api.post("/api/todos/\(todoID)/comments", body: ["author": "tyler", "body": .string(text)])
            comment = ""
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let api = model.api else { return }
        do {
            let _: JSONValue = try await api.delete("/api/todos/\(todoID)")
            model.show("Deleted")
            onChange()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The dispatch attempts recorded against this to-do (todo_dispatches rows).
private struct DispatchHistoryCard: View {
    let rows: [DispatchRow]

    private static let outcomeLabels: [String: String] = [
        "completed": "done",
        "failed": "failed",
        "timed_out": "timed out",
        "usage_limit": "usage limit",
        "needs_tyler": "needs you",
        "runner_lost": "runner exited",
        "refused": "refused",
        "": "pending",
    ]

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Dispatch", trailing: "\(rows.count) attempt\(rows.count == 1 ? "" : "s")")
                ForEach(rows) { row in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Tag(text: row.harness)
                            Pill(text: stateLabel(row), tone: row.status == "done" ? .ok : row.status == "failed" ? .danger : .warn)
                            if let d = row.delegationId { Text(d).font(.system(size: 10, design: .monospaced)).foregroundStyle(Theme.ink3) }
                            if let c = row.cardId { Text(c).font(.system(size: 10, design: .monospaced)).foregroundStyle(Theme.ink3) }
                        }
                        Text(reasonText(row)).font(.caption).foregroundStyle(Theme.ink3)
                    }
                    .padding(.vertical, 3)
                }
                if let last = rows.last, !last.summary.isEmpty {
                    Divider()
                    MarkdownText(source: last.summary)
                }
            }
        }
    }

    private func stateLabel(_ row: DispatchRow) -> String {
        if row.status == "done" || row.status == "failed" {
            return Self.outcomeLabels[row.outcome] ?? (row.outcome.isEmpty ? "pending" : row.outcome)
        }
        return row.status
    }

    private func reasonText(_ row: DispatchRow) -> String {
        row.error.isEmpty ? row.reason : "\(row.reason) · \(row.error)"
    }
}
