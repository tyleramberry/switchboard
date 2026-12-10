import AppKit
import SwiftUI
import SwitchboardCore

@main
struct SwitchboardApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var model = AppModel()

    init() {
        SBFonts.register()
    }

    var body: some Scene {
        WindowGroup("Switchboard", id: "main") {
            RootView()
                .environment(model)
                .frame(minWidth: 980, minHeight: 640)
                .onAppear { appDelegate.model = model }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandMenu("Go") {
                ForEach(Array(AppSection.allCases.enumerated()), id: \.element) { index, section in
                    Button(section.title) { model.section = section }
                        .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: .command)
                        .disabled(!model.isConnected)
                }
                Divider()
                Button("Reload") { model.reload() }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(!model.isConnected)
                Button("Open in Browser") { model.openWebUI() }
                    .disabled(!model.isConnected)
                Button("Reveal Home in Finder") { model.revealHome() }
            }
            CommandGroup(after: .appSettings) {
                Button("Reconnect") { model.reconnect() }
            }
        }

        MenuBarExtra {
            MenuBarContent()
                .environment(model)
        } label: {
            MenuBarLabel(count: model.inboxOpen)
        }

        Settings {
            SettingsView()
                .environment(model)
        }
    }
}

/// A SwiftPM executable launches as a background process unless told
/// otherwise; this makes `swift run` behave like the bundled app. The app
/// stays alive with its window closed so the menu bar badge keeps working.
final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var model: AppModel?

    func applicationDidFinishLaunching(_ notification: Notification) {
        SBFonts.register()
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        MainActor.assumeIsolated { model?.shutdown() }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.isConnected {
                MainView()
            } else {
                ConnectView()
            }
        }
        .background(Theme.canvas)
        .tint(Theme.accent)
        .overlay(alignment: .bottom) {
            if let toast = model.toast {
                ToastPill(text: toast)
                    .padding(.bottom, 24)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(response: 0.32, dampingFraction: 0.86), value: model.toast)
        #if DEBUG
        .onAppear { DebugSnapshots.runIfRequested(model) }
        #endif
    }
}

/// Compact confirmation pill shown at the bottom of the window.
private struct ToastPill: View {
    let text: String

    private var isError: Bool {
        let lower = text.lowercased()
        return lower.hasPrefix("could not") || lower.hasPrefix("failed") || lower.contains("error")
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(isError ? Theme.danger : Theme.ok)
            Text(text)
                .font(SBFont.captionMedium)
                .foregroundStyle(Theme.inkInverted)
                .lineLimit(1)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 7.5)
        .background(Theme.ink, in: Capsule())
        .overlay(Capsule().stroke(Theme.hairline, lineWidth: 1))
        .shadow(color: Theme.modalShadow.opacity(0.6), radius: 14, y: 6)
        .shadow(color: Theme.shadow, radius: 1.5, y: 0.5)
    }
}

private struct MenuBarLabel: View {
    let count: Int

    var body: some View {
        if count > 0 {
            Label("\(count)", systemImage: "point.3.filled.connected.trianglepath.dotted")
                .labelStyle(.titleAndIcon)
        } else {
            Image(systemName: "point.3.connected.trianglepath.dotted")
        }
    }
}

private struct MenuBarContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        if !model.isConnected {
            Text("Not connected")
            Button("Reconnect") { model.reconnect() }
        } else if model.openInboxCards.isEmpty {
            Text("Inbox is clear")
        } else {
            Text("\(model.inboxOpen) decision\(model.inboxOpen == 1 ? "" : "s") waiting")
            ForEach(model.openInboxCards.prefix(8)) { card in
                Button(card.priority.uppercased() + "  " + card.title) {
                    model.pendingTarget = card.id
                    open(.inbox)
                }
            }
        }
        Divider()
        if model.isConnected {
            Text("\(model.todosOpen) open to-do\(model.todosOpen == 1 ? "" : "s")")
            Button("To-dos") { open(.todos) }
        }
        Button("Open Switchboard") { open(model.section ?? .dashboard) }
            .keyboardShortcut("o")
        Divider()
        Button("Quit Switchboard") { NSApp.terminate(nil) }
            .keyboardShortcut("q")
    }

    private func open(_ section: AppSection) {
        model.section = section
        if !NSApp.windows.contains(where: { $0.isVisible && $0.canBecomeMain }) {
            openWindow(id: "main")
        }
        NSApp.activate(ignoringOtherApps: true)
    }
}
