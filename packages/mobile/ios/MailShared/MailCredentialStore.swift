import CryptoKit
import Darwin
import Foundation
import Security
import UIKit

nonisolated enum MailCredentialStore {
    static let service = "dev.otterware.mail"
    static var group: String { Bundle.main.object(forInfoDictionaryKey: "NotificationAppGroup") as? String ?? "" }

    struct Failure: LocalizedError {
        let status: OSStatus

        var errorDescription: String? { "Couldn't access the mail credentials on this iPhone (\(status))." }
    }

    struct LockTimeout: LocalizedError {
        var errorDescription: String? { "Timed out waiting for another request on this iPhone." }
    }

    /// iOS gave the app no more time in the background, so it may not hold the lock.
    struct Suspended: LocalizedError {
        var errorDescription: String? { "iOS paused Otter before it could use the mail credentials." }
    }

    static func get(_ name: String) -> String? {
        try? read(name)
    }

    static func read(_ name: String) throws -> String? {
        var query = try query()
        query[kSecAttrAccount as String] = name
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure(status: status) }
        return String(data: data, encoding: .utf8)
    }

    static func names() throws -> [String] {
        var query = try query()
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        query[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else { throw Failure(status: status) }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    static func write(_ name: String, _ value: String?) throws {
        var query = try query()
        query[kSecAttrAccount as String] = name
        guard let value else {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
            return
        }
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { _, value in value } as CFDictionary, nil)
            if status == errSecDuplicateItem {
                status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
            }
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    private static func query() throws -> [String: Any] {
        guard !group.isEmpty else { throw Failure(status: errSecMissingEntitlement) }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccessGroup as String: group,
        ]
    }

    static func locked<T>(
        _ key: String, isolation: isolated (any Actor)? = #isolation, body: () async throws -> T
    ) async throws -> T {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            throw Failure(status: errSecMissingEntitlement)
        }
        let directory = container.appending(path: "Notifications", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        let name = SHA256.hash(data: Data(key.lowercased().utf8)).map { String(format: "%02x", $0) }.joined()
        let path = directory.appending(path: "lock-" + name).path
        let fd = open(path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        let hold = LockHold(fd)
        defer { hold.release() }
        guard await hold.keepAwake() else { throw Suspended() }
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: path)
        let deadline = ContinuousClock.now + .seconds(20)
        while let failure = hold.tryLock() {
            if failure == EBADF { throw Suspended() }
            guard failure == EWOULDBLOCK else { throw CocoaError(.fileLocking) }
            guard ContinuousClock.now < deadline else { throw LockTimeout() }
            try await Task.sleep(for: .milliseconds(25))
        }
        try Task.checkCancellation()
        return try await body()
    }

    static func request(_ url: URL, form: [String: String]) async throws -> (Data, Int) {
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        request.httpBody = Data(form.map { key, value in
            "\(key)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
        }.joined(separator: "&").utf8)
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch let error as URLError where form["grant_type"] == "refresh_token" &&
            [.networkConnectionLost, .timedOut, .cannotConnectToHost].contains(error.code) {
            try Task.checkCancellation()
            result = try await URLSession.shared.data(for: request)
        }
        return (result.0, (result.1 as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

/**
 * The lock file lives in the App Group container, and iOS kills an app suspended while it holds
 * a lock there (0xdead10cc). So the app asks for time to finish while it holds one, and lets go
 * of the lock when that time runs out.
 */
private final class LockHold: @unchecked Sendable {
    private let mutex = NSLock()
    private var fd: Int32
    private var task = UIBackgroundTaskIdentifier.invalid

    init(_ fd: Int32) { self.fd = fd }

    /** false when iOS gives no more time, and the lock mustn't be taken. */
    func keepAwake() async -> Bool {
        await MainActor.run {
            let task = UIApplication.shared.beginBackgroundTask(withName: "Mail credentials") { self.release() }
            mutex.withLock { self.task = task }
            return task != .invalid
        }
    }

    /** nil once the lock is held, else why it isn't. */
    func tryLock() -> Int32? {
        mutex.withLock {
            guard fd >= 0 else { return EBADF }
            return flock(fd, LOCK_EX | LOCK_NB) == 0 ? nil : errno
        }
    }

    func release() {
        let task = mutex.withLock {
            if fd >= 0 { flock(fd, LOCK_UN); close(fd); fd = -1 }
            defer { self.task = .invalid }
            return self.task
        }
        guard task != .invalid else { return }
        if Thread.isMainThread {
            MainActor.assumeIsolated { UIApplication.shared.endBackgroundTask(task) }
        } else {
            Task { @MainActor in UIApplication.shared.endBackgroundTask(task) }
        }
    }
}
