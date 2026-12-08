import Foundation

public struct APIError: LocalizedError, Sendable {
    public var status: Int
    public var message: String

    public init(status: Int, message: String) {
        self.status = status
        self.message = message
    }

    public var errorDescription: String? { message }
}

/// Every call to the `switchboard ui` API (src/ui/server.ts). Requests carry
/// the per-launch token in `x-switchboard-token` and never send an Origin,
/// so the server's Host/Origin guards pass as they do for its own page.
/// The token changes whenever that server restarts; on a 401 the client
/// asks `refreshSession` for the current discovery file and retries once.
@MainActor
public final class APIClient {
    public private(set) var session: UISession
    public var refreshSession: (() -> UISession?)?
    public var onDisconnected: ((String) -> Void)?

    private let urlSession: URLSession

    public init(session: UISession, urlSession: URLSession = .shared) {
        self.session = session
        self.urlSession = urlSession
    }

    public func adopt(_ session: UISession) {
        self.session = session
    }

    // MARK: Requests

    public func get<T: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> T {
        try await request("GET", path, query: query, body: nil)
    }

    public func post<T: Decodable>(_ path: String, body: JSONValue = [:]) async throws -> T {
        try await request("POST", path, query: [:], body: body)
    }

    public func put<T: Decodable>(_ path: String, query: [String: String] = [:], body: JSONValue) async throws -> T {
        try await request("PUT", path, query: query, body: body)
    }

    public func patch<T: Decodable>(_ path: String, body: JSONValue) async throws -> T {
        try await request("PATCH", path, query: [:], body: body)
    }

    public func delete<T: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> T {
        try await request("DELETE", path, query: query, body: nil)
    }

    /// Raw bytes (inbox artifacts), with the same auth and retry.
    public func data(_ path: String) async throws -> Data {
        var (data, status) = try await perform("GET", path, query: [:], body: nil)
        if status == 401, retryWithFreshSession() {
            (data, status) = try await perform("GET", path, query: [:], body: nil)
        }
        guard (200..<300).contains(status) else { throw Self.error(status: status, data: data) }
        return data
    }

    private func request<T: Decodable>(_ method: String, _ path: String, query: [String: String], body: JSONValue?) async throws -> T {
        var (data, status) = try await perform(method, path, query: query, body: body)
        if status == 401 {
            if retryWithFreshSession() {
                (data, status) = try await perform(method, path, query: query, body: body)
            }
            if status == 401 {
                onDisconnected?("Switchboard restarted and its token changed. Reconnect to continue.")
            }
        }
        guard (200..<300).contains(status) else { throw Self.error(status: status, data: data) }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError(status: status, message: "Switchboard sent back something unexpected for \(path).")
        }
    }

    private func retryWithFreshSession() -> Bool {
        guard let fresh = refreshSession?(), fresh.token != session.token else { return false }
        session = fresh
        return true
    }

    static func error(status: Int, data: Data) -> APIError {
        let body = try? JSONDecoder().decode(JSONValue.self, from: data)
        return APIError(status: status, message: body?["error"]?.stringValue ?? "Something went wrong (\(status)). Try again.")
    }

    func makeRequest(_ method: String, _ path: String, query: [String: String], body: JSONValue?) throws -> URLRequest {
        guard let base = session.baseURL else {
            throw APIError(status: 0, message: "The discovery file points somewhere other than 127.0.0.1.")
        }
        var components = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            components.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.timeoutInterval = 60
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(session.token, forHTTPHeaderField: "x-switchboard-token")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        return request
    }

    private func perform(_ method: String, _ path: String, query: [String: String], body: JSONValue?) async throws -> (Data, Int) {
        let request = try makeRequest(method, path, query: query, body: body)
        do {
            let (data, response) = try await urlSession.data(for: request)
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch let error as URLError where error.code != .cancelled {
            if error.code == .cannotConnectToHost || error.code == .networkConnectionLost {
                onDisconnected?("Switchboard stopped running. Reconnect to start it again.")
            }
            throw APIError(status: 0, message: "Could not reach Switchboard at \(session.url).")
        }
    }
}
