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
                Toggle("Show resolved", isOn: $showResolved)
            }
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 8) }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let all):
                let list = all.filter { showResolved || !$0.resolved }.sorted { $0.date > $1.date }
                if list.isEmpty {
                    EmptyStateView(title: "No open handoffs", systemImage: "arrow.left.arrow.right", message: "Agents write one with the switchboard-handoff skill when a session ends.")
                } else {
                    HSplitView {
                        List(list, selection: $selection) { h in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(h.title).font(.system(size: 13, weight: .medium)).lineLimit(2)
                                    .foregroundStyle(h.resolved ? Theme.ink3 : Theme.ink)
                                HStack(spacing: 6) {
                                    if let source = h.source { Tag(text: source) }
                                    if h.resolved { Pill(text: "resolved", tone: .ok) }
                                    Spacer()
                                    Text(h.date)
                                }
                                .font(.caption)
                                .foregroundStyle(Theme.ink3)
                            }
                            .padding(.vertical, 3)
                            .tag(h.path)
                        }
                        .frame(minWidth: 300, idealWidth: 380, maxWidth: 480)
                        Group {
                            if let h = list.first(where: { $0.path == selection }) {
                                ScrollView {
                                    VStack(alignment: .leading, spacing: 14) {
                                        HStack(alignment: .top) {
                                            VStack(alignment: .leading, spacing: 4) {
                                                Text(h.title).font(.system(size: 20, weight: .semibold))
                                                Text("\(h.date)\(h.source.map { " · from \($0)" } ?? "")")
                                                    .font(.caption).foregroundStyle(Theme.ink3)
                                            }
                                            Spacer()
                                            Button(h.resolved ? "Reopen" : "Mark resolved") {
                                                Task { await resolve(h, !h.resolved) }
                                            }
                                        }
                                        Divider()
                                        MarkdownText(source: h.body)
                                    }
                                    .padding(24)
                                    .frame(maxWidth: 820, alignment: .leading)
                                }
                            } else {
                                EmptyStateView(title: "Pick a handoff", systemImage: "hand.point.left")
                            }
                        }
                        .frame(minWidth: 420, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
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
