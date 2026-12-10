import SwiftUI
import SwitchboardCore

struct MemoryView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<MemoryList> = .loading
    @State private var query = ""
    @State private var type = ""
    @State private var selection: NoteSummary.ID?
    @State private var editing: NoteDraft?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Memory", subtitle: "Markdown notes every harness reads and writes") {
                SBMenuPicker(
                    label: "All types",
                    icon: "line.3.horizontal.decrease",
                    options: [(value: "", title: "All types")] + types.map { (value: $0, title: $0) },
                    selection: $type
                )
                Button {
                    editing = NoteDraft()
                } label: {
                    Label("New note", systemImage: "square.and.pencil")
                }
                .buttonStyle(SBButtonStyle(.primary))
                .keyboardShortcut("n", modifiers: .command)
            }
            SBSearchBar(placeholder: "Search memory (full text)", text: $query)
                .padding(.horizontal, 28)
                .padding(.bottom, 14)

            Rectangle().fill(Theme.border).frame(height: 1)

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                SBSplitPane(masterWidth: 360) {
                    Group {
                        if list.results.isEmpty {
                            EmptyStateView(
                                title: query.isEmpty ? "No notes" : "No matches",
                                systemImage: "brain",
                                message: query.isEmpty ? "Notes written by any harness show up here." : "Try a shorter or different phrase."
                            )
                        } else {
                            ScrollView {
                                LazyVStack(spacing: 2) {
                                    ForEach(list.results) { note in
                                        SBListRow(selected: selection == note.path) {
                                            selection = note.path
                                        } content: {
                                            NoteRow(note: note)
                                        }
                                    }
                                }
                                .padding(8)
                            }
                        }
                    }
                    .background(Theme.canvas)
                } detail: {
                    Group {
                        if let path = selection {
                            NoteDetail(path: path, onEdit: { editing = NoteDraft($0) }, onDeleted: {
                                selection = nil
                                Task { await load() }
                            })
                            .id("\(path)-\(model.reloadToken)")
                        } else {
                            EmptyStateView(title: "Pick a note", systemImage: "doc.text")
                        }
                    }
                    .background(Theme.surface)
                }
            }
        }
        .background(Theme.canvas)
        .task(id: "\(model.reloadToken)|\(query)|\(type)") {
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await load()
        }
        .sheet(item: $editing) { draft in
            NoteEditor(draft: draft) { path in
                selection = path
                model.reload()
            }
        }
        .onAppear {
            if let target = model.pendingTarget {
                selection = target
                model.pendingTarget = nil
            }
        }
    }

    private var types: [String] {
        let base = ["note", "handoff", "session", "decision", "rule"]
        let seen = Set((state.value?.results ?? []).map(\.type))
        return Array(Set(base).union(seen)).sorted()
    }

    private func load() async {
        guard let api = model.api else { return }
        var q: [String: String] = [:]
        if !query.trimmingCharacters(in: .whitespaces).isEmpty { q["q"] = query }
        if !type.isEmpty { q["type"] = type }
        do {
            let list: MemoryList = try await api.get("/api/memory", query: q)
            state = .ready(list)
            if selection == nil { selection = list.results.first?.path }
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}

private struct NoteRow: View {
    let note: NoteSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(note.title)
                .font(SBFont.rowTitle)
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
            if !note.preview.isEmpty {
                Text(note.preview)
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(2)
                    .lineSpacing(1.5)
            }
            HStack(spacing: 6) {
                Tag(text: note.type)
                if let source = note.source {
                    Text(source)
                        .font(SBFont.caption)
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Text(note.date)
                    .font(SBFont.monoSmall)
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.top, 2)
        }
    }
}

private struct NoteDetail: View {
    @Environment(AppModel.self) private var model
    let path: String
    let onEdit: (Note) -> Void
    let onDeleted: () -> Void
    @State private var note: Note?
    @State private var error: String?
    @State private var confirmingDelete = false

    var body: some View {
        ScrollView {
            if let note {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(alignment: .top, spacing: 16) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(note.title)
                                .font(SBFont.sans(22, weight: .semibold))
                                .tracking(-0.4)
                                .foregroundStyle(Theme.ink)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                            MetaFlow {
                                Tag(text: note.type)
                                ForEach(note.tags, id: \.self) { Tag(text: "#\($0)").fixedSize() }
                                Text(note.date)
                                    .font(SBFont.monoSmall)
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.ink3)
                                    .padding(.vertical, 2)
                                if let source = note.source {
                                    Text("from \(source)")
                                        .font(SBFont.caption)
                                        .foregroundStyle(Theme.ink3)
                                        .padding(.vertical, 2)
                                }
                            }
                            Text(note.path)
                                .font(SBFont.monoSmall)
                                .foregroundStyle(Theme.ink3)
                                .textSelection(.enabled)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        Spacer(minLength: 8)
                        HStack(spacing: 6) {
                            Button("Edit") { onEdit(note) }
                                .buttonStyle(SBButtonStyle(.secondary))
                            SBIconButton(systemImage: "trash", help: "Delete note", tone: .danger) {
                                confirmingDelete = true
                            }
                        }
                    }
                    Rectangle().fill(Theme.border).frame(height: 1)
                    MarkdownText(source: note.body)
                }
                .padding(28)
                .frame(maxWidth: 780, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if let error {
                ErrorBanner(message: error).padding(28)
            } else {
                LoadingView().frame(height: 200)
            }
        }
        .task {
            guard let api = model.api else { return }
            do {
                let envelope: NoteEnvelope = try await api.get("/api/memory/note", query: ["path": path])
                note = envelope.note
            } catch {
                self.error = error.localizedDescription
            }
        }
        .confirmationDialog("Delete this note?", isPresented: $confirmingDelete) {
            Button("Delete", role: .destructive) {
                Task {
                    guard let api = model.api else { return }
                    do {
                        let _: OKResponse = try await api.delete("/api/memory/note", query: ["path": path])
                        model.show("Deleted. Commit Home to record it.")
                        onDeleted()
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
            }
        } message: {
            Text("The file is removed from Home. Until you commit, git can bring it back.")
        }
    }
}

/// Wrapping row for metadata chips so long tags never break mid-word.
private struct MetaFlow: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                y += lineHeight + lineSpacing
                x = 0
                lineHeight = 0
            }
            x += size.width + spacing
            widest = max(widest, x - spacing)
            lineHeight = max(lineHeight, size.height)
        }
        return CGSize(width: min(widest, maxWidth), height: y + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, lineHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                y += lineHeight + lineSpacing
                x = bounds.minX
                lineHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

struct NoteDraft: Identifiable {
    var id = UUID()
    var path: String?
    var title = ""
    var body = ""
    var type = "note"
    var tags = ""

    init() {}

    init(_ note: Note) {
        path = note.path
        title = note.title
        body = note.body
        type = note.type
        tags = note.tags.joined(separator: ", ")
    }
}

private struct NoteEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: NoteDraft
    let onSaved: (String) -> Void
    @State private var error: String?
    @State private var saving = false
    @FocusState private var bodyFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text(draft.path == nil ? "New note" : "Edit note")
                    .font(SBFont.sectionTitle)
                    .foregroundStyle(Theme.ink)
                if let path = draft.path {
                    Text(path)
                        .font(SBFont.monoSmall)
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 16)

            VStack(alignment: .leading, spacing: 14) {
                fieldLabel("Title") {
                    SBTextField(placeholder: "What is this note about?", text: $draft.title)
                }
                HStack(alignment: .top, spacing: 10) {
                    fieldLabel("Type") {
                        SBTextField(placeholder: "note", text: $draft.type, monospace: true)
                    }
                    .frame(width: 160)
                    fieldLabel("Tags") {
                        SBTextField(placeholder: "Comma separated", text: $draft.tags)
                    }
                }
                fieldLabel("Body") {
                    TextEditor(text: $draft.body)
                        .font(SBFont.monoBody)
                        .foregroundStyle(Theme.ink)
                        .scrollContentBackground(.hidden)
                        .focused($bodyFocused)
                        .padding(8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
                        .overlay(
                            RoundedRectangle(cornerRadius: 8)
                                .stroke(bodyFocused ? Theme.accent.opacity(0.75) : Theme.border, lineWidth: 1)
                        )
                        .frame(maxHeight: .infinity)
                }
                Text("Saving is refused if the text contains a stored secret value or a token-shaped string.")
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink3)
                if let error { ErrorBanner(message: error) }
            }
            .padding(.horizontal, 22)
            .frame(maxHeight: .infinity)

            Rectangle().fill(Theme.border).frame(height: 1).padding(.top, 16)
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    SBKeycap(text: "⌘S")
                    Text("to save").font(SBFont.caption).foregroundStyle(Theme.ink3)
                }
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                Button(saving ? "Saving..." : "Save") { Task { await save() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut("s", modifiers: .command)
                    .disabled(draft.title.trimmingCharacters(in: .whitespaces).isEmpty || draft.body.trimmingCharacters(in: .whitespaces).isEmpty || saving)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .frame(width: 680, height: 580)
        .background(Theme.canvas)
    }

    @ViewBuilder private func fieldLabel(_ label: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(SBFont.captionMedium)
                .foregroundStyle(Theme.ink2)
            content()
        }
    }

    private func save() async {
        guard let api = model.api else { return }
        saving = true
        defer { saving = false }
        let body: JSONValue = [
            "title": .string(draft.title),
            "body": .string(draft.body),
            "type": .string(draft.type.isEmpty ? "note" : draft.type),
            "tags": .array(TextLists.split(draft.tags).map(JSONValue.string)),
        ]
        do {
            let saved: JSONValue
            if let path = draft.path {
                saved = try await api.put("/api/memory/note", query: ["path": path], body: body)
            } else {
                saved = try await api.post("/api/memory", body: body)
            }
            onSaved(saved["path"]?.stringValue ?? draft.path ?? "")
            model.show("Saved to Home")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
