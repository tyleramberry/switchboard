import SwiftUI
import SwitchboardCore

struct MainView: View {
    @Environment(AppModel.self) private var model
    @State private var showingPalette = false

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            List(selection: $model.section) {
                ForEach(AppSection.allCases) { section in
                    Label(section.title, systemImage: section.icon)
                        .badge(badge(for: section))
                        .tag(section)
                }
            }
            .navigationSplitViewColumnWidth(min: 200, ideal: 220)
            .safeAreaInset(edge: .top) {
                VStack(spacing: 6) {
                    HStack(spacing: 9) {
                        BrandMark()
                        Text("Switchboard").font(.system(size: 14, weight: .semibold))
                        Spacer()
                    }
                    Button {
                        showingPalette = true
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .foregroundStyle(Theme.ink3)
                            Text("Jump to...")
                                .foregroundStyle(Theme.ink2)
                            Spacer()
                            Text("⌘K")
                                .font(.system(size: 11))
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border))
                        .contentShape(RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut("k", modifiers: .command)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
            }
            .safeAreaInset(edge: .bottom) { HomeFooter() }
        } detail: {
            Group {
                switch model.section ?? .dashboard {
                case .dashboard: DashboardView()
                case .inbox: InboxScreen()
                case .todos: TodosView()
                case .memory: MemoryView()
                case .handoffs: HandoffsView()
                case .skills: SkillsView()
                case .secrets: SecretsView()
                case .harnesses: HarnessesView()
                case .activity: ActivityView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.canvas)
        }
        .sheet(isPresented: $showingPalette) { CommandPaletteView() }
    }

    private func badge(for section: AppSection) -> Int {
        switch section {
        case .inbox: return model.inboxOpen
        case .todos: return model.todosOpen
        default: return 0
        }
    }
}

/// Home path, uncommitted-change count and the Commit button. Home commits
/// only ever happen from here, like the Web UI's "Commit changes".
private struct HomeFooter: View {
    @Environment(AppModel.self) private var model
    @State private var showingCommit = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            if let git = model.git, git.repo {
                HStack {
                    if git.clean {
                        Label("Home is committed", systemImage: "checkmark.circle")
                            .foregroundStyle(Theme.ok)
                    } else {
                        Label("\(git.changes.count) uncommitted", systemImage: "circle.dashed")
                            .foregroundStyle(Theme.warn)
                        Spacer()
                        Button("Commit…") { showingCommit = true }
                            .controlSize(.small)
                    }
                }
                .font(.caption)
            }
            HStack {
                Text(model.home.displayPath)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer()
                Button {
                    model.revealHome()
                } label: {
                    Image(systemName: "folder")
                }
                .buttonStyle(.borderless)
                .help("Reveal Home in Finder")
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
        .sheet(isPresented: $showingCommit) { CommitSheet() }
    }
}

struct CommitSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var message = ""
    @State private var error: String?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Commit Home").font(.headline)
            if let git = model.git {
                ScrollView {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(git.changes, id: \.self) { change in
                            HStack(spacing: 8) {
                                Text(change.status)
                                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(Theme.warn)
                                    .frame(width: 22, alignment: .leading)
                                Text(change.path)
                                    .font(.system(size: 12, design: .monospaced))
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 180)
                .padding(10)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
            }
            TextField("What changed?", text: $message)
                .textFieldStyle(.roundedBorder)
                .onSubmit { Task { await save() } }
            if let error { ErrorBanner(message: error) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(saving ? "Committing…" : "Commit") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(message.trimmingCharacters(in: .whitespaces).isEmpty || saving)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    private func save() async {
        guard !message.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        saving = true
        defer { saving = false }
        do {
            let sha = try await model.commit(message: message)
            model.show("Committed \(sha)")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
