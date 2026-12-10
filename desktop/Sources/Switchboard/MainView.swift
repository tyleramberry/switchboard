import SwiftUI
import SwitchboardCore

/// Frameless app shell: custom sidebar, detail canvas and the floating
/// ⌘K command palette overlay.
struct MainView: View {
    @Environment(AppModel.self) private var model
    @State private var showingPalette = false

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                Sidebar(openPalette: openPalette)
                    .frame(width: 228)
                    .frame(maxHeight: .infinity)
                    .background(Theme.sidebar)
                    .overlay(alignment: .trailing) {
                        Rectangle().fill(Theme.border).frame(width: 1)
                    }

                detail
                    .padding(.top, 8)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.canvas)
            }
            .ignoresSafeArea(.container, edges: .top)

            if showingPalette {
                paletteOverlay
                    .transition(.opacity)
                    .zIndex(10)
            }
        }
        .animation(.easeOut(duration: 0.14), value: showingPalette)
    }

    @ViewBuilder private var detail: some View {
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

    private var paletteOverlay: some View {
        ZStack(alignment: .top) {
            Rectangle()
                .fill(Color.black.opacity(0.24))
                .background(.ultraThinMaterial.opacity(0.35))
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { closePalette() }

            CommandPaletteView(onClose: closePalette)
                .padding(.top, 110)
                .transition(.scale(scale: 0.98, anchor: .top).combined(with: .opacity))
        }
    }

    private func openPalette() {
        showingPalette = true
    }

    private func closePalette() {
        showingPalette = false
    }
}

// MARK: - Sidebar

private struct NavGroup: Identifiable {
    let title: String
    let sections: [AppSection]
    var id: String { title }
}

private struct Sidebar: View {
    @Environment(AppModel.self) private var model
    let openPalette: () -> Void
    @Namespace private var ns

    private let groups: [NavGroup] = [
        NavGroup(title: "Workspace", sections: [.dashboard, .inbox, .todos]),
        NavGroup(title: "Knowledge", sections: [.memory, .handoffs, .skills]),
        NavGroup(title: "System", sections: [.secrets, .harnesses, .activity]),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            brand
                .padding(.top, 36)
                .padding(.leading, 18)
                .padding(.trailing, 16)

            SearchTrigger(action: openPalette)
                .padding(.horizontal, 8)
                .padding(.top, 14)
                .padding(.bottom, 10)

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(groups) { group in
                        VStack(alignment: .leading, spacing: 1) {
                            Text(group.title.uppercased())
                                .font(SBFont.micro)
                                .tracking(0.8)
                                .foregroundStyle(Theme.ink3)
                                .padding(.horizontal, 10)
                                .padding(.bottom, 5)
                            ForEach(group.sections) { section in
                                NavItem(
                                    section: section,
                                    count: badge(for: section),
                                    active: (model.section ?? .dashboard) == section,
                                    namespace: ns
                                ) {
                                    withAnimation(.spring(response: 0.26, dampingFraction: 0.88)) {
                                        model.section = section
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 8)
                .padding(.top, 6)
                .padding(.bottom, 12)
            }

            HomeFooter()
        }
    }

    private var brand: some View {
        HStack(spacing: 9) {
            BrandMark(size: 18)
            Text("Switchboard")
                .font(SBFont.sans(14.5, weight: .semibold))
                .tracking(-0.2)
                .foregroundStyle(Theme.ink)
            Spacer(minLength: 0)
            Circle()
                .fill(Theme.ok)
                .frame(width: 6, height: 6)
                .overlay(Circle().stroke(Theme.ok.opacity(0.25), lineWidth: 3))
                .help("Connected")
        }
    }

    private func badge(for section: AppSection) -> Int {
        switch section {
        case .inbox: return model.inboxOpen
        case .todos: return model.todosOpen
        default: return 0
        }
    }
}

private struct SearchTrigger: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Theme.ink3)
                Text("Search or jump to...")
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink3)
                Spacer(minLength: 0)
                SBKeycap(text: "⌘K")
            }
            .padding(.leading, 10)
            .padding(.trailing, 6)
            .padding(.vertical, 6)
            .background(hovering ? Theme.surfaceElevated : Theme.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(hovering ? Theme.borderStrong : Theme.border, lineWidth: 1)
            )
            .shadow(color: Theme.shadow, radius: 1, y: 0.5)
            .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .keyboardShortcut("k", modifiers: .command)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
    }
}

private struct NavItem: View {
    let section: AppSection
    let count: Int
    let active: Bool
    let namespace: Namespace.ID
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: section.icon)
                    .font(.system(size: 12.5, weight: active ? .semibold : .medium))
                    .foregroundStyle(active ? Theme.ink : Theme.ink3)
                    .frame(width: 17)
                Text(section.title)
                    .font(active ? SBFont.bodyMedium : SBFont.sans(13, weight: .regular))
                    .foregroundStyle(active ? Theme.ink : Theme.ink2)
                Spacer(minLength: 0)
                if count > 0 {
                    Text("\(count)")
                        .font(SBFont.monoMicro)
                        .monospacedDigit()
                        .foregroundStyle(active ? Theme.ink2 : Theme.ink3)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(active ? Theme.surface2 : Theme.surfaceHover.opacity(0.7), in: Capsule())
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background {
                if active {
                    RoundedRectangle(cornerRadius: 7)
                        .fill(Theme.surfaceElevated)
                        .overlay(RoundedRectangle(cornerRadius: 7).stroke(Theme.borderStrong.opacity(0.85), lineWidth: 1))
                        .shadow(color: Theme.shadow, radius: 2, y: 0.5)
                        .matchedGeometryEffect(id: "nav-active", in: namespace)
                } else if hovering {
                    RoundedRectangle(cornerRadius: 7)
                        .fill(Theme.surfaceHover.opacity(0.6))
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 7))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.1), value: hovering)
    }
}

// MARK: - Footer

/// Home path, uncommitted-change count and the Commit button. Home commits
/// only ever happen from here, like the Web UI's "Commit changes".
private struct HomeFooter: View {
    @Environment(AppModel.self) private var model
    @State private var showingCommit = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let git = model.git, git.repo {
                HStack(spacing: 7) {
                    Circle()
                        .fill(git.clean ? Theme.ok : Theme.warn)
                        .frame(width: 6, height: 6)
                    Text(git.clean ? "Home committed" : "\(git.changes.count) uncommitted")
                        .font(SBFont.captionMedium)
                        .foregroundStyle(Theme.ink2)
                    Spacer(minLength: 0)
                    if !git.clean {
                        Button("Commit") { showingCommit = true }
                            .buttonStyle(SBButtonStyle(.secondary, size: .small))
                    }
                }
                .frame(minHeight: 24)
            }
            HStack(spacing: 2) {
                Text(model.home.displayPath)
                    .font(SBFont.monoSmall)
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                Spacer(minLength: 4)
                SBIconButton(systemImage: "folder", help: "Reveal Home in Finder", size: 24) {
                    model.revealHome()
                }
                SBIconButton(systemImage: "arrow.up.right.square", help: "Open in Browser", size: 24) {
                    model.openWebUI()
                }
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, 12)
        .padding(.top, 12)
        .padding(.bottom, 12)
        .overlay(alignment: .top) {
            Rectangle().fill(Theme.border).frame(height: 1)
        }
        .sheet(isPresented: $showingCommit) { CommitSheet() }
    }
}

// MARK: - Commit sheet

struct CommitSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var message = ""
    @State private var error: String?
    @State private var saving = false

    private var canSave: Bool {
        !message.trimmingCharacters(in: .whitespaces).isEmpty && !saving
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Commit Home")
                        .font(SBFont.sectionTitle)
                        .tracking(-0.2)
                        .foregroundStyle(Theme.ink)
                    Text("Record these changes in the Home git history.")
                        .font(SBFont.caption)
                        .foregroundStyle(Theme.ink3)
                }
                Spacer()
                if let git = model.git {
                    Text("\(git.changes.count) file\(git.changes.count == 1 ? "" : "s")")
                        .font(SBFont.monoSmall)
                        .monospacedDigit()
                        .foregroundStyle(Theme.ink3)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 18)
            .padding(.bottom, 14)

            if let git = model.git, !git.changes.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(git.changes.enumerated()), id: \.offset) { index, change in
                            HStack(spacing: 10) {
                                Text(change.status)
                                    .font(SBFont.monoMicro)
                                    .foregroundStyle(statusColor(change.status))
                                    .frame(width: 22, alignment: .leading)
                                Text(change.path)
                                    .font(SBFont.monoSmall)
                                    .foregroundStyle(Theme.ink2)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 5)
                            if index < git.changes.count - 1 {
                                Rectangle().fill(Theme.hairline).frame(height: 1)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
                .frame(maxHeight: 190)
                .background(Theme.surface2.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                .padding(.horizontal, 20)
                .padding(.bottom, 14)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Message")
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink2)
                SBTextField(placeholder: "What changed?", text: $message) {
                    Task { await save() }
                }
            }
            .padding(.horizontal, 20)

            if let error {
                ErrorBanner(message: error)
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
            }

            HStack(spacing: 8) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                Button(saving ? "Committing" : "Commit") { Task { await save() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSave)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .background(Theme.surface2.opacity(0.35))
            .overlay(alignment: .top) {
                Rectangle().fill(Theme.border).frame(height: 1)
            }
            .padding(.top, 18)
        }
        .frame(width: 500)
        .background(Theme.surfaceElevated)
    }

    private func statusColor(_ status: String) -> Color {
        let s = status.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("A") || s == "??" { return Theme.ok }
        if s.hasPrefix("D") { return Theme.danger }
        return Theme.warn
    }

    private func save() async {
        guard canSave else { return }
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
