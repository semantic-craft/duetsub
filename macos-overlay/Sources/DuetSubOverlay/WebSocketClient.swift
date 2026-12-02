import Foundation
import DuetSubOverlayCore

final class WebSocketClient: NSObject, URLSessionWebSocketDelegate, URLSessionTaskDelegate {
    private let onStateChange: (OverlayState) -> Void
    private let onMessage: (CompanionMessage) -> Void
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    private var socket: URLSessionWebSocketTask?
    private var discovery: SessionRecord?
    private var reconnect: DispatchWorkItem?
    private var heartbeat: Timer?
    private var attempt = 0
    private var isOpen = false
    private var stopped = false
    private var lastReceivedAt = 0.0

    init(onStateChange: @escaping (OverlayState) -> Void,
         onMessage: @escaping (CompanionMessage) -> Void) {
        self.onStateChange = onStateChange
        self.onMessage = onMessage
    }

    func updateSession(_ record: SessionRecord?) {
        guard !stopped else { return }
        if discovery == record, socket != nil || reconnect != nil { return }
        discovery = record
        reconnect?.cancel()
        reconnect = nil
        attempt = 0
        disconnect()
        if record == nil {
            onStateChange(.waitingForServer)
        } else {
            connect()
        }
    }

    func send(_ message: CompanionMessage) {
        guard isOpen, let socket,
              let data = try? JSONEncoder().encode(message) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { [weak self, weak socket] error in
            guard error != nil else { return }
            DispatchQueue.main.async {
                guard let self, let socket else { return }
                self.failed(socket)
            }
        }
    }

    func stop() {
        stopped = true
        reconnect?.cancel()
        reconnect = nil
        disconnect()
        session.invalidateAndCancel()
    }

    private func connect() {
        guard !stopped, let url = discovery?.webSocketURL else { return }
        onStateChange(.connecting)
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 4 * 1024 * 1024
        socket = task
        task.resume()
    }

    private func disconnect() {
        isOpen = false
        heartbeat?.invalidate()
        heartbeat = nil
        let previous = socket
        socket = nil
        previous?.cancel(with: .goingAway, reason: nil)
    }

    private func failed(_ task: URLSessionWebSocketTask) {
        guard socket === task, !stopped else { return }
        disconnect()
        guard discovery != nil else {
            onStateChange(.waitingForServer)
            return
        }
        onStateChange(.connecting)
        let delays = [0.2, 0.4, 0.8, 1.5, 3.0]
        let delay = delays[min(attempt, delays.count - 1)]
        attempt = min(attempt + 1, delays.count - 1)
        let work = DispatchWorkItem { [weak self] in
            self?.reconnect = nil
            self?.connect()
        }
        reconnect = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            DispatchQueue.main.async {
                guard let self, let task, self.socket === task else { return }
                switch result {
                case .failure:
                    self.failed(task)
                case .success(let frame):
                    self.lastReceivedAt = ProcessInfo.processInfo.systemUptime
                    let data: Data
                    switch frame {
                    case .data(let bytes): data = bytes
                    case .string(let string): data = Data(string.utf8)
                    @unknown default:
                        self.receive(task)
                        return
                    }
                    if let message = try? JSONDecoder().decode(CompanionMessage.self, from: data) {
                        if case .ping(let sentAt) = message {
                            self.send(.pong(sentAt))
                        } else {
                            self.onMessage(message)
                        }
                    }
                    self.receive(task)
                }
            }
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard socket === webSocketTask, !stopped else { return }
        isOpen = true
        attempt = 0
        lastReceivedAt = ProcessInfo.processInfo.systemUptime
        onStateChange(.waitingForTab)
        send(.requestSync)
        receive(webSocketTask)
        let timer = Timer(timeInterval: 10, repeats: true) { [weak self, weak webSocketTask] _ in
            guard let self, let task = webSocketTask, self.socket === task else { return }
            guard ProcessInfo.processInfo.systemUptime - self.lastReceivedAt < 30 else {
                self.failed(task)
                return
            }
            self.send(.ping(Date().timeIntervalSince1970 * 1000))
            task.sendPing { [weak self, weak task] error in
                guard error != nil else { return }
                DispatchQueue.main.async {
                    guard let self, let task else { return }
                    self.failed(task)
                }
            }
        }
        heartbeat = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        failed(webSocketTask)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let socket = task as? URLSessionWebSocketTask { failed(socket) }
    }
}
