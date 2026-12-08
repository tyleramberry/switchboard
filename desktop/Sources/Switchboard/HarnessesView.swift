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
                ScrollView {
                    VStack(spacing: 12) {
                        ForEach(list) { h in
                            Card {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack(alignment: .firstTextBaseline) {
                                        Text(h.label).font(.system(size: 15, weight: .semibold))
                                        Pill(text: h.state, tone: tone(h.state))
                                        if h.tested != "tested" { Tag(text: h.tested.lowercased()) }
                                        Spacer()
                                        if ["hermes", "claude-code"].contains(h.id) {
                                            Button(testing == h.id ? "Testing…" : "Test") { Task { await test(h) } }
                                                .disabled(testing != nil)
                                        }
                                        if h.state != "installed" && h.state != "manual" {
                                            Button(h.state == "not installed" ? "Install…" : "Review changes…") { reviewing = h }
                                                .buttonStyle(.borderedProminent)
                                        }
                                    }
                                    if !h.changedFiles.isEmpty {
                                        Text("Would change: \(h.changedFiles.joined(separator: ", "))")
                                            .font(.system(size: 11.5, design: .monospaced))
                                            .foregroundStyle(Theme.ink2)
                                    }
                                    ForEach(h.notes, id: \.self) { note in
                                        Text(note).font(.caption).foregroundStyle(Theme.ink3).textSelection(.enabled)
                                    }
                                    if let result = testResult, result.id == h.id {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Label(result.ok ? "Connected" : "Test failed", systemImage: result.ok ? "checkmark.circle" : "xmark.circle")
                                                .foregroundStyle(result.ok ? Theme.ok : Theme.danger)
                                            Text("$ \(result.command)\n\(result.output)")
                                                .font(.system(size: 11, design: .monospaced))
                                                .foregroundStyle(Theme.ink2)
                                                .lineLimit(12)
                                                .textSelection(.enabled)
                                                .padding(8)
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 28)
                    .padding(.bottom, 28)
                }
            }
        }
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
        VStack(alignment: .leading, spacing: 12) {
            Text("Set up \(harness.label)").font(.headline)
            if let log {
                Text("Applied").foregroundStyle(Theme.ok)
                Text(log.joined(separator: "\n"))
                    .font(.system(size: 11.5, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if let diff {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(diff.files, id: \.self) { f in
                            VStack(alignment: .leading, spacing: 4) {
                                Text("\(f.isNew ? "new " : "")\(f.path)").font(.system(size: 12, weight: .semibold, design: .monospaced))
                                DiffView(diff: f.diff)
                            }
                        }
                        if !diff.links.isEmpty {
                            SectionHeader(title: "Symlinks")
                            ForEach(diff.links, id: \.self) { l in
                                Text("\(l.link) → \(l.target)").font(.system(size: 11.5, design: .monospaced))
                            }
                        }
                        if diff.files.isEmpty && diff.links.isEmpty {
                            Text("Nothing to change.").foregroundStyle(Theme.ink2)
                        }
                    }
                }
            } else if error == nil {
                LoadingView().frame(height: 200)
            }
            if let error { ErrorBanner(message: error) }
            HStack {
                Text("Every file it edits is backed up first.").font(.caption).foregroundStyle(Theme.ink3)
                Spacer()
                Button(log == nil ? "Cancel" : "Done") { dismiss() }.keyboardShortcut(.cancelAction)
                if log == nil {
                    Button(applying ? "Applying…" : "Apply") { Task { await apply() } }
                        .keyboardShortcut(.defaultAction)
                        .disabled(diff == nil || applying)
                }
            }
        }
        .padding(20)
        .frame(width: 760, height: 560)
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
