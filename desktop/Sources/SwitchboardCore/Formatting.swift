import Foundation

public enum ISODate {
    private static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain = ISO8601DateFormatter()

    public static func parse(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        return fractional.date(from: raw) ?? plain.date(from: raw)
    }

    /// `YYYY-MM-DD` as a local calendar day.
    public static func parseDay(_ raw: String?, calendar: Calendar = .current) -> Date? {
        guard let raw, raw.count >= 10 else { return nil }
        let parts = raw.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    public static func day(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

public enum RelativeTime {
    /// "just now", "5m ago", "3h ago", "2d ago", then the date.
    public static func ago(_ raw: String?, now: Date = Date()) -> String {
        guard let date = ISODate.parse(raw) else { return raw ?? "" }
        let seconds = max(0, Int(now.timeIntervalSince(date)))
        if seconds < 60 { return "just now" }
        if seconds < 3600 { return "\(seconds / 60)m ago" }
        if seconds < 86_400 { return "\(seconds / 3600)h ago" }
        if seconds < 7 * 86_400 { return "\(seconds / 86_400)d ago" }
        return date.formatted(date: .abbreviated, time: .omitted)
    }
}

public enum DueState: Equatable, Sendable {
    case none, overdue, today, soon, later
}

public enum TodoLogic {
    public static func dueState(_ todo: Todo, today: Date = Date(), calendar: Calendar = .current) -> DueState {
        guard !todo.isDone, let due = ISODate.parseDay(todo.dueDate, calendar: calendar) else { return .none }
        let start = calendar.startOfDay(for: today)
        let days = calendar.dateComponents([.day], from: start, to: due).day ?? 0
        if days < 0 { return .overdue }
        if days == 0 { return .today }
        if days <= 3 { return .soon }
        return .later
    }

    /// Open work first (by priority, then due date), finished items last.
    public static func sorted(_ todos: [Todo]) -> [Todo] {
        todos.sorted { a, b in
            if a.isDone != b.isDone { return !a.isDone }
            if a.priority != b.priority { return a.priority < b.priority }
            switch (a.dueDate, b.dueDate) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.createdAt > b.createdAt
            }
        }
    }

    /// Groups by section in the order sections first appear in the server's
    /// list, with "Done" pulled out at the end.
    public static func groups(_ todos: [Todo]) -> [(title: String, todos: [Todo])] {
        var order: [String] = []
        var buckets: [String: [Todo]] = [:]
        var done: [Todo] = []
        for todo in todos {
            if todo.isDone { done.append(todo); continue }
            let key = todo.section.isEmpty ? "No section" : todo.section
            if buckets[key] == nil { order.append(key) }
            buckets[key, default: []].append(todo)
        }
        var out = order.map { (title: $0, todos: sorted(buckets[$0] ?? [])) }
        if !done.isEmpty { out.append((title: "Done", todos: sorted(done))) }
        return out
    }
}

public enum TextLists {
    /// Comma- or newline-separated input, trimmed, empties dropped.
    public static func split(_ raw: String) -> [String] {
        raw.split(whereSeparator: { $0 == "," || $0 == "\n" })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }
}
