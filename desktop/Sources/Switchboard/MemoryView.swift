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
                Picker("Type", selection: $type) {
                    Text("All types").tag("")
                    ForEach(types, id: \.self) { Text($0).tag($0) }
                }
                .labelsHidden()
                .frame(width: 130)
                Button {
                    editing = NoteDraft()
                } label: {
                    Label("New note", systemImage: "square.and.pencil")
                }
                .keyboardShortcut("n", modifiers: .command)
            }
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.ink3)
                TextField("Search memory (full text)", text: $query)
                    .textFieldStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
            .padding(.horizontal, 28)
            .padding(.bottom, 12)

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                HSplitView {
                    Group {
                        if list.results.isEmpty {
                            EmptyStateView(title: query.isEmpty ? "No notes" : "No matches", systemImage: "brain")
                        } else {
                            List(list.results, selection: $selection) { note in
                                NoteRow(note: note).tag(note.path)
                            }
                        }
                    }
                    .frame(minWidth: 320, idealWidth: 400, maxWidth: 520)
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
                    .frame(minWidth: 420, maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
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
        VStack(alignment: .leading, spacing: 3) {
            Text(note.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
            Text(note.preview).font(.caption).foregroundStyle(Theme.ink2).lineLimit(2)
            HStack(spacing: 6) {
                Tag(text: note.type)
                if let source = note.source { Text(source) }
                Spacer()
                Text(note.date)
            }
            .font(.caption)
            .foregroundStyle(Theme.ink3)
        }
        .padding(.vertical, 3)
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
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(note.title).font(.system(size: 20, weight: .semibold))
                            HStack(spacing: 6) {
                                Tag(text: note.type)
                                ForEach(note.tags, id: \.self) { Tag(text: "#\($0)") }
                                Text(note.date).font(.caption).foregroundStyle(Theme.ink3)
                                if let source = note.source { Text("· \(source)").font(.caption).foregroundStyle(Theme.ink3) }
                            }
                            Text(note.path).font(.system(size: 11, design: .monospaced)).foregroundStyle(Theme.ink3).textSelection(.enabled)
                        }
                        Spacer()
                        Button("Edit") { onEdit(note) }
                        Button(role: .destructive) { confirmingDelete = true } label: { Image(systemName: "trash") }
                            .help("Delete note")
                    }
                    Divider()
                    MarkdownText(source: note.body)
                }
                .padding(24)
                .frame(maxWidth: 820, alignment: .leading)
            } else if let error {
                ErrorBanner(message: error).padding(24)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(draft.path == nil ? "New note" : "Edit note").font(.headline)
            TextField("Title", text: $draft.title).textFieldStyle(.roundedBorder)
            HStack {
                TextField("Type", text: $draft.type).textFieldStyle(.roundedBorder).frame(width: 140)
                TextField("Tags, comma separated", text: $draft.tags).textFieldStyle(.roundedBorder)
            }
            TextEditor(text: $draft.body)
                .font(.system(size: 13, design: .monospaced))
                .padding(6)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border))
            Text("Saving is refused if the text contains a stored secret value or a token-shaped string.")
                .font(.caption)
                .foregroundStyle(Theme.ink3)
            if let error { ErrorBanner(message: error) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(saving ? "Saving…" : "Save") { Task { await save() } }
                    .keyboardShortcut("s", modifiers: .command)
                    .disabled(draft.title.trimmingCharacters(in: .whitespaces).isEmpty || draft.body.trimmingCharacters(in: .whitespaces).isEmpty || saving)
            }
        }
        .padding(20)
        .frame(width: 680, height: 560)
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
