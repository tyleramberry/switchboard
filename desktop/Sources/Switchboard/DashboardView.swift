import SwiftUI
import SwitchboardCore

struct DashboardView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<Dashboard> = .loading

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Dashboard", subtitle: model.home.displayPath) {
                SBIconButton(systemImage: "arrow.clockwise", help: "Reload (⌘R)") { model.reload() }
                SBIconButton(systemImage: "arrow.up.right.square", help: "Open in Browser") { model.openWebUI() }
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
            VStack(alignment: .leading, spacing: 28) {
                VStack(spacing: 12) {
                    HStack(spacing: 12) {
                        StatTile(label: "Decisions waiting", value: d.counts.inbox, icon: "tray", highlighted: d.counts.inbox > 0) { model.section = .inbox }
                        StatTile(label: "Open to-dos", value: model.todosOpen, icon: "checklist") { model.section = .todos }
                        StatTile(label: "Notes", value: d.counts.notes, icon: "brain") { model.section = .memory }
                        StatTile(label: "Handoffs", value: d.counts.handoffs, icon: "arrow.left.arrow.right") { model.section = .handoffs }
                    }
                    HStack(spacing: 12) {
                        StatTile(label: "Skills", value: d.counts.skills, icon: "wand.and.stars") { model.section = .skills }
                        StatTile(label: "Secrets", value: d.counts.secrets, icon: "key") { model.section = .secrets }
                        StatTile(label: "Harnesses installed", value: d.counts.harnesses, icon: "puzzlepiece.extension") { model.section = .harnesses }
                    }
                }

                HStack(alignment: .top, spacing: 16) {
                    attentionCard(d)
                        .frame(maxWidth: .infinity)
                    healthCard(d)
                        .frame(width: 330)
                }
            }
            .padding(.horizontal, 28)
            .padding(.top, 4)
            .padding(.bottom, 32)
        }
        .scrollIndicators(.automatic)
    }

    // MARK: Needs attention

    private func attentionCard(_ d: Dashboard) -> some View {
        Card(padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Needs attention", trailing: d.attention.isEmpty ? nil : "\(d.attention.count)")
                    .padding(.horizontal, 18)
                    .padding(.top, 16)
                    .padding(.bottom, d.attention.isEmpty ? 0 : 8)

                if d.attention.isEmpty {
                    HStack(spacing: 12) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.ok)
                            .frame(width: 30, height: 30)
                            .background(Theme.ok.opacity(0.12), in: Circle())
                        VStack(alignment: .leading, spacing: 2) {
                            Text("All clear")
                                .font(SBFont.rowTitle)
                                .foregroundStyle(Theme.ink)
                            Text("Nothing needs you right now.")
                                .font(SBFont.callout)
                                .foregroundStyle(Theme.ink3)
                        }
                    }
                    .padding(18)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(d.attention.enumerated()), id: \.offset) { index, item in
                            AttentionRow(
                                message: item.message,
                                icon: icon(for: item.kind),
                                tone: item.kind == "inbox" ? .accent : .warn
                            ) { open(item) }
                            if index < d.attention.count - 1 {
                                Rectangle().fill(Theme.hairline).frame(height: 1)
                                    .padding(.leading, 54)
                            }
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.bottom, 8)
                }
            }
        }
    }

    // MARK: System health

    private func healthCard(_ d: Dashboard) -> some View {
        Card(padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "System health")
                    .padding(.horizontal, 18)
                    .padding(.top, 16)
                    .padding(.bottom, 6)

                HealthRow(label: "Secrets manifest", icon: "key", value: pinLabel(d.pin),
                          tone: d.pin == "pinned" ? .ok : d.pin == "tampered" ? .danger : .warn)
                divider
                HealthRow(
                    label: "Home git",
                    icon: "point.topleft.down.curvedto.point.bottomright.up",
                    value: !d.git.repo ? "not a repo" : d.git.clean ? "committed" : "\(d.git.changes.count) uncommitted",
                    tone: !d.git.repo ? .warn : d.git.clean ? .ok : .warn
                )
                divider
                HealthRow(
                    label: "Doctor",
                    icon: "stethoscope",
                    value: d.doctor.isEmpty ? "no findings" : "\(d.doctor.count) finding\(d.doctor.count == 1 ? "" : "s")",
                    tone: d.doctor.contains { $0.severity == "error" } ? .danger : d.doctor.isEmpty ? .ok : .warn
                )
                if !d.doctor.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(d.doctor.enumerated()), id: \.offset) { _, finding in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Circle()
                                    .fill(Theme.severity(finding.severity))
                                    .frame(width: 5, height: 5)
                                    .offset(y: -1.5)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(finding.message)
                                        .font(SBFont.callout)
                                        .foregroundStyle(Theme.ink)
                                        .fixedSize(horizontal: false, vertical: true)
                                    if let hint = finding.hint, !hint.isEmpty {
                                        Text(hint)
                                            .font(SBFont.caption)
                                            .foregroundStyle(Theme.ink3)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface2.opacity(0.55), in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                }
                divider
                HealthRow(label: "Server", icon: "server.rack",
                          value: model.ownsServer ? "started by app" : "attached", tone: .ok)
                    .padding(.bottom, 6)
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(Theme.hairline).frame(height: 1).padding(.horizontal, 18)
    }

    // MARK: Data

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
        case "secret", "manifest": return "key"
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

// MARK: - Tiles & rows

private struct StatTile: View {
    let label: String
    let value: Int
    let icon: String
    var highlighted: Bool = false
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Image(systemName: icon)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(highlighted ? Theme.accent : Theme.ink2)
                        .frame(width: 26, height: 26)
                        .background(highlighted ? Theme.accentSoft : Theme.surface2, in: RoundedRectangle(cornerRadius: 7))
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Theme.ink3)
                        .opacity(hovering ? 1 : 0)
                        .offset(x: hovering ? 0 : -3, y: hovering ? 0 : 3)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(value)")
                        .font(SBFont.sans(28, weight: .semibold))
                        .tracking(-0.6)
                        .monospacedDigit()
                        .foregroundStyle(value == 0 ? Theme.ink3 : Theme.ink)
                        .contentTransition(.numericText())
                    Text(label)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(1)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay(
                RoundedRectangle(cornerRadius: 11)
                    .stroke(borderColor, lineWidth: 1)
            )
            .overlay {
                if highlighted {
                    RoundedRectangle(cornerRadius: 13)
                        .stroke(Theme.accent.opacity(0.14), lineWidth: 3)
                        .padding(-2)
                }
            }
            .shadow(color: Theme.shadow, radius: hovering ? 8 : 2, y: hovering ? 3 : 1)
            .offset(y: hovering ? -1 : 0)
            .contentShape(RoundedRectangle(cornerRadius: 11))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.16), value: hovering)
    }

    private var borderColor: Color {
        if highlighted { return Theme.accent.opacity(hovering ? 0.6 : 0.45) }
        return hovering ? Theme.borderStrong : Theme.border
    }
}

private struct AttentionRow: View {
    let message: String
    let icon: String
    let tone: Tone
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(tone.color)
                    .frame(width: 26, height: 26)
                    .background(tone.color.opacity(0.11), in: RoundedRectangle(cornerRadius: 7))
                Text(message)
                    .font(SBFont.body)
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(hovering ? Theme.ink2 : Theme.ink3)
                    .offset(x: hovering ? 2 : 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(hovering ? Theme.surfaceHover.opacity(0.55) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.14), value: hovering)
    }
}

private struct HealthRow: View {
    let label: String
    let icon: String
    let value: String
    let tone: Tone

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(Theme.ink3)
                .frame(width: 16)
            Text(label)
                .font(SBFont.callout)
                .foregroundStyle(Theme.ink2)
            Spacer(minLength: 8)
            Pill(text: value, tone: tone)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 11)
    }
}
