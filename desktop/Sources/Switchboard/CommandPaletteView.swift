import SwiftUI
import SwitchboardCore

/// Cmd+K jump palette: every section, every memory note and handoff, and
/// every skill. Up/Down move the selection, Return opens it, Escape closes.
/// Mirrors the Web UI's "Jump to" palette. Opening a note or skill sets
/// `model.pendingTarget` so the destination screen selects it on appear.
struct CommandPaletteView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    private enum Action {
        case section(AppSection)
        case note(String)
        case skill(String)
    }

    private struct Item: Identifiable {
        let id: String
        let label: String
        let kind: String
        let icon: String
        let action: Action
    }

    @State private var query = ""
    @State private var notes: [NoteSummary] = []
    @State private var skills: [Skill] = []
    @State private var selection = 0
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            searchField
            Divider()
            resultList
        }
        .frame(width: 560, height: 420)
        .background(Theme.surface)
        .task { await load() }
        .onAppear { focused = true }
        .onKeyPress(.downArrow) {
            guard !items.isEmpty else { return .ignored }
            selection = min(selection + 1, items.count - 1)
            return .handled
        }
        .onKeyPress(.upArrow) {
            guard !items.isEmpty else { return .ignored }
            selection = max(selection - 1, 0)
            return .handled
        }
        .onKeyPress(.return) {
            guard items.indices.contains(selection) else { return .ignored }
            select(items[selection])
            return .handled
        }
        .onKeyPress(.escape) {
            dismiss()
            return .handled
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.ink3)
            TextField("Jump to a section or note", text: $query)
                .textFieldStyle(.plain)
                .focused($focused)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    @ViewBuilder private var resultList: some View {
        if items.isEmpty {
            VStack {
                Spacer()
                Text("No results").foregroundStyle(Theme.ink3)
                Spacer()
            }
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            Button {
                                select(item)
                            } label: {
                                row(item, selected: index == selection)
                            }
                            .buttonStyle(.plain)
                            .id(item.id)
                            .onHover { inside in
                                if inside { selection = index }
                            }
                        }
                    }
                    .padding(6)
                }
                .onChange(of: selection) { _, newValue in
                    guard items.indices.contains(newValue) else { return }
                    proxy.scrollTo(items[newValue].id)
                }
            }
        }
    }

    private func row(_ item: Item, selected: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: item.icon)
                .foregroundStyle(Theme.ink3)
                .frame(width: 18)
            Text(item.label)
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
            Spacer()
            Text(item.kind)
                .font(.system(size: 11))
                .foregroundStyle(Theme.ink3)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(selected ? Theme.surface2 : Color.clear, in: RoundedRectangle(cornerRadius: 6))
        .contentShape(RoundedRectangle(cornerRadius: 6))
    }

    private var items: [Item] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        func match(_ s: String) -> Bool { q.isEmpty || s.lowercased().contains(q) }

        var out: [Item] = []
        out += AppSection.allCases.filter { match($0.title) }.map { section in
            Item(id: "section-\(section.rawValue)", label: section.title, kind: "Section", icon: section.icon, action: .section(section))
        }
        out += notes.filter { match($0.title) || match($0.path) }.prefix(12).map { note in
            Item(id: "note-\(note.path)",
                 label: note.title.isEmpty ? note.path : note.title,
                 kind: note.type == "handoff" ? "Handoff" : "Note",
                 icon: "brain",
                 action: .note(note.path))
        }
        out += skills.filter { match($0.name) }.prefix(8).map { skill in
            Item(id: "skill-\(skill.name)", label: skill.name, kind: "Skill", icon: "wand.and.stars", action: .skill(skill.name))
        }
        return out
    }

    private func select(_ item: Item) {
        switch item.action {
        case .section(let section): model.section = section
        case .note(let path): model.pendingTarget = path; model.section = .memory
        case .skill(let name): model.pendingTarget = name; model.section = .skills
        }
        dismiss()
    }

    private func load() async {
        guard let api = model.api else { return }
        if let list: MemoryList = try? await api.get("/api/memory") { notes = list.results }
        if let list: [Skill] = try? await api.get("/api/skills") { skills = list }
    }
}
