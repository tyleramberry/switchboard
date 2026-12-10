import SwiftUI
import SwitchboardCore

/// The Decision Inbox: agents submit a card, Tyler picks an option (or
/// writes his own answer), and the agent polls for it.
struct InboxScreen: View {
    @Environment(AppModel.self) private var model
    @State private var view: InboxView = .open
    @State private var state: LoadState<InboxList> = .loading
    @State private var selection: InboxCard.ID?
    @FocusState private var textFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Inbox", subtitle: "Decisions agents are waiting on") {
                Picker("View", selection: $view) {
                    ForEach(InboxView.allCases) { v in
                        Text(label(v)).tag(v)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 280)
            }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                if list.cards.isEmpty {
                    EmptyStateView(
                        title: view == .open ? "Inbox is clear" : "Nothing \(view.rawValue)",
                        systemImage: "tray",
                        message: view == .open ? "Agents add cards here with the inbox_submit tool when they need your call." : nil
                    )
                } else {
                    HSplitView {
                        List(list.cards, selection: $selection) { card in
                            InboxRow(card: card).tag(card.id)
                        }
                        .frame(minWidth: 280, idealWidth: 340, maxWidth: 440)
                        Group {
                            if let card = list.cards.first(where: { $0.id == selection }) {
                                InboxDetail(card: card, onChange: { Task { await load() } }, textFocused: $textFocused)
                                    .id(card.id)
                            } else {
                                EmptyStateView(title: "Pick a card", systemImage: "hand.point.left")
                            }
                        }
                        .frame(minWidth: 420, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .onKeyPress(characters: CharacterSet(charactersIn: "1234asjk"), phases: .down) { press in
            guard !textFocused, let card = selectedCard else { return .ignored }
            return handleKey(press.characters, card: card)
        }
        .task(id: "\(model.reloadToken)-\(view.rawValue)") { await load() }
        .onChange(of: model.pendingTarget) { _, target in
            guard target != nil else { return }
            Task { await load() }
        }
    }

    private var selectedCard: InboxCard? {
        guard let list = state.value, let selection else { return nil }
        return list.cards.first { $0.id == selection }
    }

    private func label(_ v: InboxView) -> String {
        guard let counts = state.value?.counts else { return v.title }
        let n = v == .open ? counts.open : v == .snoozed ? counts.snoozed : counts.resolved
        return n > 0 ? "\(v.title) \(n)" : v.title
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            let list: InboxList = try await api.get("/api/inbox", query: ["view": view.rawValue])
            state = .ready(list)
            if let target = model.pendingTarget, list.cards.contains(where: { $0.id == target }) {
                selection = target
                model.pendingTarget = nil
            } else if selection == nil || !list.cards.contains(where: { $0.id == selection }) {
                selection = list.cards.first?.id
            }
            if view == .open {
                model.inboxOpen = list.counts.open
                model.openInboxCards = list.cards
            }
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    // MARK: Keyboard shortcuts (1-4 decide, a approve, s snooze 2h, j/k navigate)

    private func handleKey(_ characters: String, card: InboxCard) -> KeyPress.Result {
        switch characters {
        case "j": moveSelection(1); return .handled
        case "k": moveSelection(-1); return .handled
        case "a": decide(card, "1"); return .handled
        case "s": snooze(card, hours: 2); return .handled
        default:
            if let key = Int(characters), (1...4).contains(key), card.options.contains(where: { $0.key == characters }) {
                decide(card, characters)
                return .handled
            }
            return .ignored
        }
    }

    private func moveSelection(_ delta: Int) {
        guard let list = state.value, !list.cards.isEmpty else { return }
        let ids = list.cards.map(\.id)
        let index = selection.flatMap { ids.firstIndex(of: $0) } ?? -1
        let next = max(0, min(ids.count - 1, index + delta))
        selection = ids[next]
    }

    private func decide(_ card: InboxCard, _ decision: String) {
        guard let api = model.api else { return }
        Task {
            do {
                let result: InboxDecideResult = try await api.post(
                    "/api/inbox/\(card.id)/decide",
                    body: ["decision": .string(decision), "save_rule": .bool(false)]
                )
                model.show(result.rule != nil ? "Decided and saved as a rule" : "Decided: \(result.card.decisionLabel ?? decision)")
                await load()
            } catch {
                model.show("Could not decide: \(error.localizedDescription)")
            }
        }
    }

    private func snooze(_ card: InboxCard, hours: Int) {
        guard let api = model.api else { return }
        Task {
            let until = Date().addingTimeInterval(TimeInterval(hours * 3600))
            do {
                let _: JSONValue = try await api.post("/api/inbox/\(card.id)/snooze", body: ["until": .string(until.ISO8601Format())])
                model.show("Snoozed until \(until.formatted(date: .abbreviated, time: .shortened))")
                await load()
            } catch {
                model.show("Could not snooze: \(error.localizedDescription)")
            }
        }
    }
}

private struct InboxRow: View {
    let card: InboxCard

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                PriorityBadge(priority: card.priority)
                Text(card.title).font(.system(size: 13, weight: .medium)).lineLimit(2)
            }
            HStack(spacing: 6) {
                Text(card.agent.isEmpty ? card.harness : "\(card.agent) · \(card.harness)")
                if card.blockingCount > 0 { Text("· blocks \(card.blockingCount)") }
                Spacer()
                Text(RelativeTime.ago(card.decidedAt ?? card.createdAt))
            }
            .font(.caption)
            .foregroundStyle(Theme.ink3)
        }
        .padding(.vertical, 4)
    }
}

private struct InboxDetail: View {
    @Environment(AppModel.self) private var model
    let card: InboxCard
    let onChange: () -> Void
    var textFocused: FocusState<Bool>.Binding

    @State private var custom = ""
    @State private var feedback = ""
    @State private var saveRule = false
    @State private var working = false
    @State private var error: String?
    @State private var detailsExpanded: Bool

    init(card: InboxCard, onChange: @escaping () -> Void, textFocused: FocusState<Bool>.Binding) {
        self.card = card
        self.onChange = onChange
        self.textFocused = textFocused
        _detailsExpanded = State(initialValue: card.harness == "mysi")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        PriorityBadge(priority: card.priority)
                        if !card.project.isEmpty { Tag(text: card.project) }
                        Tag(text: card.harness)
                        if !card.agent.isEmpty { Tag(text: card.agent) }
                        Spacer()
                        Text(RelativeTime.ago(card.createdAt)).font(.caption).foregroundStyle(Theme.ink3)
                    }
                    Text(card.title).font(.system(size: 20, weight: .semibold))
                    if card.blockingCount > 0 {
                        Label("Blocking \(card.blockingCount) task\(card.blockingCount == 1 ? "" : "s")", systemImage: "hourglass")
                            .font(.callout)
                            .foregroundStyle(Theme.warn)
                    }
                    if card.session != nil || card.origin == "auto" {
                        HStack(spacing: 8) {
                            if card.session != nil {
                                Pill(text: "resumes \(card.harness) session", tone: .accent)
                            }
                            if card.origin == "auto" {
                                Text("from closing question").font(.caption).foregroundStyle(Theme.ink3)
                            }
                        }
                    }
                }
                MarkdownText(source: card.summary)

                if let details = card.details, !details.isEmpty {
                    DisclosureGroup(isExpanded: $detailsExpanded) {
                        MarkdownText(source: details)
                            .padding(.top, 8)
                    } label: {
                        Text("Details").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink2)
                    }
                    .tint(Theme.accent)
                }

                if !card.artifacts.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(card.artifacts, id: \.self) { artifact in
                            ArtifactImage(cardID: card.id, artifact: artifact)
                        }
                    }
                }

                if card.status == "resolved" {
                    resolved
                } else {
                    decide
                }
                if let error { ErrorBanner(message: error) }
            }
            .padding(24)
            .frame(maxWidth: 760, alignment: .leading)
        }
    }

    private var resolved: some View {
        Card {
            VStack(alignment: .leading, spacing: 6) {
                SectionHeader(title: "Decided \(RelativeTime.ago(card.decidedAt))")
                Text(card.decisionLabel ?? card.decision ?? "—").font(.system(size: 15, weight: .medium))
                if let feedback = card.feedback, !feedback.isEmpty {
                    Text(feedback).foregroundStyle(Theme.ink2)
                }
                HStack(spacing: 10) {
                    if card.savedAsRule { Pill(text: "saved as rule", tone: .accent) }
                    if let wake = card.wake {
                        wakePill(wake)
                    } else {
                        Pill(text: card.pickedUpAt == nil ? "agent hasn't picked it up" : "picked up \(RelativeTime.ago(card.pickedUpAt))", tone: card.pickedUpAt == nil ? .warn : .ok)
                    }
                }
                if let wake = card.wake {
                    wakeDetail(wake)
                }
            }
        }
    }

    private func wakePill(_ wake: CardWake) -> some View {
        switch wake.status {
        case "waking": return Pill(text: "resuming \(card.harness)", tone: .warn)
        case "woken": return Pill(text: "resumed \(card.harness)", tone: .ok)
        default: return Pill(text: "resume failed", tone: .danger)
        }
    }

    @ViewBuilder
    private func wakeDetail(_ wake: CardWake) -> some View {
        switch wake.status {
        case "failed":
            Text(wake.error.isEmpty ? "the resume failed" : wake.error)
                .font(.caption)
                .foregroundStyle(Theme.danger)
                .textSelection(.enabled)
        case "woken" where !wake.reply.isEmpty:
            DisclosureGroup {
                Text(wake.reply)
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.top, 6)
            } label: {
                Text("Agent replied \(RelativeTime.ago(wake.finishedAt ?? card.decidedAt))")
                    .font(.caption)
                    .foregroundStyle(Theme.ink2)
            }
        case "waking":
            Text("Resuming the session with your answer since \(RelativeTime.ago(wake.startedAt ?? card.decidedAt))")
                .font(.caption)
                .foregroundStyle(Theme.ink2)
        default:
            EmptyView()
        }
    }

    private var decide: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(title: "Your call")
            ForEach(Array(card.options.enumerated()), id: \.element) { index, option in
                Button {
                    Task { await decide(option.key) }
                } label: {
                    HStack {
                        Text(option.key)
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Theme.ink3)
                            .frame(width: 18)
                        Text(option.label).foregroundStyle(Theme.ink)
                        Spacer()
                        if index == 0 {
                            Text("recommended").font(.caption).foregroundStyle(Theme.accent)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(index == 0 ? Theme.accent : Theme.borderStrong, lineWidth: index == 0 ? 1.5 : 1))
                    .contentShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .disabled(working)
            }
            HStack {
                TextField("Or write your own answer", text: $custom)
                    .textFieldStyle(.roundedBorder)
                    .focused(textFocused)
                    .onSubmit { Task { await decide(custom) } }
                Button("Send") { Task { await decide(custom) } }
                    .disabled(custom.trimmingCharacters(in: .whitespaces).isEmpty || working)
            }
            TextField("Feedback for the agent (optional)", text: $feedback, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .focused(textFocused)
                .lineLimit(2...5)
            Toggle("Save this as a rule so agents stop asking", isOn: $saveRule)
            HStack {
                Text("Snooze").foregroundStyle(Theme.ink2)
                Button("1 hour") { Task { await snooze(hours: 1) } }
                Button("Tomorrow") { Task { await snooze(hours: 18) } }
                Button("Next week") { Task { await snooze(hours: 24 * 7) } }
            }
            .disabled(working)
            .controlSize(.small)
        }
    }

    private func decide(_ decision: String) async {
        let trimmed = decision.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api = model.api, !trimmed.isEmpty else { return }
        working = true
        defer { working = false }
        var body: [String: JSONValue] = ["decision": .string(trimmed), "save_rule": .bool(saveRule)]
        if !feedback.trimmingCharacters(in: .whitespaces).isEmpty { body["feedback"] = .string(feedback) }
        do {
            let result: InboxDecideResult = try await api.post("/api/inbox/\(card.id)/decide", body: .object(body))
            model.show(result.rule != nil ? "Decided and saved as a rule" : "Decided: \(result.card.decisionLabel ?? trimmed)")
            onChange()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func snooze(hours: Int) async {
        guard let api = model.api else { return }
        working = true
        defer { working = false }
        let until = Date().addingTimeInterval(TimeInterval(hours * 3600))
        do {
            let _: JSONValue = try await api.post("/api/inbox/\(card.id)/snooze", body: ["until": .string(until.ISO8601Format())])
            model.show("Snoozed until \(until.formatted(date: .abbreviated, time: .shortened))")
            onChange()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Inbox screenshots come through the token-protected artifact route,
/// which refuses any file that contains a stored secret value.
private struct ArtifactImage: View {
    @Environment(AppModel.self) private var model
    let cardID: String
    let artifact: InboxArtifact
    @State private var image: NSImage?
    @State private var failed: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(maxHeight: 360)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border))
            } else if let failed {
                ErrorBanner(message: failed)
            } else {
                ProgressView().controlSize(.small)
            }
            if !artifact.caption.isEmpty {
                Text(artifact.caption).font(.caption).foregroundStyle(Theme.ink3)
            }
        }
        .task {
            guard let api = model.api else { return }
            do {
                image = NSImage(data: try await api.data("/api/inbox/artifact/\(cardID)/\(artifact.file)"))
                if image == nil { failed = "Could not read \(artifact.file)" }
            } catch {
                failed = error.localizedDescription
            }
        }
    }
}
