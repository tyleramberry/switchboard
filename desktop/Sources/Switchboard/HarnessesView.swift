import SwiftUI
import SwitchboardCore

/// Each harness's install state. "Review changes" shows the exact diff
/// `switchboard setup` would write; Apply writes it (with backups).
struct HarnessesView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<[Harness]> = .loading
    @State private var reviewing: Harness?
    @State private var testResult: HarnessTestResult?
    @State private var testing: String?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Harnesses", subtitle: "Every agent app connected to this Home")
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let list):
                if list.isEmpty {
                    EmptyStateView(title: "No harnesses", systemImage: "cable.connector")
                } else {
                    ScrollView {
                        LazyVStack(spacing: 12) {
                            ForEach(list) { h in
                                HarnessCard(
                                    harness: h,
                                    tone: tone(h.state),
                                    testing: testing,
                                    testResult: testResult?.id == h.id ? testResult : nil,
                                    onTest: { Task { await test(h) } },
                                    onReview: { reviewing = h }
                                )
                            }
                        }
                        .padding(.horizontal, 28)
                        .padding(.top, 2)
                        .padding(.bottom, 28)
                        .frame(maxWidth: 980, alignment: .leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .background(Theme.canvas)
        .task(id: model.reloadToken) { await load() }
        .sheet(item: $reviewing) { h in
            HarnessDiffSheet(harness: h) { Task { await load() } }
        }
    }

    private func tone(_ state: String) -> Tone {
        switch state {
        case "installed": return .ok
        case "out of sync": return .warn
        case "error": return .danger
        default: return .neutral
        }
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            state = .ready(try await api.get("/api/harnesses"))
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func test(_ h: Harness) async {
        guard let api = model.api else { return }
        testing = h.id
        defer { testing = nil }
        do {
            testResult = try await api.post("/api/harnesses/\(h.id)/test")
        } catch {
            testResult = HarnessTestResult(id: h.id, ok: false, command: "", output: error.localizedDescription)
        }
    }
}

private struct HarnessCard: View {
    let harness: Harness
    let tone: Tone
    let testing: String?
    let testResult: HarnessTestResult?
    let onTest: () -> Void
    let onReview: () -> Void

    var body: some View {
        Card(padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 10) {
                    Text(harness.label)
                        .font(SBFont.sectionTitle)
                        .foregroundStyle(Theme.ink)
                    Pill(text: harness.state, tone: tone)
                    if harness.tested != "tested" && harness.tested.lowercased() != harness.state { Tag(text: harness.tested.lowercased()) }
                    Spacer(minLength: 8)
                    if ["hermes", "claude-code"].contains(harness.id) {
                        Button {
                            onTest()
                        } label: {
                            HStack(spacing: 5) {
                                if testing == harness.id {
                                    ProgressView().controlSize(.mini)
                                }
                                Text(testing == harness.id ? "Testing..." : "Test")
                            }
                        }
                        .buttonStyle(SBButtonStyle(.secondary, size: .small))
                        .disabled(testing != nil)
                    }
                    if harness.state != "installed" && harness.state != "manual" {
                        Button(harness.state == "not installed" ? "Install..." : "Review changes...", action: onReview)
                            .buttonStyle(SBButtonStyle(.primary, size: .small))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 13)

                if hasBody {
                    Rectangle().fill(Theme.border).frame(height: 1)
                    VStack(alignment: .leading, spacing: 8) {
                        if !harness.changedFiles.isEmpty {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("WOULD CHANGE")
                                    .font(SBFont.micro)
                                    .tracking(0.6)
                                    .foregroundStyle(Theme.warn)
                                Text(harness.changedFiles.joined(separator: ", "))
                                    .font(SBFont.monoSmall)
                                    .foregroundStyle(Theme.ink2)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        ForEach(harness.notes, id: \.self) { note in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Circle().fill(Theme.ink3).frame(width: 3.5, height: 3.5).offset(y: -2)
                                Text(note)
                                    .font(SBFont.caption)
                                    .foregroundStyle(Theme.ink3)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        if let result = testResult {
                            TestOutput(result: result)
                                .padding(.top, 2)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private var hasBody: Bool {
        !harness.changedFiles.isEmpty || !harness.notes.isEmpty || testResult != nil
    }
}

/// Terminal-style output box for a harness connection test.
private struct TestOutput: View {
    let result: HarnessTestResult

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Circle()
                    .fill(result.ok ? Theme.ok : Theme.danger)
                    .frame(width: 6, height: 6)
                Text(result.ok ? "Connected" : "Test failed")
                    .font(SBFont.captionMedium)
                    .foregroundStyle(result.ok ? Theme.ok : Theme.danger)
                Spacer()
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            Rectangle().fill(Theme.border).frame(height: 1)
            VStack(alignment: .leading, spacing: 4) {
                if !result.command.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("$").foregroundStyle(Theme.ink3)
                        Text(result.command).foregroundStyle(Theme.ink)
                    }
                }
                Text(result.output)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(12)
            }
            .font(SBFont.monoSmall)
            .textSelection(.enabled)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
    }
}

private struct HarnessDiffSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let harness: Harness
    let onApplied: () -> Void
    @State private var diff: HarnessDiff?
    @State private var log: [String]?
    @State private var error: String?
    @State private var applying = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Set up \(harness.label)")
                    .font(SBFont.sectionTitle)
                    .foregroundStyle(Theme.ink)
                Text(log == nil ? "Review exactly what switchboard setup would write" : "Changes applied")
                    .font(SBFont.caption)
                    .foregroundStyle(log == nil ? Theme.ink3 : Theme.ok)
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 14)

            Rectangle().fill(Theme.border).frame(height: 1)

            Group {
                if let log {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            Pill(text: "Applied", tone: .ok)
                            Text(log.joined(separator: "\n"))
                                .font(SBFont.monoSmall)
                                .foregroundStyle(Theme.ink2)
                                .textSelection(.enabled)
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                        }
                        .padding(22)
                    }
                } else if let diff {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            ForEach(diff.files, id: \.self) { f in
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 6) {
                                        if f.isNew { Pill(text: "new", tone: .accent) }
                                        Text(f.path)
                                            .font(SBFont.mono(12, weight: .semibold))
                                            .foregroundStyle(Theme.ink)
                                            .textSelection(.enabled)
                                    }
                                    DiffView(diff: f.diff)
                                }
                            }
                            if !diff.links.isEmpty {
                                SectionHeader(title: "Symlinks", trailing: "\(diff.links.count)")
                                VStack(alignment: .leading, spacing: 4) {
                                    ForEach(diff.links, id: \.self) { l in
                                        HStack(spacing: 6) {
                                            Text(l.link).foregroundStyle(Theme.ink)
                                            Image(systemName: "arrow.right")
                                                .font(.system(size: 9, weight: .semibold))
                                                .foregroundStyle(Theme.ink3)
                                            Text(l.target).foregroundStyle(Theme.ink2)
                                        }
                                        .font(SBFont.monoSmall)
                                        .textSelection(.enabled)
                                    }
                                }
                            }
                            if diff.files.isEmpty && diff.links.isEmpty {
                                EmptyStateView(title: "Nothing to change", systemImage: "checkmark.circle")
                                    .frame(height: 220)
                            }
                        }
                        .padding(22)
                    }
                } else if error == nil {
                    LoadingView()
                } else {
                    Spacer()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if let error { ErrorBanner(message: error).padding(.horizontal, 22).padding(.bottom, 12) }
            Rectangle().fill(Theme.border).frame(height: 1)
            HStack(spacing: 8) {
                Image(systemName: "arrow.counterclockwise.circle")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.ink3)
                Text("Every file it edits is backed up first.")
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink3)
                Spacer()
                Button(log == nil ? "Cancel" : "Done") { dismiss() }
                    .buttonStyle(SBButtonStyle(log == nil ? .secondary : .primary))
                    .keyboardShortcut(.cancelAction)
                if log == nil {
                    Button(applying ? "Applying..." : "Apply") { Task { await apply() } }
                        .buttonStyle(SBButtonStyle(.primary))
                        .keyboardShortcut(.defaultAction)
                        .disabled(diff == nil || applying)
                }
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .frame(width: 760, height: 580)
        .background(Theme.canvas)
        .task {
            guard let api = model.api else { return }
            do {
                diff = try await api.get("/api/harnesses/\(harness.id)/diff")
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func apply() async {
        guard let api = model.api else { return }
        applying = true
        defer { applying = false }
        do {
            let result: HarnessApplyResult = try await api.post("/api/harnesses/\(harness.id)/apply")
            log = result.log
            onApplied()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
