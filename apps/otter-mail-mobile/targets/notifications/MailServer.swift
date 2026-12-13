import Foundation

nonisolated struct Person: Hashable, Codable, Sendable {
    var name: String
    var email: String
    var label: String { name.isEmpty ? email : name }
    func isAddress(_ address: String) -> Bool { email.caseInsensitiveCompare(address) == .orderedSame }
}

nonisolated struct MailServer: Hashable, Codable, Sendable {
    enum Security: String, Codable, CaseIterable, Sendable { case tls, starttls }
    var host: String
    var port: Int
    var security: Security
}

nonisolated struct ImapSettings: Hashable, Codable, Sendable {
    var username: String
    var imap: MailServer
    var smtp: MailServer
}

extension ImapSettings {
    private struct Binding: Decodable {
        let generation: String
        let settings: ImapSettings
    }

    // Settings in the App Group and the Keychain are updated independently. Read the
    // generation twice so even a rapid switch away and back cannot mix endpoints.
    func boundPassword(for email: String, read: (String) -> String?) -> String? {
        let address = email.lowercased()
        let key = "imap-password:settings:" + address
        guard let before = read(key),
              let binding = try? JSONDecoder().decode(Binding.self, from: Data(before.utf8)),
              !binding.generation.isEmpty, binding.settings == self,
              let value = read("imap-password:" + address), !value.isEmpty,
              read(key) == before else { return nil }
        return value
    }
}
