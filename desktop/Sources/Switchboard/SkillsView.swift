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
                .buttonStyle(SBButtonStyle(.primary))
            }
            Rectangle().fill(Theme.border).frame(height: 1)
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let skills):
                let list = filter.isEmpty ? skills : skills.filter { $0.name.localizedCaseInsensitiveContains(filter) || $0.description.localizedCaseInsensitiveContains(filter) }
                SBSplitPane(masterWidth: 350) {
                    VStack(spacing: 0) {
                        HStack(spacing: 8) {
                            SBSearchBar(placeholder: "Filter skills", text: $filter)
                            Text("\(list.count)")
                                .font(SBFont.monoSmall)
                                .monospacedDigit()
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.horizontal, 12)
                        .padding(.top, 12)
                        .padding(.bottom, 8)
                        if list.isEmpty {
                            EmptyStateView(title: "No matches", systemImage: "magnifyingglass")
                        } else {
                            ScrollView {
                                LazyVStack(spacing: 2) {
                                    ForEach(list) { skill in
                                        SBListRow(selected: selection == skill.name) {
                                            selection = skill.name
                                        } content: {
                                            SkillRow(skill: skill)
                                        }
                                    }
                                }
                                .padding(.horizontal, 8)
                                .padding(.bottom, 8)
                            }
                        }
                    }
                    .background(Theme.canvas)
                } detail: {
                    Group {
                        if let skill = skills.first(where: { $0.name == selection }) {
                            SkillDetail(skill: skill).id(skill.name)
                        } else {
                            EmptyStateView(title: "Pick a skill", systemImage: "wand.and.stars")
                        }
                    }
                    .background(Theme.surface)
                }
            }
        }
        .background(Theme.canvas)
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

private struct SkillRow: View {
    let skill: Skill

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(skill.name)
                .font(SBFont.mono(12.5, weight: .medium))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
            if !skill.description.isEmpty {
                Text(skill.description)
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(2)
                    .lineSpacing(1.5)
            }
            if let v = skill.visibility {
                HStack(spacing: 10) {
                    Reach(label: "Hermes", on: v.hermes)
                    Reach(label: "Claude", on: v.claude)
                    Reach(label: "Codex", on: v.codex)
                }
                .padding(.top, 2)
            }
        }
    }
}

/// Small reach indicator: a filled dot when the harness sees the skill,
/// a hollow ring when it does not.
private struct Reach: View {
    let label: String
    let on: Bool

    var body: some View {
        HStack(spacing: 4) {
            Circle()
                .fill(on ? Theme.ok : Color.clear)
                .overlay(Circle().stroke(on ? Color.clear : Theme.borderStrong, lineWidth: 1))
                .frame(width: 6, height: 6)
            Text(label)
                .font(SBFont.monoMicro)
                .foregroundStyle(on ? Theme.ink2 : Theme.ink3)
        }
        .help(on ? "\(label) sees this skill" : "Not linked into \(label)")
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
    @FocusState private var editorFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(skill.name)
                        .font(SBFont.mono(16, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                        .lineLimit(1)
                        .textSelection(.enabled)
                    Text("skills/\(skill.name)/\(file)")
                        .font(SBFont.monoSmall)
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 8)
                if skill.files.count > 1 {
                    SBMenuPicker(
                        label: "File",
                        icon: "doc",
                        options: skill.files.map { (value: $0, title: $0) },
                        selection: $file
                    )
                    .disabled(editing)
                }
                if editing {
                    Button("Cancel") {
                        text = loaded?.content ?? ""
                        editing = false
                    }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                    Button("Save") { Task { await save() } }
                        .buttonStyle(SBButtonStyle(.primary))
                        .keyboardShortcut("s", modifiers: .command)
                        .disabled(text == loaded?.content)
                } else {
                    Button {
                        editing = true
                    } label: {
                        Label("Edit", systemImage: "pencil")
                    }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .disabled(loaded == nil)
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 14)
            if let error { ErrorBanner(message: error).padding(.horizontal, 24).padding(.bottom, 10) }
            Rectangle().fill(Theme.border).frame(height: 1)
            if loaded == nil {
                if error == nil { LoadingView() } else { Spacer() }
            } else if editing {
                TextEditor(text: $text)
                    .font(SBFont.mono(12.5))
                    .foregroundStyle(Theme.ink)
                    .scrollContentBackground(.hidden)
                    .focused($editorFocused)
                    .padding(10)
                    .background(Theme.canvas, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8)
                            .stroke(editorFocused ? Theme.accent.opacity(0.6) : Theme.border, lineWidth: 1)
                    )
                    .padding(16)
                    .onAppear { editorFocused = true }
            } else if file.hasSuffix(".md") {
                ScrollView {
                    MarkdownText(source: text)
                        .padding(28)
                        .frame(maxWidth: 780, alignment: .leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                ScrollView([.vertical, .horizontal]) {
                    Text(text)
                        .font(SBFont.monoBody)
                        .foregroundStyle(Theme.ink)
                        .lineSpacing(2)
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
    @FocusState private var descFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("New skill")
                .font(SBFont.sectionTitle)
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 22)
                .padding(.top, 20)
                .padding(.bottom, 16)

            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Name").font(SBFont.captionMedium).foregroundStyle(Theme.ink2)
                    SBTextField(placeholder: "lowercase, digits, . _ -", text: $name, monospace: true)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Description").font(SBFont.captionMedium).foregroundStyle(Theme.ink2)
                    TextField("When should an agent use it?", text: $description, axis: .vertical)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink)
                        .textFieldStyle(.plain)
                        .lineLimit(2...4)
                        .focused($descFocused)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7.5)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 7))
                        .overlay(
                            RoundedRectangle(cornerRadius: 7)
                                .stroke(descFocused ? Theme.accent.opacity(0.75) : Theme.border, lineWidth: 1)
                        )
                }
                HStack(spacing: 4) {
                    Text("Creates")
                    Text("skills/\(name.isEmpty ? "<name>" : name)/SKILL.md")
                        .font(SBFont.monoSmall)
                        .foregroundStyle(Theme.ink2)
                    Text("in Home. Harnesses pick it up on their next sync.")
                }
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink3)
                if let error { ErrorBanner(message: error) }
            }
            .padding(.horizontal, 22)

            Rectangle().fill(Theme.border).frame(height: 1).padding(.top, 18)
            HStack(spacing: 8) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                Button("Create") { Task { await create() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(name.isEmpty || description.isEmpty)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .frame(width: 480)
        .background(Theme.canvas)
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
