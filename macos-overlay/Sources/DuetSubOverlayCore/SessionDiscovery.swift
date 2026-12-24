import Foundation
import Dispatch
import Darwin

public struct SessionRecord: Codable, Equatable {
    public let version: Int
    public let host: String
    public let port: Int
    public let pid: Int
    public let sessionToken: String
    public let desktopTokens: [String: String]?
    public let wsUrl: String
    public let startedAtEpochMs: Double

    public var webSocketURL: URL? {
        guard version == 1, host == "127.0.0.1", (1...65535).contains(port),
              !sessionToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        var components = URLComponents()
        components.scheme = "ws"
        components.host = host
        components.port = port
        components.path = "/ws"
        components.queryItems = [
            URLQueryItem(name: "role", value: "pane"),
            URLQueryItem(name: "token", value: desktopTokens?["helper"] ?? sessionToken)
        ]
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.url
    }
}

public enum SessionDiscovery {
    public static func defaultPath(env: [String: String] = ProcessInfo.processInfo.environment,
                                   home: String = NSHomeDirectory()) -> String {
        if let path = env["DUETSUB_SESSION_FILE"]?.trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty {
            return path
        }
        return (home as NSString).appendingPathComponent(".cache/duetsub-companion/session.json")
    }

    public static func read(_ file: URL) -> SessionRecord? {
        guard let data = try? Data(contentsOf: file),
              let session = try? JSONDecoder().decode(SessionRecord.self, from: data),
              session.webSocketURL != nil else { return nil }
        return session
    }
}

public final class SessionFileWatcher {
    private let file: URL
    private let onChange: (SessionRecord?) -> Void
    private var directorySource: DispatchSourceFileSystemObject?
    private var pollTimer: DispatchSourceTimer?
    private var lastSession: SessionRecord?
    private var hasRead = false

    public init(file: URL, onChange: @escaping (SessionRecord?) -> Void) {
        self.file = file
        self.onChange = onChange
    }

    public func start() {
        guard pollTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + .milliseconds(500), repeating: .milliseconds(500))
        timer.setEventHandler { [weak self] in self?.refresh() }
        pollTimer = timer
        timer.resume()
        refresh()
    }

    public func stop() {
        pollTimer?.cancel()
        pollTimer = nil
        directorySource?.cancel()
        directorySource = nil
        hasRead = false
    }

    deinit { stop() }

    private func refresh() {
        guard pollTimer != nil else { return }
        watchDirectoryIfNeeded()
        let session = SessionDiscovery.read(file)
        guard !hasRead || session != lastSession else { return }
        hasRead = true
        lastSession = session
        onChange(session)
    }

    private func watchDirectoryIfNeeded() {
        guard directorySource == nil else { return }
        let fd = open(file.deletingLastPathComponent().path, O_EVTONLY)
        guard fd >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd, eventMask: [.write, .rename, .delete, .revoke], queue: .main
        )
        source.setEventHandler { [weak self] in
            guard let self, let current = self.directorySource else { return }
            if !current.data.intersection([.rename, .delete, .revoke]).isEmpty {
                current.cancel()
                self.directorySource = nil
            }
            self.refresh()
        }
        source.setCancelHandler { close(fd) }
        directorySource = source
        source.resume()
    }
}
