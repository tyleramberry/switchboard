import SwiftUI
import SwitchboardCore

/// Cmd+K jump palette: every section, every memory note and handoff, and
/// every skill. Up/Down move the selection, Return opens it, Escape closes.
/// Mirrors the Web UI's "Jump to" palette. Opening a note or skill sets
/// `model.pendingTarget` so the destination screen selects it on appear.
/// Presented by MainView as a floating overlay, so it closes via `onClose`.
struct CommandPaletteView: View {
    @Environment(AppModel.self) private var model
    var onClose: () -> Void = {}

    private enum Action {
        case section(AppSection)
        case note(String)
        case skill(String)
    }

    private struct Item: Identifiable {
        let id: String
        let label: String
        let detail: String?
        let kind: String
        let group: String
        let icon: String
        let action: Action
    }

    @State private var query = ""
    @State private var notes: [NoteSummary] = []
    @State private var skills: [Skill] = []
    @State private var selection = 0
    @State private var hoverEnabled = false
    @FocusState private var focused: Bool

    var body: some View {
        let items = self.items
        VStack(spacing: 0) {
            searchField
            Rectangle().fill(Theme.border).frame(height: 1)
            resultList(items)
                .frame(maxHeight: .infinity)
            footer
        }
        .frame(width: 580, height: 440)
        .background(Theme.surfaceElevated, in: RoundedRectangle(cornerRadius: 14))
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.borderStrong, lineWidth: 1))
        .shadow(color: Theme.modalShadow, radius: 40, y: 18)
        .shadow(color: Theme.shadow, radius: 2, y: 1)
        .task { await load() }
        .onAppear { focused = true }
        .onChange(of: query) { _, _ in selection = 0 }
        .onKeyPress(.downArrow) {
            guard !items.isEmpty else { return .ignored }
            hoverEnabled = false
            selection = min(selection + 1, items.count - 1)
            return .handled
        }
        .onKeyPress(.upArrow) {
            guard !items.isEmpty else { return .ignored }
            hoverEnabled = false
            selection = max(selection - 1, 0)
            return .handled
        }
        .onKeyPress(.return) {
            guard items.indices.contains(selection) else { return .ignored }
            select(items[selection])
            return .handled
        }
        .onKeyPress(.escape) {
            onClose()
            return .handled
        }
        .onExitCommand { onClose() }
    }

    // MARK: Search

    private var searchField: some View {
        HStack(spacing: 11) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .regular))
                .foregroundStyle(Theme.ink3)
            TextField("Search sections, notes and skills", text: $query)
                .textFieldStyle(.plain)
                .font(SBFont.sans(15, weight: .regular))
                .foregroundStyle(Theme.ink)
                .focused($focused)
                .onSubmit {
                    let items = self.items
                    if items.indices.contains(selection) { select(items[selection]) }
                }
            SBKeycap(text: "esc")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 15)
    }

    // MARK: Results

    @ViewBuilder private func resultList(_ items: [Item]) -> some View {
        if items.isEmpty {
            VStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 18, weight: .light))
                    .foregroundStyle(Theme.ink3)
                Text("No results for \u{201C}\(query)\u{201D}")
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink3)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            if index == 0 || items[index - 1].group != item.group {
                                Text(item.group.uppercased())
                                    .font(SBFont.micro)
                                    .tracking(0.8)
                                    .foregroundStyle(Theme.ink3)
                                    .padding(.horizontal, 10)
                                    .padding(.top, index == 0 ? 4 : 12)
                                    .padding(.bottom, 4)
                            }
                            Button {
                                select(item)
                            } label: {
                                row(item, selected: index == selection)
                            }
                            .buttonStyle(.plain)
                            .id(item.id)
                            .onContinuousHover { phase in
                                if case .active = phase {
                                    if hoverEnabled { selection = index }
                                    hoverEnabled = true
                                }
                            }
                        }
                    }
                    .padding(8)
                }
                .scrollIndicators(.never)
                .onChange(of: selection) { _, newValue in
                    guard items.indices.contains(newValue) else { return }
                    proxy.scrollTo(items[newValue].id)
                }
            }
        }
    }

    private func row(_ item: Item, selected: Bool) -> some View {
        HStack(spacing: 11) {
            Image(systemName: item.icon)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(selected ? Theme.ink : Theme.ink2)
                .frame(width: 24, height: 24)
                .background(selected ? Theme.surfaceElevated : Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border, lineWidth: 1))
            VStack(alignment: .leading, spacing: 1) {
                Text(item.label)
                    .font(SBFont.bodyMedium)
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                if let detail = item.detail {
                    Text(detail)
                        .font(SBFont.monoMicro)
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            Spacer(minLength: 8)
            if selected {
                Image(systemName: "return")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
            Text(item.kind)
                .font(SBFont.captionMedium)
                .foregroundStyle(Theme.ink3)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(selected ? Theme.selection : Color.clear, in: RoundedRectangle(cornerRadius: 8))
        .contentShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 14) {
            hint(keys: ["↑", "↓"], label: "navigate")
            hint(keys: ["↵"], label: "open")
            hint(keys: ["esc"], label: "close")
            Spacer()
            HStack(spacing: 6) {
                BrandMark(size: 11)
                Text("Switchboard")
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Theme.surface2.opacity(0.45))
        .overlay(alignment: .top) {
            Rectangle().fill(Theme.border).frame(height: 1)
        }
    }

    private func hint(keys: [String], label: String) -> some View {
        HStack(spacing: 4) {
            ForEach(keys, id: \.self) { SBKeycap(text: $0) }
            Text(label)
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink3)
                .padding(.leading, 2)
        }
    }

    // MARK: Data

    private var items: [Item] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        func match(_ s: String) -> Bool { q.isEmpty || s.lowercased().contains(q) }

        var out: [Item] = []
        out += AppSection.allCases.filter { match($0.title) }.map { section in
            Item(id: "section-\(section.rawValue)", label: section.title, detail: nil,
                 kind: "Section", group: "Go to", icon: section.icon, action: .section(section))
        }
        out += notes.filter { match($0.title) || match($0.path) }.prefix(12).map { note in
            let isHandoff = note.type == "handoff"
            return Item(id: "note-\(note.path)",
                        label: note.title.isEmpty ? note.path : note.title,
                        detail: note.title.isEmpty ? nil : note.path,
                        kind: isHandoff ? "Handoff" : "Note",
                        group: "Memory",
                        icon: isHandoff ? "arrow.left.arrow.right" : "doc.text",
                        action: .note(note.path))
        }
        out += skills.filter { match($0.name) }.prefix(8).map { skill in
            Item(id: "skill-\(skill.name)", label: skill.name, detail: nil,
                 kind: "Skill", group: "Skills", icon: "wand.and.stars", action: .skill(skill.name))
        }
        return out
    }

    private func select(_ item: Item) {
        switch item.action {
        case .section(let section): model.section = section
        case .note(let path): model.pendingTarget = path; model.section = .memory
        case .skill(let name): model.pendingTarget = name; model.section = .skills
        }
        onClose()
    }

    private func load() async {
        guard let api = model.api else { return }
        if let list: MemoryList = try? await api.get("/api/memory") { notes = list.results }
        if let list: [Skill] = try? await api.get("/api/skills") { skills = list }
    }
}
