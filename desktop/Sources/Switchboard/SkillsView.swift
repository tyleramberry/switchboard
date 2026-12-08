import SwiftUI
import SwitchboardCore

struct SkillsView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<[Skill]> = .loading
    @State private var selection: Skill.ID?
    @State private var filter = ""
    @State private var creating = false

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Skills", subtitle: "One folder in Home, linked into every harness") {
                Button {
                    creating = true
                } label: {
                    Label("New skill", systemImage: "plus")
                }
            }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let skills):
                let list = filter.isEmpty ? skills : skills.filter { $0.name.localizedCaseInsensitiveContains(filter) || $0.description.localizedCaseInsensitiveContains(filter) }
                HSplitView {
                    VStack(spacing: 0) {
                        TextField("Filter", text: $filter)
                            .textFieldStyle(.roundedBorder)
                            .padding(10)
                        List(list, selection: $selection) { skill in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(skill.name).font(.system(size: 13, weight: .medium, design: .monospaced))
                                Text(skill.description).font(.caption).foregroundStyle(Theme.ink2).lineLimit(2)
                                if let v = skill.visibility {
                                    HStack(spacing: 8) {
                                        Reach(label: "Hermes", on: v.hermes)
                                        Reach(label: "Claude", on: v.claude)
                                        Reach(label: "Codex", on: v.codex)
                                    }
                                }
                            }
                            .padding(.vertical, 3)
                            .tag(skill.name)
                        }
                    }
                    .frame(minWidth: 300, idealWidth: 380, maxWidth: 480)
                    Group {
                        if let skill = skills.first(where: { $0.name == selection }) {
                            SkillDetail(skill: skill).id(skill.name)
                        } else {
                            EmptyStateView(title: "Pick a skill", systemImage: "wand.and.stars")
                        }
                    }
                    .frame(minWidth: 460, maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .task(id: model.reloadToken) { await load() }
        .sheet(isPresented: $creating) {
            NewSkillSheet { name in
                selection = name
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

    private func load() async {
        guard let api = model.api else { return }
        do {
            let skills: [Skill] = try await api.get("/api/skills")
            state = .ready(skills)
            if selection == nil { selection = skills.first?.name }
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}

private struct Reach: View {
    let label: String
    let on: Bool

    var body: some View {
        Label(label, systemImage: on ? "checkmark" : "minus")
            .font(.system(size: 10.5))
            .foregroundStyle(on ? Theme.ok : Theme.ink3)
    }
}

private struct SkillDetail: View {
    @Environment(AppModel.self) private var model
    let skill: Skill
    @State private var file = "SKILL.md"
    @State private var loaded: SkillFile?
    @State private var text = ""
    @State private var editing = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(skill.name).font(.system(size: 18, weight: .semibold, design: .monospaced))
                Spacer()
                if skill.files.count > 1 {
                    Picker("File", selection: $file) {
                        ForEach(skill.files, id: \.self) { Text($0).tag($0) }
                    }
                    .frame(maxWidth: 240)
                }
                if editing {
                    Button("Cancel") {
                        text = loaded?.content ?? ""
                        editing = false
                    }
                    Button("Save") { Task { await save() } }
                        .keyboardShortcut("s", modifiers: .command)
                        .disabled(text == loaded?.content)
                } else {
                    Button("Edit") { editing = true }
                        .disabled(loaded == nil)
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 14)
            if let error { ErrorBanner(message: error).padding(.horizontal, 24).padding(.bottom, 8) }
            Divider()
            if loaded == nil {
                LoadingView()
            } else if editing {
                TextEditor(text: $text)
                    .font(.system(size: 12.5, design: .monospaced))
                    .padding(12)
            } else if file.hasSuffix(".md") {
                ScrollView {
                    MarkdownText(source: text)
                        .padding(24)
                        .frame(maxWidth: 820, alignment: .leading)
                }
            } else {
                ScrollView {
                    Text(text)
                        .font(.system(size: 12, design: .monospaced))
                        .textSelection(.enabled)
                        .padding(24)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .task(id: file) { await load() }
    }

    private func load() async {
        guard let api = model.api else { return }
        loaded = nil
        editing = false
        do {
            let f: SkillFile = try await api.get("/api/skills/\(skill.name)", query: ["file": file])
            loaded = f
            text = f.content
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func save() async {
        guard let api = model.api else { return }
        do {
            let _: JSONValue = try await api.put("/api/skills/\(skill.name)", body: ["file": .string(file), "content": .string(text)])
            loaded?.content = text
            editing = false
            error = nil
            model.show("Saved \(skill.name)/\(file)")
            model.reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct NewSkillSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let onCreated: (String) -> Void
    @State private var name = ""
    @State private var description = ""
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New skill").font(.headline)
            TextField("name (lowercase, digits, . _ -)", text: $name)
                .textFieldStyle(.roundedBorder)
                .font(.system(.body, design: .monospaced))
            TextField("When should an agent use it?", text: $description, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(2...4)
            Text("Creates skills/\(name.isEmpty ? "<name>" : name)/SKILL.md in Home. Harnesses pick it up on their next sync.")
                .font(.caption)
                .foregroundStyle(Theme.ink3)
            if let error { ErrorBanner(message: error) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Create") { Task { await create() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(name.isEmpty || description.isEmpty)
            }
        }
        .padding(20)
        .frame(width: 460)
    }

    private func create() async {
        guard let api = model.api else { return }
        do {
            let _: JSONValue = try await api.post("/api/skills", body: ["name": .string(name), "description": .string(description)])
            onCreated(name)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
