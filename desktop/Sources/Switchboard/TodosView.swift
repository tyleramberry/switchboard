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

    private static let ownerOptions: [(value: String, title: String)] = [
        ("", "Everyone"), ("personal", "Personal"), ("agent", "Agents"),
    ]
    private static let statusOptions: [(value: String, title: String)] =
        [("", "Any status")] + TodoStatus.allCases.map { ($0.rawValue, $0.title) }

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "To-dos", subtitle: summary) {
                MenuField(label: "Owner", icon: "person.2", options: Self.ownerOptions, selection: $owner)
                MenuField(label: "Status", icon: "circle.dashed", options: Self.statusOptions, selection: $status)
                Button("Import list") { showingImport = true }
                    .buttonStyle(SBButtonStyle(.secondary))
                Button {
                    showingDispatch = true
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "paperplane")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Dispatch")
                    }
                }
                .buttonStyle(SBButtonStyle(.primary))
            }
            commandBar
                .padding(.horizontal, 28)
                .padding(.bottom, 14)
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 10) }
            Rectangle().fill(Theme.border).frame(height: 1)

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                SBSplitPane(masterWidth: 380) {
                    listView(list)
                        .background(Theme.canvas)
                } detail: {
                    Group {
                        if let id = selection, list.todos.contains(where: { $0.id == id }) {
                            TodoDetailView(todoID: id, onChange: { Task { await load() } })
                                .id(id)
                        } else {
                            EmptyStateView(title: "No to-do selected", systemImage: "checklist", message: "Personal tasks stay with you. Agent tasks are assigned to an agent, which claims and completes them through the todo tools.")
                        }
                    }
                    .background(Theme.canvas)
                }
            }
        }
        .background(Theme.canvas)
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

    // MARK: Quick add + search

    private var commandBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "plus")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.ink3)
                .frame(width: 18, height: 18)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 5))
            TextField("Add a to-do and press Return", text: $quickAdd)
                .textFieldStyle(.plain)
                .font(SBFont.body)
                .foregroundStyle(Theme.ink)
                .onSubmit { Task { await add() } }
            OwnerToggle(selection: $quickOwner)
            if quickOwner == "agent" {
                HStack(spacing: 5) {
                    Image(systemName: "cpu")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                    TextField("assignee", text: $quickAssignee)
                        .textFieldStyle(.plain)
                        .font(SBFont.monoSmall)
                        .foregroundStyle(Theme.ink)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .frame(width: 128)
                .background(Theme.surface2.opacity(0.7), in: RoundedRectangle(cornerRadius: 6))
                .transition(.opacity.combined(with: .move(edge: .trailing)))
            }
            Rectangle()
                .fill(Theme.border)
                .frame(width: 1, height: 18)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Theme.ink3)
                TextField("Search", text: $search)
                    .textFieldStyle(.plain)
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink)
                if !search.isEmpty {
                    Button {
                        search = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Theme.ink3)
                    }
                    .buttonStyle(.plain)
                    .help("Clear search")
                }
            }
            .frame(width: 180)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(Theme.border, lineWidth: 1))
        .shadow(color: Theme.shadow, radius: 2, y: 0.5)
        .animation(.easeOut(duration: 0.15), value: quickOwner)
    }

    private var summary: String {
        guard let list = state.value else { return "Personal and agent tasks" }
        let open = list.summary.byStatus.filter { $0.key != "done" }.values.reduce(0, +)
        return "\(open) open · \(list.summary.byOwner["personal"] ?? 0) personal · \(list.summary.byOwner["agent"] ?? 0) agent"
    }

    // MARK: List

    @ViewBuilder
    private func listView(_ list: TodoList) -> some View {
        if list.todos.isEmpty {
            EmptyStateView(title: "No to-dos", systemImage: "checkmark.circle", message: search.isEmpty ? "Add one above." : "Nothing matches “\(search)”.")
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(TodoLogic.groups(list.todos), id: \.title) { group in
                        SectionHeader(title: group.title, trailing: "\(group.todos.count)")
                            .padding(.horizontal, 12)
                            .padding(.top, 14)
                            .padding(.bottom, 6)
                        ForEach(group.todos) { todo in
                            SBListRow(selected: selection == todo.id) {
                                selection = todo.id
                            } content: {
                                TodoRow(todo: todo) { done in Task { await toggle(todo, done: done) } }
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 10)
            }
            .scrollIndicators(.never)
        }
    }

    // MARK: Data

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

/// Compact Personal / Agent pill switch for the quick-add bar.
private struct OwnerToggle: View {
    @Binding var selection: String
    @Namespace private var ns

    var body: some View {
        HStack(spacing: 2) {
            segment("personal", "Personal", "person")
            segment("agent", "Agent", "cpu")
        }
        .padding(2)
        .background(Theme.surface2, in: Capsule())
        .overlay(Capsule().stroke(Theme.border.opacity(0.7), lineWidth: 1))
    }

    private func segment(_ value: String, _ title: String, _ icon: String) -> some View {
        let active = selection == value
        return Button {
            withAnimation(.spring(response: 0.22, dampingFraction: 0.86)) { selection = value }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 9.5, weight: .semibold))
                Text(title)
                    .font(SBFont.captionMedium)
            }
            .foregroundStyle(active ? Theme.ink : Theme.ink3)
            .padding(.horizontal, 9)
            .padding(.vertical, 3.5)
            .background {
                if active {
                    Capsule()
                        .fill(Theme.surfaceElevated)
                        .shadow(color: Theme.shadow, radius: 1.5, y: 0.5)
                        .matchedGeometryEffect(id: "owner-thumb", in: ns)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// SBMenuPicker look, rendered through a plain-button menu so the custom
/// field chrome survives (the borderless menu style drops label backgrounds
/// and adds a stray Aqua indicator on macOS).
private struct MenuField<Option: Hashable>: View {
    let label: String
    var icon: String? = nil
    let options: [(value: Option, title: String)]
    @Binding var selection: Option

    @State private var hovering = false

    private var currentTitle: String {
        options.first(where: { $0.value == selection })?.title ?? label
    }

    var body: some View {
        Menu {
            ForEach(options, id: \.value) { opt in
                Button {
                    selection = opt.value
                } label: {
                    if opt.value == selection {
                        Label(opt.title, systemImage: "checkmark")
                    } else {
                        Text(opt.title)
                    }
                }
            }
        } label: {
            HStack(spacing: 6) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                }
                Text(currentTitle)
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8.5, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(hovering ? Theme.surfaceHover : Theme.surface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(hovering ? Theme.borderStrong : Theme.border, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 7))
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { hovering = $0 }
    }
}

// MARK: - Sheets

/// Shared chrome for the import and dispatch sheets.
private struct SheetChrome<Content: View, Footer: View>: View {
    let title: String
    var subtitle: String? = nil
    let width: CGFloat
    @ViewBuilder var content: Content
    @ViewBuilder var footer: Footer

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(SBFont.sans(17, weight: .semibold))
                    .tracking(-0.3)
                    .foregroundStyle(Theme.ink)
                if let subtitle {
                    Text(subtitle)
                        .font(SBFont.caption)
                        .foregroundStyle(Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 16)
            VStack(alignment: .leading, spacing: 14) { content }
                .padding(.horizontal, 22)
                .padding(.bottom, 18)
            Rectangle().fill(Theme.border).frame(height: 1)
            HStack(spacing: 8) {
                Spacer()
                footer
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 12)
            .background(Theme.sidebar)
        }
        .frame(width: width)
        .background(Theme.canvas)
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
        SheetChrome(
            title: "Import a to-do list",
            subtitle: "One task per line. @codex @claude @hermes @grokbot pin a harness, @me keeps it yours, !p1 sets priority.",
            width: 540
        ) {
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text("Ship the onboarding fix @codex !p1\nBook dentist @me\nDraft launch notes @claude")
                        .font(SBFont.monoBody)
                        .foregroundStyle(Theme.ink3.opacity(0.8))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .allowsHitTesting(false)
                }
                TextEditor(text: $text)
                    .font(SBFont.monoBody)
                    .foregroundStyle(Theme.ink)
                    .scrollContentBackground(.hidden)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 10)
            }
            .frame(minHeight: 180)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).stroke(Theme.border, lineWidth: 1))

            HStack(spacing: 10) {
                Text("Section")
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink2)
                SBTextField(placeholder: "Today", text: $section)
                    .frame(width: 180)
            }
            if let error { ErrorBanner(message: error) }
        } footer: {
            Button("Cancel") { dismiss() }
                .buttonStyle(SBButtonStyle(.secondary))
                .keyboardShortcut(.cancelAction)
            Button(working ? "Importing…" : "Import") { Task { await run() } }
                .buttonStyle(SBButtonStyle(.primary))
                .keyboardShortcut(.defaultAction)
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || working)
        }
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
        SheetChrome(
            title: "Dispatch Today's agent tasks",
            subtitle: plan == nil ? nil : "Each task runs in the background. Results land as comments and the task is completed, or blocked with an Inbox card.",
            width: 560
        ) {
            if let plan {
                planRows(plan)
            } else if let error {
                ErrorBanner(message: error)
            } else {
                HStack {
                    Spacer()
                    ProgressView().controlSize(.small)
                    Spacer()
                }
                .frame(height: 80)
            }
            if plan != nil, let error { ErrorBanner(message: error) }
        } footer: {
            Button("Cancel") { dismiss() }
                .buttonStyle(SBButtonStyle(.secondary))
                .keyboardShortcut(.cancelAction)
            if let plan, plan.started + plan.queued > 0 {
                Button(running ? "Dispatching…" : "Dispatch \(plan.started + plan.queued)") { Task { await run() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(running)
            }
        }
        .task { await preview() }
    }

    private func planRows(_ plan: DispatchReport) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if plan.items.isEmpty {
                    Text("No open agent tasks to dispatch in Today.")
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    ForEach(Array(plan.items.enumerated()), id: \.element.todoId) { index, item in
                        if index > 0 { Rectangle().fill(Theme.border).frame(height: 1) }
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                if let harness = item.harness {
                                    Tag(text: item.action == "queue" ? "queued for \(harness)" : harness)
                                } else {
                                    Tag(text: "skipped")
                                }
                                Text(item.title)
                                    .font(SBFont.rowTitle)
                                    .foregroundStyle(item.harness == nil ? Theme.ink3 : Theme.ink)
                                    .lineLimit(2)
                            }
                            Text(item.reason)
                                .font(SBFont.caption)
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .frame(maxHeight: 320)
        .fixedSize(horizontal: false, vertical: true)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 9))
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

// MARK: - Row

private struct TodoRow: View {
    let todo: Todo
    let onToggle: (Bool) -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            StatusCheckbox(status: todo.status) { onToggle(!todo.isDone) }
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 5) {
                Text(todo.title)
                    .font(SBFont.rowTitle)
                    .strikethrough(todo.isDone, color: Theme.ink3)
                    .foregroundStyle(todo.isDone ? Theme.ink3 : Theme.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    PriorityBadge(priority: todo.priority)
                    HStack(spacing: 4) {
                        Image(systemName: todo.ownerType == "agent" ? "cpu" : "person")
                            .font(.system(size: 9.5, weight: .medium))
                        Text(todo.assignee)
                            .lineLimit(1)
                    }
                    .font(SBFont.monoSmall)
                    .foregroundStyle(Theme.ink3)
                    if !todo.project.isEmpty {
                        Text(todo.project)
                            .font(SBFont.monoSmall)
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(1)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Theme.surface2.opacity(0.6), in: RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.border, lineWidth: 0.75))
                    }
                }
            }
            Spacer(minLength: 6)
            DueLabel(todo: todo)
                .padding(.top, 1)
        }
    }
}

/// Circular status checkbox: ring for to do, half fill in progress,
/// alert when blocked, solid check when done.
private struct StatusCheckbox: View {
    let status: String
    let action: () -> Void
    @State private var hovering = false

    private var isDone: Bool { status == "done" }

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .fill(isDone ? Theme.ok : Color.clear)
                Circle()
                    .stroke(ringColor, lineWidth: 1.5)
                switch status {
                case "done":
                    Image(systemName: "checkmark")
                        .font(.system(size: 8, weight: .heavy))
                        .foregroundStyle(Color.white)
                case "in_progress":
                    Circle()
                        .trim(from: 0, to: 0.5)
                        .fill(Theme.warn)
                        .rotationEffect(.degrees(-90))
                        .padding(3)
                case "blocked":
                    Image(systemName: "exclamationmark")
                        .font(.system(size: 8, weight: .heavy))
                        .foregroundStyle(Theme.danger)
                default:
                    if hovering {
                        Image(systemName: "checkmark")
                            .font(.system(size: 7.5, weight: .bold))
                            .foregroundStyle(Theme.ink3)
                    }
                }
            }
            .frame(width: 15, height: 15)
            .contentShape(Circle().inset(by: -4))
            .animation(.easeOut(duration: 0.15), value: status)
            .animation(.easeOut(duration: 0.1), value: hovering)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(isDone ? "Mark as to do" : "Mark as done")
    }

    private var ringColor: Color {
        switch status {
        case "done": return Theme.ok
        case "in_progress": return Theme.warn
        case "blocked": return Theme.danger
        default: return hovering ? Theme.ink2 : Theme.borderStrong
        }
    }
}

private struct DueLabel: View {
    let todo: Todo

    var body: some View {
        if let due = todo.dueDate, let date = ISODate.parseDay(due) {
            let state = TodoLogic.dueState(todo)
            let color = state == .overdue ? Theme.danger : state == .today ? Theme.warn : Theme.ink3
            Text(state == .today ? "Today" : date.formatted(.dateTime.month(.abbreviated).day()))
                .font(SBFont.monoSmall)
                .monospacedDigit()
                .foregroundStyle(color)
                .padding(.horizontal, state == .overdue || state == .today ? 5 : 0)
                .padding(.vertical, state == .overdue || state == .today ? 1 : 0)
                .background(
                    (state == .overdue || state == .today) ? color.opacity(0.11) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 4)
                )
        }
    }
}

/// Field-styled date button that opens a calendar popover, replacing the
/// stock textual NSDatePicker.
private struct DueDateButton: View {
    @Binding var date: Date
    @State private var open = false
    @State private var hovering = false

    var body: some View {
        Button {
            open.toggle()
        } label: {
            HStack(spacing: 6) {
                Text(date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year()))
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8.5, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(hovering ? Theme.surfaceHover : Theme.surface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(open ? Theme.accent.opacity(0.75) : (hovering ? Theme.borderStrong : Theme.border), lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 7))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .popover(isPresented: $open, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 10) {
                DatePicker("Due", selection: $date, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
                HStack(spacing: 6) {
                    Button("Today") { date = Date() }
                    Button("Tomorrow") { date = Calendar.current.date(byAdding: .day, value: 1, to: Date()) ?? Date() }
                    Button("Next week") { date = Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date() }
                    Spacer()
                    Button("Done") { open = false }
                        .buttonStyle(SBButtonStyle(.primary, size: .small))
                }
                .buttonStyle(SBButtonStyle(.secondary, size: .small))
            }
            .padding(12)
            .frame(width: 260)
        }
    }
}

// MARK: - Detail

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

    private static let statusOptions: [(value: String, title: String)] = TodoStatus.allCases.map { ($0.rawValue, $0.title) }
    private static let priorityOptions: [(value: String, title: String)] = TodoPriority.allCases.map { ($0.rawValue, $0.title) }
    private static let ownerOptions: [(value: String, title: String)] = [("personal", "Personal"), ("agent", "Agent")]

    var body: some View {
        ScrollView {
            if let detail {
                VStack(alignment: .leading, spacing: 20) {
                    titleField
                    propertiesCard
                    notesCard
                    actionBar(detail.todo)
                    if let error { ErrorBanner(message: error) }

                    if !detail.dispatch.isEmpty {
                        DispatchHistoryCard(rows: detail.dispatch)
                    }

                    comments(detail.comments)
                }
                .padding(28)
                .frame(maxWidth: 760, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if let error {
                ErrorBanner(message: error).padding(28)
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

    // MARK: Sections

    private var titleField: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Untitled to-do", text: $title, axis: .vertical)
                .font(SBFont.sans(20, weight: .semibold))
                .tracking(-0.3)
                .foregroundStyle(Theme.ink)
                .textFieldStyle(.plain)
                .lineLimit(1...4)
            Rectangle().fill(Theme.hairline).frame(height: 1)
        }
    }

    private var propertiesCard: some View {
        Card(padding: 6) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    property("Status", icon: "circle.dashed") {
                        MenuField(label: "Status", options: Self.statusOptions, selection: $status)
                    }
                    property("Priority", icon: "flag") {
                        MenuField(label: "Priority", options: Self.priorityOptions, selection: $priority)
                    }
                }
                GridRow {
                    property("Owner", icon: ownerType == "agent" ? "cpu" : "person") {
                        MenuField(label: "Owner", options: Self.ownerOptions, selection: $ownerType)
                    }
                    property("Assignee", icon: "at") {
                        if ownerType == "agent" {
                            MenuField(label: "Assignee", options: agentChoices.map { ($0, $0) }, selection: $assignee)
                        } else {
                            SBTextField(placeholder: "tyler", text: $assignee)
                        }
                    }
                }
                GridRow {
                    property("Project", icon: "folder") {
                        SBTextField(placeholder: "None", text: $project)
                    }
                    property("Section", icon: "rectangle.split.3x1") {
                        SBTextField(placeholder: "None", text: $section)
                    }
                }
                GridRow {
                    property("Due date", icon: "calendar") {
                        HStack(spacing: 10) {
                            SBToggle(title: "", isOn: $hasDue)
                            if hasDue {
                                DueDateButton(date: $due)
                            } else {
                                Text("No due date")
                                    .font(SBFont.callout)
                                    .foregroundStyle(Theme.ink3)
                            }
                        }
                    }
                    .gridCellColumns(2)
                }
            }
        }
    }

    private func property<Control: View>(_ label: String, icon: String, @ViewBuilder control: () -> Control) -> some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(Theme.ink3)
                    .frame(width: 14)
                Text(label)
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink3)
            }
            .frame(width: 84, alignment: .leading)
            control()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
    }

    private var notesCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: "Notes")
            ZStack(alignment: .topLeading) {
                if notes.isEmpty {
                    Text("Add context, links or acceptance criteria")
                        .font(SBFont.body)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .allowsHitTesting(false)
                }
                TextEditor(text: $notes)
                    .font(SBFont.body)
                    .foregroundStyle(Theme.ink)
                    .scrollContentBackground(.hidden)
                    .lineSpacing(3)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 12)
            }
            .frame(minHeight: 110)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
        }
    }

    private func actionBar(_ todo: Todo) -> some View {
        HStack(spacing: 8) {
            Text("Created by \(todo.createdBy) \(RelativeTime.ago(todo.createdAt)) · updated \(RelativeTime.ago(todo.updatedAt))")
                .font(SBFont.monoSmall)
                .foregroundStyle(Theme.ink3)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 12)
            Button("Delete") { confirmingDelete = true }
                .buttonStyle(SBButtonStyle(.danger))
            Button {
                Task { await save() }
            } label: {
                HStack(spacing: 6) {
                    Text("Save")
                    Text("⌘S")
                        .font(SBFont.monoMicro)
                        .opacity(0.6)
                }
            }
            .buttonStyle(SBButtonStyle(.primary))
            .keyboardShortcut("s", modifiers: .command)
            .disabled(!isDirty(todo))
        }
    }

    private func comments(_ list: [TodoComment]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Rectangle().fill(Theme.border).frame(height: 1).padding(.bottom, 6)
            SectionHeader(title: "Comments", trailing: list.isEmpty ? nil : "\(list.count)")
            ForEach(list) { c in
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        Text(c.author)
                            .font(SBFont.captionMedium)
                            .foregroundStyle(Theme.ink)
                        Text(RelativeTime.ago(c.createdAt))
                            .font(SBFont.monoSmall)
                            .foregroundStyle(Theme.ink3)
                    }
                    Text(c.body)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                        .lineSpacing(2)
                        .textSelection(.enabled)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9).stroke(Theme.border, lineWidth: 1))
            }
            HStack(spacing: 8) {
                SBTextField(placeholder: "Add a comment", text: $comment, onSubmit: { Task { await addComment() } })
                Button("Comment") { Task { await addComment() } }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .disabled(comment.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
    }

    // MARK: Logic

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
        Card(padding: 16) {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "Dispatch", trailing: "\(rows.count) attempt\(rows.count == 1 ? "" : "s")")
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 { Rectangle().fill(Theme.hairline).frame(height: 1) }
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Tag(text: row.harness)
                                Pill(text: stateLabel(row), tone: row.status == "done" ? .ok : row.status == "failed" ? .danger : .warn)
                                Spacer(minLength: 6)
                                if let d = row.delegationId {
                                    Text(d).font(SBFont.monoMicro).foregroundStyle(Theme.ink3).textSelection(.enabled)
                                }
                                if let c = row.cardId {
                                    Text(c).font(SBFont.monoMicro).foregroundStyle(Theme.ink3).textSelection(.enabled)
                                }
                            }
                            Text(reasonText(row))
                                .font(SBFont.caption)
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.vertical, 8)
                    }
                }
                if let last = rows.last, !last.summary.isEmpty {
                    Rectangle().fill(Theme.border).frame(height: 1)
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
