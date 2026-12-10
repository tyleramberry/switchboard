import SwiftUI
import SwitchboardCore

/// Secret names, what may use them, and whether a value is stored. Values
/// are write-only here exactly as in the Web UI: nothing can read one back.
/// Manifest entries (hosts, commands) are edited in a native sheet, which
/// submits to `/api/secrets/entry` so the doctor validates and re-pins.
struct SecretsView: View {
    @Environment(AppModel.self) private var model
    @State private var state: LoadState<SecretsState> = .loading
    @State private var settingValueFor: SecretEntry?
    @State private var editing: SecretDraft?
    @State private var deleting: SecretEntry?
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "Secrets", subtitle: "Agents use these through secret_run and never see the value") {
                Button("Open in Browser") { model.openWebUI() }
                    .buttonStyle(.bordered)
                Button {
                    editing = SecretDraft()
                } label: {
                    Label("Add secret", systemImage: "plus")
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut("n", modifiers: .command)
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
        .sheet(item: $editing) { draft in
            SecretEditorSheet(draft: draft) {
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
                    EmptyStateView(title: "No secrets yet", systemImage: "key", message: "Add one here or with `switchboard secret`.")
                }
                ForEach(s.entries) { entry in
                    SecretCard(entry: entry, presence: s.presence(of: entry.name),
                               onSetValue: { settingValueFor = entry },
                               onEdit: { editing = SecretDraft(entry) },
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
    let onEdit: () -> Void
    let onDelete: () -> Void

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text(entry.name).font(.system(size: 14, weight: .semibold, design: .monospaced))
                    presencePill
                    Spacer()
                    Button("Edit", action: onEdit)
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

/// Editable form of a manifest entry. Only the allowlist and routing fields
/// exist here; a secret value is never part of the draft.
private struct SecretDraft: Identifiable {
    let id = UUID()
    let isNew: Bool
    var name = ""
    var purpose = ""
    var store = "keychain"
    var service = "switchboard"
    var account = ""
    var env = ""
    var hosts = ""
    var httpHeader = ""
    var httpTemplate = ""
    var commands = ""
    var timeoutSec = "30"

    init() {
        isNew = true
    }

    init(_ entry: SecretEntry) {
        isNew = false
        name = entry.name
        purpose = entry.purpose
        store = entry.store
        service = entry.service ?? "switchboard"
        account = entry.account ?? ""
        env = entry.env ?? ""
        hosts = entry.hosts.joined(separator: ", ")
        httpHeader = entry.http?.header ?? ""
        httpTemplate = entry.http?.template ?? ""
        commands = entry.commands.map { ([$0.program] + ($0.args ?? [])).joined(separator: "  ") }.joined(separator: "\n")
        timeoutSec = String(entry.timeout_sec ?? 30)
    }
}

private struct SaveEntryResult: Decodable {
    let ok: Bool
    let name: String
    let pinned: String
    let findings: [DoctorFinding]
}

private struct EntryValidation: Decodable {
    let ok: Bool
    let errors: [String]
    let findings: [DoctorFinding]
}

private struct SecretEditorSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: SecretDraft
    let onSaved: () -> Void
    @State private var error: String?
    @State private var validation: EntryValidation?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(draft.isNew ? "Add secret" : "Edit \(draft.name)").font(.headline)
            ScrollView {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 10) {
                    GridRow {
                        field("Name", hint: "UPPER_SNAKE") {
                            TextField("", text: $draft.name)
                                .textFieldStyle(.roundedBorder)
                                .disabled(!draft.isNew)
                        }
                        field("Env var", hint: "defaults to name") {
                            TextField("", text: $draft.env)
                                .textFieldStyle(.roundedBorder)
                        }
                    }
                    GridRow {
                        field("Purpose") {
                            TextField("", text: $draft.purpose)
                                .textFieldStyle(.roundedBorder)
                        }
                        .gridCellColumns(2)
                    }
                    GridRow {
                        field("Store", hint: "keychain or 1password") {
                            TextField("", text: $draft.store)
                                .textFieldStyle(.roundedBorder)
                        }
                        field("Service") {
                            TextField("", text: $draft.service)
                                .textFieldStyle(.roundedBorder)
                        }
                    }
                    GridRow {
                        field("Account", hint: "defaults to name") {
                            TextField("", text: $draft.account)
                                .textFieldStyle(.roundedBorder)
                        }
                        field("Timeout (seconds)") {
                            TextField("", text: $draft.timeoutSec)
                                .textFieldStyle(.roundedBorder)
                        }
                    }
                    GridRow {
                        field("Allowed hosts", hint: "comma separated, exact hosts") {
                            TextField("", text: $draft.hosts)
                                .textFieldStyle(.roundedBorder)
                        }
                        .gridCellColumns(2)
                    }
                    GridRow {
                        field("HTTP header", hint: "optional") {
                            TextField("Authorization", text: $draft.httpHeader)
                                .textFieldStyle(.roundedBorder)
                        }
                        field("HTTP template") {
                            TextField("Bearer {value}", text: $draft.httpTemplate)
                                .textFieldStyle(.roundedBorder)
                        }
                    }
                    GridRow {
                        field("Allowed commands", hint: "one per line: /program then arg regexes, two spaces apart") {
                            TextEditor(text: $draft.commands)
                                .font(.system(size: 12, design: .monospaced))
                                .frame(minHeight: 72)
                                .padding(4)
                                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 6))
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border))
                        }
                        .gridCellColumns(2)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Text("Saving validates with the manifest parser and doctor, writes secrets.manifest.yaml, then re-pins it. Values are set separately.")
                .font(.caption)
                .foregroundStyle(Theme.ink3)
            if let error { ErrorBanner(message: error) }
            if let validation { validationView(validation) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Validate") { Task { await validate() } }
                    .disabled(saving)
                Button(saving ? "Saving…" : "Save") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSave || saving)
            }
        }
        .padding(20)
        .frame(width: 560, height: 600)
    }

    private var canSave: Bool {
        !draft.name.trimmingCharacters(in: .whitespaces).isEmpty
    }

    @ViewBuilder private func field(_ label: String, hint: String? = nil, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(label).font(.caption).foregroundStyle(Theme.ink2)
                if let hint {
                    Text(hint).font(.caption2).foregroundStyle(Theme.ink3)
                }
            }
            content()
        }
    }

    @ViewBuilder private func validationView(_ v: EntryValidation) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if !v.ok {
                ForEach(v.errors, id: \.self) { ErrorBanner(message: $0) }
            } else if v.findings.isEmpty {
                Label("Valid. No doctor findings.", systemImage: "checkmark.circle")
                    .font(.caption)
                    .foregroundStyle(Theme.ok)
            } else {
                ForEach(v.findings, id: \.self) { f in
                    Label(f.message, systemImage: f.severity == "error" ? "xmark.octagon" : "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(Theme.severity(f.severity))
                }
            }
        }
    }

    private func entryJSON() -> JSONValue {
        var obj: [String: JSONValue] = [
            "name": .string(draft.name.trimmingCharacters(in: .whitespaces)),
            "purpose": .string(draft.purpose.trimmingCharacters(in: .whitespaces)),
            "store": .string(draft.store.trimmingCharacters(in: .whitespaces)),
            "service": .string(draft.service.trimmingCharacters(in: .whitespaces)),
            "account": .string(draft.account.trimmingCharacters(in: .whitespaces)),
            "env": .string(draft.env.trimmingCharacters(in: .whitespaces)),
            "hosts": .array(TextLists.split(draft.hosts).map(JSONValue.string)),
            "commands": .array(commandJSON()),
        ]
        let header = draft.httpHeader.trimmingCharacters(in: .whitespaces)
        let template = draft.httpTemplate.trimmingCharacters(in: .whitespaces)
        if !header.isEmpty || !template.isEmpty {
            obj["http"] = .object(["header": .string(header), "template": .string(template)])
        }
        if let timeout = Int(draft.timeoutSec.trimmingCharacters(in: .whitespaces)), timeout > 0 {
            obj["timeout_sec"] = .int(timeout)
        }
        return .object(obj)
    }

    private func commandJSON() -> [JSONValue] {
        draft.commands.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .map { line -> JSONValue in
                let parts = splitCommand(line)
                let program = parts.first ?? ""
                let args = Array(parts.dropFirst())
                return .object(["program": .string(program), "args": .array(args.map(JSONValue.string))])
            }
    }

    /// Split a command line on tab or two-or-more spaces, matching the Web UI.
    private func splitCommand(_ line: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: "\\s{2,}|\\t") else { return [line] }
        let range = NSRange(line.startIndex..<line.endIndex, in: line)
        let matches = regex.matches(in: line, range: range)
        var parts: [String] = []
        var last = line.startIndex
        for match in matches {
            if let r = Range(match.range, in: line) {
                parts.append(String(line[last..<r.lowerBound]))
                last = r.upperBound
            }
        }
        parts.append(String(line[last...]))
        return parts.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private func validate() async {
        guard let api = model.api else { return }
        let body: JSONValue = ["entry": entryJSON(), "mode": .string(draft.isNew ? "create" : "update")]
        do {
            let result: EntryValidation = try await api.post("/api/secrets/validate", body: body)
            validation = result
            error = nil
        } catch {
            self.error = error.localizedDescription
            validation = nil
        }
    }

    private func save() async {
        guard let api = model.api else { return }
        saving = true
        defer { saving = false }
        let body: JSONValue = ["entry": entryJSON()]
        do {
            if draft.isNew {
                let _: SaveEntryResult = try await api.post("/api/secrets/entry", body: body)
            } else {
                let _: SaveEntryResult = try await api.put("/api/secrets/entry", body: body)
            }
            model.show("Saved \(draft.name), manifest re-pinned")
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
            validation = nil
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
