import SwiftUI
import SwitchboardCore

/// Shown until the app reaches a `switchboard ui` server: attaching to one
/// that's already running, or starting one for Home.
struct ConnectView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                BrandMark(size: 20)
                Text("Switchboard")
                    .font(SBFont.sans(15, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(Theme.ink)
            }
            .padding(.bottom, 40)

            (Text("One Home for\nevery ") + Text("agent.").font(SBFont.serif(58, italic: true)))
                .font(SBFont.serif(58))
                .tracking(-0.8)
                .lineSpacing(-4)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 20)

            Text("Memory, skills, secrets, to-dos and decisions from \(model.home.displayPath), shared by Hermes, Claude Code, Codex and Grokbot. Everything stays on this Mac.")
                .font(SBFont.sans(16))
                .lineSpacing(4)
                .foregroundStyle(Theme.ink2)
                .frame(maxWidth: 520, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 32)

            status
        }
        .padding(.horizontal, 72)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(Theme.canvas)
    }

    @ViewBuilder private var status: some View {
        switch model.connection {
        case .connecting(let message):
            HStack(spacing: 10) {
                ProgressView()
                    .controlSize(.small)
                    .scaleEffect(0.8)
                Text(message)
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink2)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Theme.border, lineWidth: 1))
        case .failed(let message):
            VStack(alignment: .leading, spacing: 16) {
                ErrorBanner(message: message)
                    .frame(maxWidth: 560)
                HStack(spacing: 8) {
                    Button("Try again") { model.reconnect() }
                        .buttonStyle(SBButtonStyle(.accent))
                        .keyboardShortcut(.defaultAction)
                    SettingsLink { Text("Settings") }
                        .buttonStyle(SBButtonStyle(.secondary))
                    Button("Reveal Home") { model.revealHome() }
                        .buttonStyle(SBButtonStyle(.ghost))
                }
            }
        case .connected:
            EmptyView()
        }
    }
}

/// The Web UI's mark: a filled square with a cut-out center.
struct BrandMark: View {
    var size: CGFloat = 16

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
            .fill(Theme.ink)
            .frame(width: size, height: size)
            .overlay(
                RoundedRectangle(cornerRadius: size * 0.12, style: .continuous)
                    .fill(Theme.canvas)
                    .padding(size * 0.31)
            )
    }
}

// MARK: - Settings

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var homePath = ""
    @State private var cliPath = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            section(title: "Home", note: "Empty means $SWITCHBOARD_HOME, then ~/agent-home, the same as the CLI.") {
                fieldLabel("Home folder")
                SBTextField(placeholder: "~/agent-home", text: $homePath, monospace: true) {
                    model.setHomePath(homePath)
                }
                HStack(spacing: 8) {
                    Button("Choose") { chooseHome() }
                        .buttonStyle(SBButtonStyle(.secondary, size: .small))
                    Button("Use default") {
                        homePath = ""
                        model.setHomePath("")
                    }
                    .buttonStyle(SBButtonStyle(.ghost, size: .small))
                    Spacer()
                    Button("Save") { model.setHomePath(homePath) }
                        .buttonStyle(SBButtonStyle(.primary, size: .small))
                        .keyboardShortcut(.defaultAction)
                }
            }

            section(title: "Server", note: "Used only when no UI is running for this Home. The app starts `switchboard ui` on a free port and stops it when you quit.") {
                HStack(spacing: 8) {
                    Circle()
                        .fill(model.isConnected ? Theme.ok : Theme.ink3)
                        .frame(width: 6, height: 6)
                    Text(model.serverDescription)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                }
                .padding(.bottom, 2)
                fieldLabel("switchboard command")
                SBTextField(placeholder: "found on PATH", text: $cliPath, monospace: true) {
                    model.setCLIPath(cliPath)
                }
                HStack(spacing: 8) {
                    Button("Open in Browser") { model.openWebUI() }
                        .buttonStyle(SBButtonStyle(.ghost, size: .small))
                        .disabled(!model.isConnected)
                    Spacer()
                    Button("Reconnect") {
                        model.setCLIPath(cliPath)
                        model.reconnect()
                    }
                    .buttonStyle(SBButtonStyle(.secondary, size: .small))
                }
            }
        }
        .padding(24)
        .frame(width: 500)
        .background(Theme.canvas)
        .onAppear {
            homePath = UserDefaults.standard.string(forKey: AppModel.homePathKey) ?? ""
            cliPath = UserDefaults.standard.string(forKey: AppModel.cliPathKey) ?? ""
        }
    }

    private func section<Content: View>(title: String, note: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeader(title: title)
            Card(padding: 16) {
                VStack(alignment: .leading, spacing: 10) {
                    content()
                }
            }
            Text(.init(note))
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 2)
        }
    }

    private func fieldLabel(_ text: String) -> some View {
        Text(text)
            .font(SBFont.captionMedium)
            .foregroundStyle(Theme.ink2)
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
