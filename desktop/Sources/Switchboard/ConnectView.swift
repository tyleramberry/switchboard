import SwiftUI
import SwitchboardCore

/// Shown until the app reaches a `switchboard ui` server: attaching to one
/// that's already running, or starting one for Home.
struct ConnectView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            HStack(spacing: 10) {
                BrandMark(size: 22)
                Text("Switchboard")
                    .font(.system(size: 15, weight: .semibold))
            }
            Text("One Home for\nevery agent.")
                .font(.system(size: 56, weight: .semibold))
                .foregroundStyle(Theme.ink)
                .lineSpacing(-6)
            Text("Memory, skills, secrets, to-dos and decisions from \(model.home.displayPath), shared by Hermes, Claude Code, Codex and Grokbot. Everything stays on this Mac.")
                .font(.title3)
                .foregroundStyle(Theme.ink2)
                .frame(maxWidth: 520, alignment: .leading)

            switch model.connection {
            case .connecting(let message):
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(message).foregroundStyle(Theme.ink2)
                }
            case .failed(let message):
                VStack(alignment: .leading, spacing: 14) {
                    ErrorBanner(message: message)
                        .frame(maxWidth: 560)
                    HStack {
                        Button("Try again") { model.reconnect() }
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.accent)
                            .keyboardShortcut(.defaultAction)
                        SettingsLink { Text("Settings…") }
                        Button("Reveal Home") { model.revealHome() }
                    }
                }
            case .connected:
                EmptyView()
            }
        }
        .padding(64)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// The Web UI's mark: a filled square with a cut-out center.
struct BrandMark: View {
    var size: CGFloat = 16

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.25)
            .fill(Theme.ink)
            .frame(width: size, height: size)
            .overlay(
                RoundedRectangle(cornerRadius: size * 0.12)
                    .fill(Theme.canvas)
                    .padding(size * 0.31)
            )
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var homePath = ""
    @State private var cliPath = ""

    var body: some View {
        Form {
            Section("Home") {
                TextField("Home folder", text: $homePath, prompt: Text("~/agent-home"))
                    .onSubmit { model.setHomePath(homePath) }
                HStack {
                    Button("Choose…") { chooseHome() }
                    Button("Use default") {
                        homePath = ""
                        model.setHomePath("")
                    }
                    Spacer()
                    Button("Save") { model.setHomePath(homePath) }
                        .keyboardShortcut(.defaultAction)
                }
                Text("Empty means $SWITCHBOARD_HOME, then ~/agent-home, the same as the CLI.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Section("Server") {
                LabeledContent("Status", value: model.serverDescription)
                TextField("switchboard command", text: $cliPath, prompt: Text("found on PATH"))
                    .onSubmit { model.setCLIPath(cliPath) }
                Text("Used only when no UI is running for this Home. The app starts `switchboard ui` on a free port and stops it when you quit.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                HStack {
                    Button("Open in Browser") { model.openWebUI() }
                        .disabled(!model.isConnected)
                    Spacer()
                    Button("Reconnect") {
                        model.setCLIPath(cliPath)
                        model.reconnect()
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 500)
        .onAppear {
            homePath = UserDefaults.standard.string(forKey: AppModel.homePathKey) ?? ""
            cliPath = UserDefaults.standard.string(forKey: AppModel.cliPathKey) ?? ""
        }
    }

    private func chooseHome() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.directoryURL = model.home.root
        if panel.runModal() == .OK, let url = panel.url {
            homePath = url.path
            model.setHomePath(url.path)
        }
    }
}
