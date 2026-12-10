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
                Button {
                    model.openWebUI()
                } label: {
                    Label("Open in Browser", systemImage: "arrow.up.right.square")
                }
                .buttonStyle(SBButtonStyle(.secondary))
                Button {
                    editing = SecretDraft()
                } label: {
                    Label("Add secret", systemImage: "plus")
                }
                .buttonStyle(SBButtonStyle(.primary))
                .keyboardShortcut("n", modifiers: .command)
            }
            if let error { ErrorBanner(message: error).padding(.horizontal, 28).padding(.bottom, 10) }
            switch state {
            case .loading: LoadingView()
            case .failed(let message): FailedView(message: message) { Task { await load() } }
            case .ready(let s): content(s)
            }
        }
        .background(Theme.canvas)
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
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Pill(text: s.pin == "pinned" ? "manifest pinned" : s.pin == "tampered" ? "manifest changed since pinned" : "manifest \(s.pin)",
                         tone: s.pin == "pinned" ? .ok : s.pin == "tampered" ? .danger : .warn)
                    Spacer()
                    if !s.entries.isEmpty {
                        Text("\(s.entries.count) \(s.entries.count == 1 ? "secret" : "secrets")")
                            .font(SBFont.monoSmall)
                            .monospacedDigit()
                            .foregroundStyle(Theme.ink3)
                    }
                }
                if let err = s.error { ErrorBanner(message: err) }
                if !s.findings.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(s.findings, id: \.self) { f in
                            FindingLine(finding: f)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface2.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                }
                if s.entries.isEmpty && s.error == nil {
                    EmptyStateView(title: "No secrets yet", systemImage: "key", message: "Add one here or with `switchboard secret`.")
                        .frame(minHeight: 320)
                }
                ForEach(s.entries) { entry in
                    SecretCard(entry: entry, presence: s.presence(of: entry.name),
                               onSetValue: { settingValueFor = entry },
                               onEdit: { editing = SecretDraft(entry) },
                               onDelete: { deleting = entry })
                }
            }
            .padding(.horizontal, 28)
            .padding(.top, 2)
            .padding(.bottom, 28)
            .frame(maxWidth: 980, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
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

private struct FindingLine: View {
    let finding: DoctorFinding

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: finding.severity == "error" ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                .font(.system(size: 11))
                .foregroundStyle(Theme.severity(finding.severity))
            Text(finding.message)
                .font(SBFont.callout)
                .foregroundStyle(finding.severity == "error" ? Theme.danger : Theme.ink2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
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
        Card(padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: "key.horizontal")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                        .frame(width: 24, height: 24)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 8) {
                            Text(entry.name)
                                .font(SBFont.mono(13.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .textSelection(.enabled)
                            presencePill
                        }
                        if !entry.purpose.isEmpty {
                            Text(entry.purpose)
                                .font(SBFont.callout)
                                .foregroundStyle(Theme.ink2)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 8)
                    HStack(spacing: 6) {
                        Button("Edit", action: onEdit)
                            .buttonStyle(SBButtonStyle(.secondary, size: .small))
                        Button(presence == .present ? "Rotate value..." : "Set value...", action: onSetValue)
                            .buttonStyle(SBButtonStyle(.secondary, size: .small))
                        SBIconButton(systemImage: "trash", help: "Delete entry", tone: .danger, size: 26, action: onDelete)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 13)

                Rectangle().fill(Theme.border).frame(height: 1)

                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 18, verticalSpacing: 7) {
                    row("Store", "\(entry.store)\(entry.service.map { " · \($0)" } ?? "")\(entry.account.map { "/\($0)" } ?? "")")
                    if let env = entry.env { row("Env", env) }
                    row("Hosts", entry.hosts.isEmpty ? "none" : entry.hosts.joined(separator: ", "))
                    if let http = entry.http { row("HTTP", "\(http.header): \(http.template ?? "")") }
                    if !entry.commands.isEmpty {
                        row("Commands", entry.commands.map { ([$0.program] + ($0.args ?? [])).joined(separator: " ") }.joined(separator: "\n"))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface2.opacity(0.35))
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
            Text(label.uppercased())
                .font(SBFont.micro)
                .tracking(0.6)
                .foregroundStyle(Theme.ink3)
                .gridColumnAlignment(.leading)
            Text(value)
                .font(SBFont.monoBody)
                .foregroundStyle(Theme.ink2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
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
    @FocusState private var commandsFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text(draft.isNew ? "Add secret" : "Edit secret")
                    .font(SBFont.sectionTitle)
                    .foregroundStyle(Theme.ink)
                if !draft.isNew {
                    Text(draft.name)
                        .font(SBFont.monoSmall)
                        .foregroundStyle(Theme.ink3)
                }
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 14)

            Rectangle().fill(Theme.border).frame(height: 1)

            ScrollView {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 14) {
                    GridRow {
                        field("Name", hint: "UPPER_SNAKE") {
                            SBTextField(placeholder: "API_TOKEN", text: $draft.name, monospace: true)
                                .disabled(!draft.isNew)
                                .opacity(draft.isNew ? 1 : 0.6)
                        }
                        field("Env var", hint: "defaults to name") {
                            SBTextField(placeholder: "", text: $draft.env, monospace: true)
                        }
                    }
                    GridRow {
                        field("Purpose") {
                            SBTextField(placeholder: "What agents use it for", text: $draft.purpose)
                        }
                        .gridCellColumns(2)
                    }
                    GridRow {
                        field("Store", hint: "keychain or 1password") {
                            SBTextField(placeholder: "keychain", text: $draft.store, monospace: true)
                        }
                        field("Service") {
                            SBTextField(placeholder: "switchboard", text: $draft.service, monospace: true)
                        }
                    }
                    GridRow {
                        field("Account", hint: "defaults to name") {
                            SBTextField(placeholder: "", text: $draft.account, monospace: true)
                        }
                        field("Timeout", hint: "seconds") {
                            SBTextField(placeholder: "30", text: $draft.timeoutSec, monospace: true)
                        }
                    }
                    GridRow {
                        field("Allowed hosts", hint: "comma separated, exact hosts") {
                            SBTextField(placeholder: "api.example.com", text: $draft.hosts, monospace: true)
                        }
                        .gridCellColumns(2)
                    }
                    GridRow {
                        field("HTTP header", hint: "optional") {
                            SBTextField(placeholder: "Authorization", text: $draft.httpHeader, monospace: true)
                        }
                        field("HTTP template") {
                            SBTextField(placeholder: "Bearer {value}", text: $draft.httpTemplate, monospace: true)
                        }
                    }
                    GridRow {
                        field("Allowed commands", hint: "one per line: /program then arg regexes, two spaces apart") {
                            TextEditor(text: $draft.commands)
                                .font(SBFont.monoBody)
                                .foregroundStyle(Theme.ink)
                                .scrollContentBackground(.hidden)
                                .focused($commandsFocused)
                                .frame(minHeight: 84)
                                .padding(6)
                                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 7))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 7)
                                        .stroke(commandsFocused ? Theme.accent.opacity(0.75) : Theme.border, lineWidth: 1)
                                )
                        }
                        .gridCellColumns(2)
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 18)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            VStack(alignment: .leading, spacing: 10) {
                Text("Saving validates with the manifest parser and doctor, writes secrets.manifest.yaml, then re-pins it. Values are set separately.")
                    .font(SBFont.caption)
                    .foregroundStyle(Theme.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                if let error { ErrorBanner(message: error) }
                if let validation { validationView(validation) }
            }
            .padding(.horizontal, 22)
            .padding(.bottom, 14)

            Rectangle().fill(Theme.border).frame(height: 1)
            HStack(spacing: 8) {
                Button("Validate") { Task { await validate() } }
                    .buttonStyle(SBButtonStyle(.ghost))
                    .disabled(saving)
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                Button(saving ? "Saving..." : "Save") { Task { await save() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSave || saving)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .frame(width: 580, height: 640)
        .background(Theme.canvas)
    }

    private var canSave: Bool {
        !draft.name.trimmingCharacters(in: .whitespaces).isEmpty
    }

    @ViewBuilder private func field(_ label: String, hint: String? = nil, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(label).font(SBFont.captionMedium).foregroundStyle(Theme.ink2)
                if let hint {
                    Text(hint).font(SBFont.caption).foregroundStyle(Theme.ink3).lineLimit(1)
                }
            }
            content()
        }
    }

    @ViewBuilder private func validationView(_ v: EntryValidation) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if !v.ok {
                ForEach(v.errors, id: \.self) { ErrorBanner(message: $0) }
            } else if v.findings.isEmpty {
                Pill(text: "Valid. No doctor findings.", tone: .ok)
            } else {
                ForEach(v.findings, id: \.self) { f in
                    FindingLine(finding: f)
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
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text(present ? "Rotate value" : "Set value")
                    .font(SBFont.sectionTitle)
                    .foregroundStyle(Theme.ink)
                Text(entry.name)
                    .font(SBFont.monoSmall)
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 16)

            VStack(alignment: .leading, spacing: 10) {
                SBTextField(placeholder: "Paste the value", text: $value, monospace: true, secure: true) {
                    Task { await save() }
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 10))
                        .foregroundStyle(Theme.ink3)
                    Text("Written straight to \(entry.store). It is never shown again, here or anywhere else.")
                        .font(SBFont.caption)
                        .foregroundStyle(Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let error { ErrorBanner(message: error) }
            }
            .padding(.horizontal, 22)

            Rectangle().fill(Theme.border).frame(height: 1).padding(.top, 18)
            HStack(spacing: 8) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(SBButtonStyle(.secondary))
                    .keyboardShortcut(.cancelAction)
                Button(saving ? "Saving..." : "Save") { Task { await save() } }
                    .buttonStyle(SBButtonStyle(.primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(value.count < 4 || saving)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .frame(width: 460)
        .background(Theme.canvas)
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
