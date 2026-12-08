import SwiftUI
import SwitchboardCore

struct DashboardView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<Dashboard> = .loading

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Dashboard", subtitle: model.home.displayPath) {
                Button { model.reload() } label: { Image(systemName: "arrow.clockwise") }
                    .help("Reload (⌘R)")
            }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let dashboard): content(dashboard)
            }
        }
        .task(id: model.reloadToken) { await load() }
    }

    private func content(_ d: Dashboard) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                    StatTile(label: "Decisions waiting", value: d.counts.inbox, icon: "tray", tone: d.counts.inbox > 0 ? .accent : .neutral) { model.section = .inbox }
                    StatTile(label: "Open to-dos", value: model.todosOpen, icon: "checklist") { model.section = .todos }
                    StatTile(label: "Notes", value: d.counts.notes, icon: "brain") { model.section = .memory }
                    StatTile(label: "Handoffs", value: d.counts.handoffs, icon: "arrow.left.arrow.right") { model.section = .handoffs }
                    StatTile(label: "Skills", value: d.counts.skills, icon: "wand.and.stars") { model.section = .skills }
                    StatTile(label: "Secrets", value: d.counts.secrets, icon: "key") { model.section = .secrets }
                    StatTile(label: "Harnesses installed", value: d.counts.harnesses, icon: "puzzlepiece.extension") { model.section = .harnesses }
                }

                HStack(alignment: .top, spacing: 12) {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionHeader(title: "Needs attention", trailing: d.attention.isEmpty ? nil : "\(d.attention.count)")
                            if d.attention.isEmpty {
                                Label("Nothing needs you right now.", systemImage: "checkmark.circle")
                                    .foregroundStyle(Theme.ok)
                            }
                            ForEach(d.attention, id: \.self) { item in
                                Button { open(item) } label: {
                                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                                        Image(systemName: icon(for: item.kind))
                                            .foregroundStyle(item.kind == "inbox" ? Theme.accent : Theme.warn)
                                            .frame(width: 16)
                                        Text(item.message)
                                            .foregroundStyle(Theme.ink)
                                            .multilineTextAlignment(.leading)
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption)
                                            .foregroundStyle(Theme.ink3)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)

                    Card {
                        VStack(alignment: .leading, spacing: 12) {
                            SectionHeader(title: "Health")
                            HealthRow(label: "Secrets manifest", value: pinLabel(d.pin), tone: d.pin == "pinned" ? .ok : d.pin == "tampered" ? .danger : .warn)
                            HealthRow(
                                label: "Home git",
                                value: !d.git.repo ? "not a repo" : d.git.clean ? "committed" : "\(d.git.changes.count) uncommitted",
                                tone: !d.git.repo ? .warn : d.git.clean ? .ok : .warn
                            )
                            HealthRow(
                                label: "Doctor",
                                value: d.doctor.isEmpty ? "no findings" : "\(d.doctor.count) finding\(d.doctor.count == 1 ? "" : "s")",
                                tone: d.doctor.contains { $0.severity == "error" } ? .danger : d.doctor.isEmpty ? .ok : .warn
                            )
                            ForEach(d.doctor, id: \.self) { finding in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(finding.message).font(.callout).foregroundStyle(Theme.severity(finding.severity))
                                    if let hint = finding.hint, !hint.isEmpty {
                                        Text(hint).font(.caption).foregroundStyle(Theme.ink3)
                                    }
                                }
                            }
                            HealthRow(label: "Server", value: model.ownsServer ? "started by app" : "attached", tone: .ok)
                        }
                    }
                    .frame(width: 320)
                }
            }
            .padding(.horizontal, 28)
            .padding(.bottom, 28)
        }
    }

    private func load() async {
        guard let api = model.api else { return }
        if state.value == nil { state = .loading }
        do {
            state = .ready(try await api.get("/api/dashboard"))
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func pinLabel(_ pin: String) -> String {
        switch pin {
        case "pinned": return "pinned"
        case "tampered": return "changed since pinned"
        case "unpinned": return "not pinned"
        default: return pin
        }
    }

    private func icon(for kind: String) -> String {
        switch kind {
        case "inbox": return "tray.full"
        case "duplicate": return "doc.on.doc"
        case "secret": return "key"
        case "skill": return "wand.and.stars"
        case "harness": return "puzzlepiece.extension"
        default: return "exclamationmark.triangle"
        }
    }

    private func open(_ item: AttentionItem) {
        switch item.kind {
        case "inbox": model.section = .inbox
        case "duplicate":
            model.pendingTarget = item.target
            model.section = .memory
        case "secret", "manifest": model.section = .secrets
        case "skill":
            model.pendingTarget = item.target
            model.section = .skills
        case "harness": model.section = .harnesses
        default: break
        }
    }
}

private struct StatTile: View {
    let label: String
    let value: Int
    let icon: String
    var tone: Tone = .neutral
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: icon)
                    .foregroundStyle(tone == .neutral ? Theme.ink3 : tone.color)
                Text("\(value)")
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundStyle(tone == .neutral ? Theme.ink : tone.color)
                Text(label)
                    .font(.callout)
                    .foregroundStyle(Theme.ink2)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(tone == .accent ? Theme.accent.opacity(0.5) : Theme.border))
            .contentShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
    }
}

private struct HealthRow: View {
    let label: String
    let value: String
    let tone: Tone

    var body: some View {
        HStack {
            Text(label).foregroundStyle(Theme.ink2)
            Spacer()
            Pill(text: value, tone: tone)
        }
    }
}
