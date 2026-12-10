import SwiftUI
import SwitchboardCore

/// Notes one agent left for the next. Resolving tags the note `resolved`
/// so harness start hooks stop surfacing it.
struct HandoffsView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<[Handoff]> = .loading
    @State private var showResolved = false
    @State private var selection: Handoff.ID?
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Handoffs", subtitle: "What the last agent left for the next one") {
                SBToggle(title: "Show resolved", isOn: $showResolved)
            }
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 10) }
            Rectangle().fill(Theme.border).frame(height: 1)
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let all):
                let list = all.filter { showResolved || !$0.resolved }.sorted { $0.date > $1.date }
                if list.isEmpty {
                    EmptyStateView(title: "No open handoffs", systemImage: "arrow.left.arrow.right", message: "Agents write one with the switchboard-handoff skill when a session ends.")
                } else {
                    SBSplitPane(masterWidth: 360) {
                        ScrollView {
                            LazyVStack(spacing: 2) {
                                ForEach(list) { h in
                                    SBListRow(selected: selection == h.path) {
                                        selection = h.path
                                    } content: {
                                        HandoffRow(handoff: h)
                                    }
                                }
                            }
                            .padding(8)
                        }
                        .background(Theme.canvas)
                    } detail: {
                        Group {
                            if let h = list.first(where: { $0.path == selection }) {
                                HandoffDetail(handoff: h) {
                                    Task { await resolve(h, !h.resolved) }
                                }
                                .id(h.path)
                            } else {
                                EmptyStateView(title: "Pick a handoff", systemImage: "hand.point.left")
                            }
                        }
                        .background(Theme.surface)
                    }
                }
            }
        }
        .background(Theme.canvas)
        .task(id: model.reloadToken) { await load() }
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            let list: [Handoff] = try await api.get("/api/handoffs")
            state = .ready(list)
            if selection == nil { selection = list.filter { !$0.resolved }.max { $0.date < $1.date }?.path }
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func resolve(_ h: Handoff, _ resolved: Bool) async {
        guard let api = model.api else { return }
        do {
            let _: JSONValue = try await api.post("/api/handoffs/resolve", body: ["path": .string(h.path), "resolved": .bool(resolved)])
            error = nil
            model.show(resolved ? "Resolved" : "Reopened")
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct HandoffRow: View {
    let handoff: Handoff

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(handoff.title)
                .font(SBFont.rowTitle)
                .foregroundStyle(handoff.resolved ? Theme.ink3 : Theme.ink)
                .lineLimit(2)
                .strikethrough(handoff.resolved, color: Theme.ink3.opacity(0.6))
            HStack(spacing: 6) {
                if let source = handoff.source { Tag(text: source) }
                if handoff.resolved { Pill(text: "resolved", tone: .ok) }
                Spacer(minLength: 6)
                Text(handoff.date)
                    .font(SBFont.monoSmall)
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
            }
        }
    }
}

private struct HandoffDetail: View {
    let handoff: Handoff
    let onToggle: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top, spacing: 16) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(handoff.title)
                            .font(SBFont.sans(22, weight: .semibold))
                            .tracking(-0.4)
                            .foregroundStyle(Theme.ink)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                        MetaFlow(spacing: 8) {
                            Pill(text: handoff.resolved ? "resolved" : "open", tone: handoff.resolved ? .ok : .accent)
                            Text(handoff.date)
                                .font(SBFont.monoSmall)
                                .monospacedDigit()
                                .foregroundStyle(Theme.ink3)
                                .padding(.vertical, 2)
                            if let source = handoff.source {
                                HStack(spacing: 6) {
                                    Text("from")
                                        .font(SBFont.caption)
                                        .foregroundStyle(Theme.ink3)
                                    Tag(text: source)
                                }
                            }
                        }
                        Text(handoff.path)
                            .font(SBFont.monoSmall)
                            .foregroundStyle(Theme.ink3)
                            .textSelection(.enabled)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 8)
                    Button(action: onToggle) {
                        Label(handoff.resolved ? "Reopen" : "Mark resolved",
                              systemImage: handoff.resolved ? "arrow.uturn.backward" : "checkmark")
                    }
                    .buttonStyle(SBButtonStyle(handoff.resolved ? .secondary : .primary))
                }
                Rectangle().fill(Theme.border).frame(height: 1)
                MarkdownText(source: handoff.body)
            }
            .padding(28)
            .frame(maxWidth: 780, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Wrapping row for metadata chips so long tags never break mid-word.
private struct MetaFlow: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                y += lineHeight + lineSpacing
                x = 0
                lineHeight = 0
            }
            x += size.width + spacing
            widest = max(widest, x - spacing)
            lineHeight = max(lineHeight, size.height)
        }
        return CGSize(width: min(widest, maxWidth), height: y + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, lineHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                y += lineHeight + lineSpacing
                x = bounds.minX
                lineHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}
