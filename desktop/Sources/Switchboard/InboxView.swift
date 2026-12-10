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
                SBSegmentedControl(items: segmentItems, selection: $view)
            }
            Rectangle().fill(Theme.border).frame(height: 1)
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
                    SBSplitPane(masterWidth: 340) {
                        ScrollViewReader { proxy in
                            ScrollView {
                                LazyVStack(spacing: 2) {
                                    ForEach(list.cards) { card in
                                        SBListRow(selected: selection == card.id) {
                                            selection = card.id
                                        } content: {
                                            InboxRow(card: card, selected: selection == card.id)
                                        }
                                        .id(card.id)
                                    }
                                }
                                .padding(10)
                            }
                            .scrollIndicators(.never)
                            .onChange(of: selection) { _, id in
                                guard let id else { return }
                                withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(id) }
                            }
                        }
                        .background(Theme.canvas)
                    } detail: {
                        Group {
                            if let card = list.cards.first(where: { $0.id == selection }) {
                                InboxDetail(card: card, onChange: { Task { await load() } }, textFocused: $textFocused)
                                    .id(card.id)
                            } else {
                                EmptyStateView(title: "Pick a card", systemImage: "hand.point.left")
                            }
                        }
                        .background(Theme.canvas)
                    }
                }
            }
        }
        .background(Theme.canvas)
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

    private var segmentItems: [SBSegmentedControl<InboxView>.Item] {
        InboxView.allCases.map { .init(value: $0, label: $0.title, count: count(for: $0)) }
    }

    private var selectedCard: InboxCard? {
        guard let list = state.value, let selection else { return nil }
        return list.cards.first { $0.id == selection }
    }

    private func count(for v: InboxView) -> Int? {
        guard let counts = state.value?.counts else { return nil }
        return v == .open ? counts.open : v == .snoozed ? counts.snoozed : counts.resolved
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

// MARK: - Row

private struct InboxRow: View {
    let card: InboxCard
    var selected: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                PriorityBadge(priority: card.priority)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
                Text(card.title)
                    .font(SBFont.rowTitle)
                    .foregroundStyle(Theme.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 6) {
                Text(card.agent.isEmpty ? card.harness : "\(card.agent) / \(card.harness)")
                    .lineLimit(1)
                    .truncationMode(.tail)
                if card.blockingCount > 0 {
                    HStack(spacing: 3) {
                        Image(systemName: "hourglass")
                            .font(.system(size: 9, weight: .semibold))
                        Text("blocks \(card.blockingCount)")
                            .monospacedDigit()
                    }
                    .foregroundStyle(Theme.warn)
                    .help("Blocking \(card.blockingCount) task\(card.blockingCount == 1 ? "" : "s")")
                }
                Spacer(minLength: 6)
                Text(RelativeTime.ago(card.decidedAt ?? card.createdAt))
                    .monospacedDigit()
            }
            .font(SBFont.monoSmall)
            .foregroundStyle(Theme.ink3)
        }
    }
}

// MARK: - Detail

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
    @State private var replyExpanded = false

    init(card: InboxCard, onChange: @escaping () -> Void, textFocused: FocusState<Bool>.Binding) {
        self.card = card
        self.onChange = onChange
        self.textFocused = textFocused
        _detailsExpanded = State(initialValue: card.harness == "mysi")
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    header
                    MarkdownText(source: card.summary)

                    if let details = card.details, !details.isEmpty {
                        detailsCard(details)
                    }

                    if !card.artifacts.isEmpty {
                        VStack(alignment: .leading, spacing: 14) {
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
                .padding(28)
                .frame(maxWidth: 740, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.automatic)

            if card.status == "open" {
                shortcutBar
            }
        }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                PriorityBadge(priority: card.priority)
                if !card.project.isEmpty { Tag(text: card.project) }
                Tag(text: card.harness)
                if !card.agent.isEmpty { Tag(text: card.agent) }
                if card.session != nil {
                    Pill(text: "resumes \(card.harness) session", tone: .accent)
                }
                Spacer(minLength: 8)
                Text(RelativeTime.ago(card.createdAt))
                    .font(SBFont.monoSmall)
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
            }
            Text(card.title)
                .font(SBFont.sans(22, weight: .semibold))
                .tracking(-0.4)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if card.blockingCount > 0 || card.origin == "auto" {
                HStack(spacing: 8) {
                    if card.blockingCount > 0 {
                        HStack(spacing: 6) {
                            Image(systemName: "hourglass")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text("Blocking \(card.blockingCount) task\(card.blockingCount == 1 ? "" : "s")")
                                .font(SBFont.captionMedium)
                        }
                        .foregroundStyle(Theme.warn)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(Theme.warn.opacity(0.10), in: Capsule())
                        .overlay(Capsule().stroke(Theme.warn.opacity(0.22), lineWidth: 1))
                    }
                    if card.origin == "auto" {
                        Text("From a closing question")
                            .font(SBFont.caption)
                            .foregroundStyle(Theme.ink3)
                    }
                }
            }
        }
    }

    // MARK: Details

    private func detailsCard(_ details: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.spring(response: 0.25, dampingFraction: 0.9)) { detailsExpanded.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9.5, weight: .bold))
                        .foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(detailsExpanded ? 90 : 0))
                    Text("Details")
                        .font(SBFont.bodyMedium)
                        .foregroundStyle(Theme.ink2)
                    Spacer()
                    Text(detailsExpanded ? "Hide" : "Show")
                        .font(SBFont.caption)
                        .foregroundStyle(Theme.ink3)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if detailsExpanded {
                Rectangle().fill(Theme.border).frame(height: 1)
                MarkdownText(source: details)
                    .padding(16)
                    .transition(.opacity)
            }
        }
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    // MARK: Resolved

    private var resolved: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeader(title: "Decided \(RelativeTime.ago(card.decidedAt))")
                Text(card.decisionLabel ?? card.decision ?? "No decision recorded")
                    .font(SBFont.sans(15, weight: .medium))
                    .foregroundStyle(Theme.ink)
                    .textSelection(.enabled)
                if let feedback = card.feedback, !feedback.isEmpty {
                    Text(feedback)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                        .textSelection(.enabled)
                }
                HStack(spacing: 8) {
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
            Text(wake.error.isEmpty ? "The resume failed" : wake.error)
                .font(SBFont.caption)
                .foregroundStyle(Theme.danger)
                .textSelection(.enabled)
        case "woken" where !wake.reply.isEmpty:
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.9)) { replyExpanded.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(Theme.ink3)
                            .rotationEffect(.degrees(replyExpanded ? 90 : 0))
                        Text("Agent replied \(RelativeTime.ago(wake.finishedAt ?? card.decidedAt))")
                            .font(SBFont.captionMedium)
                            .foregroundStyle(Theme.ink2)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if replyExpanded {
                    Text(wake.reply)
                        .font(SBFont.monoBody)
                        .foregroundStyle(Theme.ink)
                        .textSelection(.enabled)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                        .transition(.opacity)
                }
            }
        case "waking":
            Text("Resuming the session with your answer since \(RelativeTime.ago(wake.startedAt ?? card.decidedAt))")
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink2)
        default:
            EmptyView()
        }
    }

    // MARK: Decide

    private var decide: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionHeader(title: "Your call")
            VStack(spacing: 8) {
                ForEach(Array(card.options.enumerated()), id: \.element) { index, option in
                    OptionCard(option: option, recommended: index == 0, disabled: working) {
                        Task { await decide(option.key) }
                    }
                }
            }

            HStack(spacing: 8) {
                InboxTextField(
                    placeholder: "Or write your own answer",
                    text: $custom,
                    focus: textFocused,
                    onSubmit: { Task { await decide(custom) } }
                )
                Button("Send") { Task { await decide(custom) } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .disabled(custom.trimmingCharacters(in: .whitespaces).isEmpty || working)
            }

            FeedbackEditor(text: $feedback, focus: textFocused)

            SBToggle(title: "Save as a rule so agents stop asking", isOn: $saveRule)

            HStack(spacing: 6) {
                Text("Snooze")
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink3)
                    .padding(.trailing, 4)
                Button("1 hour") { Task { await snooze(hours: 1) } }
                Button("Tomorrow") { Task { await snooze(hours: 18) } }
                Button("Next week") { Task { await snooze(hours: 24 * 7) } }
            }
            .buttonStyle(SBButtonStyle(.secondary, size: .small))
            .disabled(working)
        }
    }

    private var shortcutBar: some View {
        VStack(spacing: 0) {
            Rectangle().fill(Theme.border).frame(height: 1)
            HStack(spacing: 14) {
                shortcut(["J", "K"], "navigate")
                shortcut(["1-4"], "decide")
                shortcut(["A"], "approve")
                shortcut(["S"], "snooze")
                Spacer()
            }
            .padding(.horizontal, 28)
            .padding(.vertical, 9)
            .background(Theme.canvas)
        }
    }

    private func shortcut(_ keys: [String], _ label: String) -> some View {
        HStack(spacing: 4) {
            ForEach(keys, id: \.self) { SBKeycap(text: $0) }
            Text(label)
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink3)
                .padding(.leading, 2)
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

// MARK: - Decision pieces

/// One-click option card: keycap, label, and a quiet recommended marker.
private struct OptionCard: View {
    let option: InboxOption
    let recommended: Bool
    let disabled: Bool
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                SBKeycap(text: option.key)
                Text(option.label)
                    .font(SBFont.bodyMedium)
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if recommended {
                    Text("Recommended")
                        .font(SBFont.captionMedium)
                        .foregroundStyle(Theme.accent)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2.5)
                        .background(Theme.accentSoft, in: Capsule())
                }
                Image(systemName: "arrow.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
                    .opacity(hovering ? 1 : 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(hovering ? Theme.surfaceHover.opacity(0.6) : Theme.surface, in: RoundedRectangle(cornerRadius: 9))
            .overlay(
                RoundedRectangle(cornerRadius: 9)
                    .stroke(borderColor, lineWidth: recommended ? 1.25 : 1)
            )
            .shadow(color: Theme.shadow, radius: hovering ? 3 : 1, y: hovering ? 1 : 0.5)
            .contentShape(RoundedRectangle(cornerRadius: 9))
            .animation(.easeOut(duration: 0.12), value: hovering)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.55 : 1)
        .onHover { hovering = $0 }
    }

    private var borderColor: Color {
        if recommended { return Theme.accent.opacity(hovering ? 0.85 : 0.55) }
        return hovering ? Theme.borderStrong : Theme.border
    }
}

/// SBTextField look, wired to the screen's shared focus so single-key
/// shortcuts stay off while typing.
private struct InboxTextField: View {
    let placeholder: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    var onSubmit: () -> Void

    var body: some View {
        TextField(placeholder, text: $text)
            .font(SBFont.callout)
            .foregroundStyle(Theme.ink)
            .textFieldStyle(.plain)
            .focused(focus)
            .onSubmit(onSubmit)
            .padding(.horizontal, 10)
            .padding(.vertical, 7.5)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(
                RoundedRectangle(cornerRadius: 7)
                    .stroke(focus.wrappedValue ? Theme.accent.opacity(0.75) : Theme.border, lineWidth: 1)
            )
    }
}

/// Multi-line feedback box with a custom container instead of Aqua chrome.
private struct FeedbackEditor: View {
    @Binding var text: String
    var focus: FocusState<Bool>.Binding

    var body: some View {
        ZStack(alignment: .topLeading) {
            if text.isEmpty {
                Text("Feedback for the agent (optional)")
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .allowsHitTesting(false)
            }
            TextEditor(text: $text)
                .font(SBFont.callout)
                .foregroundStyle(Theme.ink)
                .scrollContentBackground(.hidden)
                .scrollIndicators(.never)
                .focused(focus)
                .padding(.horizontal, 5)
                .padding(.vertical, 8)
        }
        .frame(minHeight: 64, maxHeight: 120)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
    }
}

// MARK: - Artifacts

/// Inbox screenshots come through the token-protected artifact route,
/// which refuses any file that contains a stored secret value.
private struct ArtifactImage: View {
    @Environment(AppModel.self) private var model
    let cardID: String
    let artifact: InboxArtifact
    @State private var image: NSImage?
    @State private var failed: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(maxHeight: 360)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
                    .shadow(color: Theme.shadow, radius: 3, y: 1)
            } else if let failed {
                ErrorBanner(message: failed)
            } else {
                RoundedRectangle(cornerRadius: 10)
                    .fill(Theme.surface2.opacity(0.6))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border, lineWidth: 1))
                    .overlay(ProgressView().controlSize(.small))
                    .frame(height: 120)
            }
            if !artifact.caption.isEmpty {
                Text(artifact.caption)
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink3)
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
