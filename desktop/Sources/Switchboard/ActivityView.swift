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
                Picker("Action", selection: $action) {
                    Text("All actions").tag("")
                    ForEach(actions, id: \.self) { Text($0).tag($0) }
                }
                .labelsHidden()
                .frame(width: 170)
                Picker("Outcome", selection: $outcome) {
                    Text("Any outcome").tag("")
                    ForEach(outcomes, id: \.self) { Text($0).tag($0) }
                }
                .labelsHidden()
                .frame(width: 140)
            }
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.ink3)
                TextField("Search actions, harnesses, targets and summaries", text: $search)
                    .textFieldStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
            .padding(.horizontal, 28)
            .padding(.bottom, 12)

            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                if list.entries.isEmpty {
                    EmptyStateView(title: "No activity", systemImage: "list.bullet.rectangle")
                } else {
                    List {
                        ForEach(list.entries) { entry in
                            AuditRow(entry: entry, expanded: expanded == entry.id)
                                .contentShape(Rectangle())
                                .onTapGesture { expanded = expanded == entry.id ? nil : entry.id }
                        }
                        if list.entries.count < list.total {
                            Button("Load more (\(list.total - list.entries.count) older)") { limit += 100 }
                                .buttonStyle(.link)
                                .padding(.vertical, 6)
                        }
                    }
                }
            }
        }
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

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Circle().fill(Theme.outcome(entry.outcome)).frame(width: 7, height: 7)
                Text(entry.action)
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .frame(width: 150, alignment: .leading)
                Text(entry.summary ?? entry.target ?? "")
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(expanded ? nil : 1)
                Spacer()
                if let harness = entry.harness { Tag(text: harness) }
                Text(RelativeTime.ago(entry.ts))
                    .font(.caption)
                    .foregroundStyle(Theme.ink3)
                    .frame(width: 70, alignment: .trailing)
            }
            if expanded {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.ts).font(.caption).foregroundStyle(Theme.ink3)
                    if let target = entry.target { Text("target: \(target)").font(.caption) }
                    Text("outcome: \(entry.outcome)").font(.caption)
                    if let detail = entry.detail, let text = pretty(detail), text != "{}" {
                        Text(text)
                            .font(.system(size: 11, design: .monospaced))
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
                    }
                }
                .textSelection(.enabled)
                .padding(.leading, 17)
            }
        }
        .padding(.vertical, 2)
    }

    private func pretty(_ value: JSONValue) -> String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) }
    }
}
