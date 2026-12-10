import SwiftUI
import SwitchboardCore

// MARK: - Load State & Feedback

/// Shared load/error/ready wrapper for screens that fetch on appear.
enum LoadState<Value> {
    case loading
    case failed(String)
    case ready(Value)

    var value: Value? {
        if case .ready(let value) = self { return value }
        return nil
    }
}

struct LoadingView: View {
    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
                .controlSize(.small)
            Text("Loading")
                .font(SBFont.caption)
                .foregroundStyle(Theme.ink3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ErrorBanner: View {
    let message: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12))
                .foregroundStyle(Theme.danger)
            Text(message)
                .font(SBFont.callout)
                .foregroundStyle(Theme.danger)
                .textSelection(.enabled)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.danger.opacity(0.22), lineWidth: 1))
    }
}

struct FailedView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            ErrorBanner(message: message)
                .frame(maxWidth: 480)
            Button("Try again", action: retry)
                .buttonStyle(SBButtonStyle(.secondary))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct EmptyStateView: View {
    let title: String
    let systemImage: String
    var message: String? = nil

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: systemImage)
                .font(.system(size: 24, weight: .light))
                .foregroundStyle(Theme.ink3)
                .frame(width: 48, height: 48)
                .background(Theme.surface2.opacity(0.75), in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border, lineWidth: 1))
            Text(title)
                .font(SBFont.cardTitle)
                .foregroundStyle(Theme.ink)
            if let message {
                Text(message)
                    .font(SBFont.callout)
                    .foregroundStyle(Theme.ink3)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 340)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Buttons

enum SBButtonVariant {
    case primary
    case accent
    case secondary
    case ghost
    case danger
}

enum SBButtonSize {
    case small
    case regular
}

/// Custom flat, tactile macOS button style replacing stock Aqua controls.
struct SBButtonStyle: ButtonStyle {
    let variant: SBButtonVariant
    let size: SBButtonSize

    init(_ variant: SBButtonVariant = .secondary, size: SBButtonSize = .regular) {
        self.variant = variant
        self.size = size
    }

    func makeBody(configuration: Configuration) -> some View {
        SBButtonBody(configuration: configuration, variant: variant, size: size)
    }
}

private struct SBButtonBody: View {
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHovering = false
    let configuration: ButtonStyle.Configuration
    let variant: SBButtonVariant
    let size: SBButtonSize

    var body: some View {
        configuration.label
            .font(size == .small ? SBFont.captionMedium : SBFont.bodyMedium)
            .foregroundStyle(foreground)
            .padding(.horizontal, size == .small ? 9 : 12)
            .padding(.vertical, size == .small ? 4.5 : 6.5)
            .background(background, in: RoundedRectangle(cornerRadius: size == .small ? 6 : 7))
            .overlay(
                RoundedRectangle(cornerRadius: size == .small ? 6 : 7)
                    .stroke(border, lineWidth: border == .clear ? 0 : 1)
            )
            .shadow(color: shadowColor, radius: 1, y: 0.5)
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .opacity(isEnabled ? 1 : 0.45)
            .animation(.easeOut(duration: 0.12), value: isHovering)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
            .onHover { isHovering = $0 }
            .contentShape(RoundedRectangle(cornerRadius: size == .small ? 6 : 7))
    }

    private var foreground: Color {
        switch variant {
        case .primary: return Theme.inkInverted
        case .accent: return .white
        case .secondary: return Theme.ink
        case .ghost: return isHovering ? Theme.ink : Theme.ink2
        case .danger: return Theme.danger
        }
    }

    private var background: Color {
        switch variant {
        case .primary:
            return isHovering ? Theme.ink.opacity(0.88) : Theme.ink
        case .accent:
            return isHovering ? Theme.accent.opacity(0.90) : Theme.accent
        case .secondary:
            return isHovering ? Theme.surfaceHover : Theme.surface
        case .ghost:
            return isHovering ? Theme.surfaceHover.opacity(0.85) : .clear
        case .danger:
            return isHovering ? Theme.danger.opacity(0.16) : Theme.danger.opacity(0.09)
        }
    }

    private var border: Color {
        switch variant {
        case .primary, .accent, .ghost: return .clear
        case .secondary: return isHovering ? Theme.borderStrong : Theme.border
        case .danger: return Theme.danger.opacity(isHovering ? 0.35 : 0.22)
        }
    }

    private var shadowColor: Color {
        switch variant {
        case .secondary, .primary, .accent: return Theme.shadow
        case .ghost, .danger: return .clear
        }
    }
}

struct SBIconButton: View {
    let systemImage: String
    var help: String = ""
    var tone: Tone = .neutral
    var size: CGFloat = 28
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(tone == .neutral ? (hovering ? Theme.ink : Theme.ink2) : tone.color)
                .frame(width: size, height: size)
                .background(
                    hovering ? Theme.surfaceHover : Color.clear,
                    in: RoundedRectangle(cornerRadius: 6)
                )
                .contentShape(RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(help)
    }
}

// MARK: - Inputs & Controls

struct SBSearchBar: View {
    let placeholder: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding? = nil

    @State private var hovering = false

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.ink3)
            field
                .font(SBFont.callout)
                .foregroundStyle(Theme.ink)
                .textFieldStyle(.plain)
            if !text.isEmpty {
                Button {
                    text = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.ink3)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 7.5)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .stroke(hovering ? Theme.borderStrong : Theme.border, lineWidth: 1)
        )
        .onHover { hovering = $0 }
    }

    @ViewBuilder private var field: some View {
        if let focus {
            TextField(placeholder, text: $text).focused(focus)
        } else {
            TextField(placeholder, text: $text)
        }
    }
}

struct SBTextField: View {
    let placeholder: String
    @Binding var text: String
    var monospace: Bool = false
    var secure: Bool = false
    var onSubmit: (() -> Void)? = nil

    @FocusState private var isFocused: Bool

    var body: some View {
        Group {
            if secure {
                SecureField(placeholder, text: $text)
            } else {
                TextField(placeholder, text: $text)
            }
        }
        .font(monospace ? SBFont.monoBody : SBFont.callout)
        .foregroundStyle(Theme.ink)
        .textFieldStyle(.plain)
        .focused($isFocused)
        .onSubmit { onSubmit?() }
        .padding(.horizontal, 10)
        .padding(.vertical, 7.5)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 7))
        .overlay(
            RoundedRectangle(cornerRadius: 7)
                .stroke(isFocused ? Theme.accent.opacity(0.75) : Theme.border, lineWidth: 1)
        )
    }
}

struct SBSegmentedControl<Option: Hashable>: View {
    struct Item: Identifiable {
        let value: Option
        let label: String
        var count: Int? = nil
        var id: Option { value }
    }

    let items: [Item]
    @Binding var selection: Option
    @Namespace private var ns

    var body: some View {
        HStack(spacing: 2) {
            ForEach(items) { item in
                let active = selection == item.value
                Button {
                    withAnimation(.spring(response: 0.22, dampingFraction: 0.86)) {
                        selection = item.value
                    }
                } label: {
                    HStack(spacing: 5) {
                        Text(item.label)
                            .font(SBFont.captionMedium)
                            .foregroundStyle(active ? Theme.ink : Theme.ink2)
                        if let count = item.count, count > 0 {
                            Text("\(count)")
                                .font(SBFont.monoMicro)
                                .monospacedDigit()
                                .foregroundStyle(active ? Theme.ink2 : Theme.ink3)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(
                                    active ? Theme.surface2 : Theme.surfaceHover.opacity(0.6),
                                    in: Capsule()
                                )
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background {
                        if active {
                            RoundedRectangle(cornerRadius: 6)
                                .fill(Theme.surfaceElevated)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.border, lineWidth: 0.75))
                                .shadow(color: Theme.shadow, radius: 1.5, y: 0.5)
                                .matchedGeometryEffect(id: "seg-thumb", in: ns)
                        }
                    }
                    .contentShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border.opacity(0.7), lineWidth: 1))
    }
}

struct SBMenuPicker<Option: Hashable>: View {
    let label: String
    var icon: String? = nil
    let options: [(value: Option, title: String)]
    @Binding var selection: Option

    @State private var hovering = false

    private var currentTitle: String {
        options.first(where: { $0.value == selection })?.title ?? label
    }

    var body: some View {
        Menu {
            ForEach(options, id: \.value) { opt in
                Button {
                    selection = opt.value
                } label: {
                    HStack {
                        Text(opt.title)
                        if opt.value == selection {
                            Image(systemName: "checkmark")
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 6) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                }
                Text(currentTitle)
                    .font(SBFont.captionMedium)
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(hovering ? Theme.surfaceHover : Theme.surface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(hovering ? Theme.borderStrong : Theme.border, lineWidth: 1))
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { hovering = $0 }
    }
}

struct SBToggle: View {
    let title: String
    @Binding var isOn: Bool

    var body: some View {
        Button {
            withAnimation(.spring(response: 0.2, dampingFraction: 0.85)) {
                isOn.toggle()
            }
        } label: {
            HStack(spacing: 8) {
                ZStack(alignment: isOn ? .trailing : .leading) {
                    Capsule()
                        .fill(isOn ? Theme.accent : Theme.surface2)
                        .frame(width: 30, height: 17)
                        .overlay(Capsule().stroke(isOn ? Color.clear : Theme.borderStrong, lineWidth: 1))
                    Circle()
                        .fill(Color.white)
                        .frame(width: 13, height: 13)
                        .shadow(color: .black.opacity(0.18), radius: 1, y: 0.5)
                        .padding(2)
                }
                if !title.isEmpty {
                    Text(title)
                        .font(SBFont.callout)
                        .foregroundStyle(Theme.ink2)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct SBKeycap: View {
    let text: String

    var body: some View {
        Text(text)
            .font(SBFont.monoMicro)
            .foregroundStyle(Theme.ink3)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 4))
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.borderStrong.opacity(0.8), lineWidth: 0.75))
    }
}

// MARK: - Master-Detail Split & List Rows

/// Clean hairline split replacing stock macOS HSplitView + Aqua List chrome.
struct SBSplitPane<Master: View, Detail: View>: View {
    var masterWidth: CGFloat = 350
    @ViewBuilder var master: Master
    @ViewBuilder var detail: Detail

    var body: some View {
        HStack(spacing: 0) {
            master
                .frame(width: masterWidth)
                .frame(maxHeight: .infinity)
            Rectangle()
                .fill(Theme.border)
                .frame(width: 1)
            detail
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Interactive selectable row for custom master lists.
struct SBListRow<Content: View>: View {
    let selected: Bool
    let action: () -> Void
    @ViewBuilder var content: Content

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 0) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(selected ? Theme.accent : Color.clear)
                    .frame(width: 2.5)
                    .padding(.vertical, 6)
                content
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(
                selected ? Theme.selection : (hovering ? Theme.surfaceHover.opacity(0.55) : Color.clear),
                in: RoundedRectangle(cornerRadius: 8)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

// MARK: - Badges, Pills, Cards, Headers

struct Pill: View {
    let text: String
    var tone: Tone = .neutral

    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(tone.color).frame(width: 5.5, height: 5.5)
            Text(text)
        }
        .font(SBFont.captionMedium)
        .foregroundStyle(tone == .neutral ? Theme.ink2 : tone.color)
        .padding(.horizontal, 8)
        .padding(.vertical, 2.5)
        .background(tone.color.opacity(0.11), in: Capsule())
    }
}

struct Tag: View {
    let text: String

    var body: some View {
        Text(text)
            .font(SBFont.monoSmall)
            .foregroundStyle(Theme.ink2)
            .padding(.horizontal, 6.5)
            .padding(.vertical, 2)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 5))
    }
}

struct PriorityBadge: View {
    let priority: String

    var body: some View {
        Text(priority.uppercased())
            .font(SBFont.monoMicro)
            .foregroundStyle(Theme.priority(priority))
            .padding(.horizontal, 5.5)
            .padding(.vertical, 1.5)
            .background(Theme.priority(priority).opacity(0.13), in: RoundedRectangle(cornerRadius: 4))
    }
}

/// Elevated surface card with hairline border and subtle depth.
struct Card<Content: View>: View {
    var padding: CGFloat = 18
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay(RoundedRectangle(cornerRadius: 11).stroke(Theme.border, lineWidth: 1))
            .shadow(color: Theme.shadow, radius: 3, y: 1)
    }
}

struct SectionHeader: View {
    let title: String
    var trailing: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title.uppercased())
                .font(SBFont.micro)
                .tracking(0.8)
                .foregroundStyle(Theme.ink3)
            Spacer()
            if let trailing {
                Text(trailing)
                    .font(SBFont.monoSmall)
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
            }
        }
    }
}

/// Page title row used at the top of every section.
struct PageHeader<Actions: View>: View {
    let title: String
    var subtitle: String? = nil
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(SBFont.pageTitle)
                        .tracking(-0.4)
                        .foregroundStyle(Theme.ink)
                    if let subtitle {
                        Text(subtitle)
                            .font(SBFont.caption)
                            .foregroundStyle(Theme.ink3)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer()
                HStack(spacing: 8) { actions }
            }
            .padding(.horizontal, 28)
            .padding(.top, 22)
            .padding(.bottom, 16)
        }
    }
}

extension PageHeader where Actions == EmptyView {
    init(title: String, subtitle: String? = nil) {
        self.init(title: title, subtitle: subtitle) { EmptyView() }
    }
}

// MARK: - Markdown & Diffs

/// Markdown rendered block by block: headings, bullets, code fences, tables
/// and paragraphs with inline styling.
struct MarkdownText: View {
    let source: String

    private enum Block: Hashable {
        case heading(Int, String)
        case bullet(String)
        case numbered(String, String)
        case code(String)
        case table([[String]])
        case paragraph(String)
        case rule
    }

    private var blocks: [Block] {
        var out: [Block] = []
        var paragraph: [String] = []
        var code: [String]? = nil
        var table: [[String]] = []
        func flush() {
            if !paragraph.isEmpty { out.append(.paragraph(paragraph.joined(separator: " "))) }
            paragraph = []
            if !table.isEmpty { out.append(.table(table)) }
            table = []
        }
        for raw in stripFrontmatter(source).components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if code == nil, line.hasPrefix("|") {
                if !paragraph.isEmpty { out.append(.paragraph(paragraph.joined(separator: " "))); paragraph = [] }
                let cells = line.trimmingCharacters(in: CharacterSet(charactersIn: "|")).components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
                if !cells.allSatisfy({ $0.allSatisfy { "-: ".contains($0) } }) { table.append(cells) }
                continue
            }
            if !table.isEmpty { out.append(.table(table)); table = [] }
            if line.hasPrefix("```") {
                if let lines = code { out.append(.code(lines.joined(separator: "\n"))); code = nil }
                else { flush(); code = [] }
                continue
            }
            if code != nil { code?.append(raw); continue }
            if line.isEmpty { flush(); continue }
            if line == "---" || line == "***" { flush(); out.append(.rule); continue }
            if let hashes = line.firstIndex(where: { $0 != "#" }), line.hasPrefix("#"), line[hashes] == " " {
                flush()
                out.append(.heading(line.distance(from: line.startIndex, to: hashes), String(line[hashes...]).trimmingCharacters(in: .whitespaces)))
                continue
            }
            if line.hasPrefix("- ") || line.hasPrefix("* ") {
                flush(); out.append(.bullet(String(line.dropFirst(2)))); continue
            }
            if let dot = line.firstIndex(of: "."), line[..<dot].allSatisfy(\.isNumber), !line[..<dot].isEmpty, line[line.index(after: dot)...].hasPrefix(" ") {
                flush(); out.append(.numbered(String(line[...dot]), String(line[line.index(after: dot)...]).trimmingCharacters(in: .whitespaces))); continue
            }
            paragraph.append(line)
        }
        if let lines = code { out.append(.code(lines.joined(separator: "\n"))) }
        flush()
        return out
    }

    private func stripFrontmatter(_ s: String) -> String {
        guard s.hasPrefix("---\n"), let end = s.range(of: "\n---", range: s.index(s.startIndex, offsetBy: 4)..<s.endIndex) else { return s }
        return String(s[end.upperBound...])
    }

    private func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .heading(let level, let text):
                    Text(inline(text))
                        .font(SBFont.sans(level == 1 ? 19 : level == 2 ? 15.5 : 14, weight: .semibold))
                        .tracking(level == 1 ? -0.3 : -0.15)
                        .foregroundStyle(Theme.ink)
                        .padding(.top, 6)
                case .bullet(let text):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle()
                            .fill(Theme.ink3)
                            .frame(width: 4, height: 4)
                            .offset(y: -2)
                        Text(inline(text))
                    }
                case .numbered(let number, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text(number)
                            .font(SBFont.monoSmall)
                            .foregroundStyle(Theme.ink3)
                            .monospacedDigit()
                        Text(inline(text))
                    }
                case .table(let rows):
                    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 6) {
                        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                            GridRow {
                                ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                    Text(inline(cell))
                                        .font(index == 0 ? SBFont.captionMedium : SBFont.callout)
                                        .foregroundStyle(index == 0 ? Theme.ink : Theme.ink2)
                                }
                            }
                            if index == 0 {
                                Rectangle().fill(Theme.border).frame(height: 1)
                            }
                        }
                    }
                    .padding(12)
                    .background(Theme.surface2.opacity(0.65), in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                case .code(let text):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(text)
                            .font(SBFont.monoBody)
                            .foregroundStyle(Theme.ink)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
                case .paragraph(let text):
                    Text(inline(text))
                        .lineSpacing(3.5)
                case .rule:
                    Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 4)
                }
            }
        }
        .font(SBFont.body)
        .foregroundStyle(Theme.ink)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Unified diff with added/removed lines tinted.
struct DiffView: View {
    let diff: String

    var body: some View {
        ScrollView(.horizontal, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(diff.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                    Text(line.isEmpty ? " " : line)
                        .font(SBFont.monoSmall)
                        .foregroundStyle(color(line))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(background(line))
                }
            }
            .padding(.vertical, 6)
            .textSelection(.enabled)
        }
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border, lineWidth: 1))
    }

    private func color(_ line: String) -> Color {
        if line.hasPrefix("+++") || line.hasPrefix("---") || line.hasPrefix("@@") { return Theme.ink3 }
        if line.hasPrefix("+") { return Theme.ok }
        if line.hasPrefix("-") { return Theme.danger }
        return Theme.ink2
    }

    private func background(_ line: String) -> Color {
        if line.hasPrefix("+++") || line.hasPrefix("---") { return .clear }
        if line.hasPrefix("+") { return Theme.ok.opacity(0.09) }
        if line.hasPrefix("-") { return Theme.danger.opacity(0.09) }
        return .clear
    }
}
