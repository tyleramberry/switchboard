import SwiftUI
import SwitchboardCore

/// Secret names, what may use them, and whether a value is stored. Values
/// are write-only here exactly as in the Web UI: nothing can read one back.
/// Manifest entries (hosts, commands) are edited in the Web UI, which runs
/// the doctor live as you type.
struct SecretsView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<SecretsState> = .loading
    @State private var settingValueFor: SecretEntry?
    @State private var deleting: SecretEntry?
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Secrets", subtitle: "Agents use these through secret_run and never see the value") {
                Button("Edit manifest in Browser") { model.openWebUI() }
            }
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 8) }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let s): content(s)
            }
        }
        .task(id: model.reloadToken) { await load() }
        .sheet(item: $settingValueFor) { entry in
            SetValueSheet(entry: entry, present: state.value?.presence(of: entry.name) == .present) {
                Task { await load() }
            }
        }
        .confirmationDialog("Delete \(deleting?.name ?? "")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
            Button("Delete entry and value", role: .destructive) {
                if let entry = deleting { Task { await delete(entry) } }
            }
        } message: {
            Text("Removes it from secrets.manifest.yaml, deletes the stored value, and re-pins the manifest.")
        }
    }

    private func content(_ s: SecretsState) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    Pill(text: s.pin == "pinned" ? "manifest pinned" : s.pin == "tampered" ? "manifest changed since pinned" : "manifest \(s.pin)",
                         tone: s.pin == "pinned" ? .ok : s.pin == "tampered" ? .danger : .warn)
                    Spacer()
                }
                if let err = s.error { ErrorBanner(message: err) }
                ForEach(s.findings, id: \.self) { f in
                    Label(f.message, systemImage: f.severity == "error" ? "xmark.octagon" : "exclamationmark.triangle")
                        .font(.callout)
                        .foregroundStyle(Theme.severity(f.severity))
                }
                if s.entries.isEmpty && s.error == nil {
                    EmptyStateView(title: "No secrets yet", systemImage: "key", message: "Add one in the Web UI or with `switchboard secret`.")
                }
                ForEach(s.entries) { entry in
                    SecretCard(entry: entry, presence: s.presence(of: entry.name),
                               onSetValue: { settingValueFor = entry },
                               onDelete: { deleting = entry })
                }
            }
            .padding(.horizontal, 28)
            .padding(.bottom, 28)
        }
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            state = .ready(try await api.get("/api/secrets"))
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func delete(_ entry: SecretEntry) async {
        guard let api = model.api else { return }
        do {
            let _: JSONValue = try await api.delete("/api/secrets/entry", query: ["name": entry.name])
            error = nil
            model.show("Deleted \(entry.name)")
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct SecretCard: View {
    let entry: SecretEntry
    let presence: SecretPresence
    let onSetValue: () -> Void
    let onDelete: () -> Void

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text(entry.name).font(.system(size: 14, weight: .semibold, design: .monospaced))
                    presencePill
                    Spacer()
                    Button(presence == .present ? "Rotate value…" : "Set value…", action: onSetValue)
                    Button(role: .destructive, action: onDelete) { Image(systemName: "trash") }
                        .help("Delete entry")
                }
                if !entry.purpose.isEmpty {
                    Text(entry.purpose).foregroundStyle(Theme.ink2)
                }
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 6) {
                    row("Store", "\(entry.store)\(entry.service.map { " · \($0)" } ?? "")\(entry.account.map { "/\($0)" } ?? "")")
                    if let env = entry.env { row("Env", env) }
                    row("Hosts", entry.hosts.isEmpty ? "none" : entry.hosts.joined(separator: ", "))
                    if let http = entry.http { row("HTTP", "\(http.header): \(http.template ?? "")") }
                    if !entry.commands.isEmpty {
                        row("Commands", entry.commands.map { ([$0.program] + ($0.args ?? [])).joined(separator: " ") }.joined(separator: "\n"))
                    }
                }
            }
        }
    }

    @ViewBuilder private var presencePill: some View {
        switch presence {
        case .present: Pill(text: "value stored", tone: .ok)
        case .missing: Pill(text: "no value", tone: .warn)
        case .unknown(let why): Pill(text: why, tone: .danger)
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        GridRow {
            Text(label).font(.caption).foregroundStyle(Theme.ink3)
            Text(value).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.ink2).textSelection(.enabled)
        }
    }
}

private struct SetValueSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let entry: SecretEntry
    let present: Bool
    let onSaved: () -> Void
    @State private var value = ""
    @State private var error: String?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(present ? "Rotate \(entry.name)" : "Set \(entry.name)").font(.headline)
            SecureField("Paste the value", text: $value)
                .textFieldStyle(.roundedBorder)
                .onSubmit { Task { await save() } }
            Text("Written straight to \(entry.store). It is never shown again, here or anywhere else.")
                .font(.caption)
                .foregroundStyle(Theme.ink3)
            if let error { ErrorBanner(message: error) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(saving ? "Saving…" : "Save") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(value.count < 4 || saving)
            }
        }
        .padding(20)
        .frame(width: 440)
    }

    private func save() async {
        guard let api = model.api, value.count >= 4 else { return }
        saving = true
        defer { saving = false }
        do {
            let _: JSONValue = try await api.post("/api/secrets/value", body: ["name": .string(entry.name), "value": .string(value)])
            value = ""
            model.show("Stored \(entry.name)")
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
