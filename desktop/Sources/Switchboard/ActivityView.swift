import SwiftUI
import SwitchboardCore

/// The audit log: every memory read, secret use, delegation, capture and
/// inbox decision, newest first. Already scrubbed server-side.
struct ActivityView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<AuditList> = .loading
    @State private var action = ""
    @State private var outcome = ""
    @State private var search = ""
    @State private var limit = 100
    @State private var expanded: AuditEntry.ID?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Activity", subtitle: state.value.map { "\($0.total) events" } ?? "Everything agents did through Switchboard") {
                SBMenuPicker(
                    label: "All actions",
                    icon: "bolt",
                    options: [(value: "", title: "All actions")] + actions.map { (value: $0, title: $0) },
                    selection: $action
                )
                SBMenuPicker(
                    label: "Any outcome",
                    icon: "circle.dashed",
                    options: [(value: "", title: "Any outcome")] + outcomes.map { (value: $0, title: $0) },
                    selection: $outcome
                )
            }
            SBSearchBar(placeholder: "Search actions, harnesses, targets and summaries", text: $search)
                .padding(.horizontal, 28)
                .padding(.bottom, 14)

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                if list.entries.isEmpty {
                    EmptyStateView(title: "No activity", systemImage: "list.bullet.rectangle",
                                   message: search.isEmpty && action.isEmpty && outcome.isEmpty ? nil : "Nothing matches these filters.")
                } else {
                    ScrollView {
                        VStack(spacing: 14) {
                            LazyVStack(spacing: 0) {
                                // Audit ids can repeat within the same second, so key rows by
                                // position too; duplicate ids leave blank gaps in a LazyVStack.
                                ForEach(Array(list.entries.enumerated()), id: \.offset) { index, entry in
                                    if index > 0 {
                                        Rectangle().fill(Theme.hairline).frame(height: 1)
                                    }
                                    AuditRow(entry: entry, expanded: expanded == entry.id) {
                                        withAnimation(.spring(response: 0.26, dampingFraction: 0.9)) {
                                            expanded = expanded == entry.id ? nil : entry.id
                                        }
                                    }
                                }
                            }
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 11))
                            .clipShape(RoundedRectangle(cornerRadius: 11))
                            .overlay(RoundedRectangle(cornerRadius: 11).stroke(Theme.border, lineWidth: 1))
                            .shadow(color: Theme.shadow, radius: 3, y: 1)

                            if list.entries.count < list.total {
                                Button {
                                    limit += 100
                                } label: {
                                    HStack(spacing: 6) {
                                        Text("Load more")
                                        Text("\(list.total - list.entries.count) older")
                                            .font(SBFont.monoSmall)
                                            .monospacedDigit()
                                            .foregroundStyle(Theme.ink3)
                                    }
                                }
                                .buttonStyle(SBButtonStyle(.secondary))
                            } else {
                                Text("End of log")
                                    .font(SBFont.caption)
                                    .foregroundStyle(Theme.ink3)
                            }
                        }
                        .padding(.horizontal, 28)
                        .padding(.bottom, 28)
                    }
                }
            }
        }
        .background(Theme.canvas)
        .task(id: "\(model.reloadToken)|\(action)|\(outcome)|\(search)|\(limit)") {
            if !search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await load()
        }
    }

    private var actions: [String] { (state.value?.summary.byAction.keys).map { $0.sorted() } ?? [] }
    private var outcomes: [String] { (state.value?.summary.byOutcome.keys).map { $0.sorted() } ?? [] }

    private func load() async {
        guard let api = model.api else { return }
        var q = ["limit": "\(limit)"]
        if !action.isEmpty { q["action"] = action }
        if !outcome.isEmpty { q["outcome"] = outcome }
        if !search.trimmingCharacters(in: .whitespaces).isEmpty { q["q"] = search }
        do {
            state = .ready(try await api.get("/api/audit", query: q))
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}

private struct AuditRow: View {
    let entry: AuditEntry
    let expanded: Bool
    let onToggle: () -> Void

    @State private var hovering = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                Circle()
                    .fill(Theme.outcome(entry.outcome))
                    .frame(width: 7, height: 7)
                    .help(entry.outcome)
                Text(entry.action)
                    .font(SBFont.mono(12, weight: .medium))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: 160, alignment: .leading)
                Text(entry.summary ?? entry.target ?? "")
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(expanded ? nil : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let harness = entry.harness { Tag(text: harness) }
                Text(RelativeTime.ago(entry.ts))
                    .font(SBFont.monoSmall)
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
                    .frame(width: 64, alignment: .trailing)
                Image(systemName: "chevron.right")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                    .opacity(hovering || expanded ? 1 : 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
            .onTapGesture(perform: onToggle)

            if expanded {
                VStack(alignment: .leading, spacing: 10) {
                    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 5) {
                        detailRow("Time", entry.ts)
                        if let target = entry.target { detailRow("Target", target) }
                        GridRow {
                            label("Outcome")
                            HStack(spacing: 6) {
                                Circle().fill(Theme.outcome(entry.outcome)).frame(width: 6, height: 6)
                                Text(entry.outcome)
                                    .font(SBFont.monoSmall)
                                    .foregroundStyle(Theme.outcome(entry.outcome))
                            }
                        }
                        if let harness = entry.harness { detailRow("Harness", harness) }
                    }
                    if let detail = entry.detail, let text = pretty(detail), text != "{}" {
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(text)
                                .font(SBFont.monoSmall)
                                .foregroundStyle(Theme.ink2)
                                .lineSpacing(2)
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                    }
                }
                .textSelection(.enabled)
                .padding(.leading, 33)
                .padding(.trailing, 14)
                .padding(.bottom, 14)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .background(expanded ? Theme.surface2.opacity(0.45) : (hovering ? Theme.surfaceHover.opacity(0.45) : Color.clear))
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
    }

    private func label(_ text: String) -> some View {
        Text(text.uppercased())
            .font(SBFont.micro)
            .tracking(0.6)
            .foregroundStyle(Theme.ink3)
    }

    private func detailRow(_ title: String, _ value: String) -> some View {
        GridRow {
            label(title)
            Text(value)
                .font(SBFont.monoSmall)
                .foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func pretty(_ value: JSONValue) -> String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) }
    }
}
