import Foundation

nonisolated enum MailAuth: String {
    case gmail, outlook

    var provider: String { self == .gmail ? "Google" : "Microsoft" }

    private var lockPrefix: String { self == .gmail ? "oauth:" : "microsoft-oauth:" }

    func signedInAddresses() throws -> [String] {
        let prefix = refreshKey("")
        return try MailCredentialStore.names().compactMap { name in
            guard name.hasPrefix(prefix) else { return nil }
            return String(name.dropFirst(prefix.count))
        }
    }

    func forget(_ email: String) async throws {
        try await MailCredentialStore.locked(lockPrefix + email) { try clear(email) }
    }

    private func clear(_ email: String) throws {
        switch self {
        case .gmail: try GoogleCredentials.forget(email)
        case .outlook: try MicrosoftCredentials.forget(email)
        }
    }

    func token(_ email: String, id: Bool, force: Bool) async throws -> String? {
        let token: String?
        do {
            switch self {
            case .gmail:
                let tokens = try await GoogleCredentials.refresh(email, force: force, requireID: id)
                token = id ? tokens.idToken : tokens.accessToken
            case .outlook:
                let tokens = try await MicrosoftCredentials.refresh(email, force: force, requireID: id)
                token = id ? tokens.idToken : tokens.accessToken
            }
        } catch GoogleCredentials.Failure.revoked {
            return nil
        } catch MicrosoftCredentials.Failure.revoked {
            return nil
        } catch let error as URLError {
            // Core waits for the connection on an error that says "network".
            throw OAuthSignIn.Failure.message("Couldn't reach \(provider) to refresh the sign-in: network error \(error.code.rawValue).")
        } catch is MailCredentialStore.LockTimeout {
            // Requests queue behind one refresh, which can outlast the wait when it retries a slow network.
            throw OAuthSignIn.Failure.message("Timed out waiting for another \(provider) request. Check the network and try again.")
        } catch is MailCredentialStore.Suspended {
            throw OAuthSignIn.Failure.message("iOS paused Otter before it could reach \(provider). Check the network and try again.")
        } catch {
            throw OAuthSignIn.Failure.message("Couldn't refresh the \(provider) sign-in. Try again.")
        }
        guard let token, !token.isEmpty else {
            throw OAuthSignIn.Failure.message("\(provider) didn't return an ID token. Sign in to this mailbox again.")
        }
        return token
    }

    private func refreshKey(_ email: String) -> String {
        switch self {
        case .gmail: GoogleCredentials.refreshKey(email)
        case .outlook: MicrosoftCredentials.refreshKey(email)
        }
    }

    @MainActor
    func signIn(browser: OAuthSignIn, loginHint: String?, microsoftScopes: [String]? = nil) async throws -> Grant {
        let request: OAuthSignIn.Request
        switch self {
        case .gmail:
            var options = ["prompt": "consent select_account", "access_type": "offline"]
            options["login_hint"] = loginHint
            request = .google(
                scopes: ["openid", "email", "profile", "https://mail.google.com/",
                         "https://www.googleapis.com/auth/gmail.settings.basic"],
                options: options
            )
        case .outlook:
            var options = ["prompt": "select_account", "response_mode": "query"]
            options["login_hint"] = loginHint
            let scheme = "msauth.\(Bundle.main.bundleIdentifier ?? "dev.otterware.mail")"
            request = .init(provider: provider, endpoint: URL(string: "\(MicrosoftCredentials.authority)/authorize")!,
                            clientID: MicrosoftCredentials.clientID, scheme: scheme, redirect: "\(scheme)://auth",
                            scopes: microsoftScopes ?? MicrosoftCredentials.scopes, options: options)
        }
        return try await browser.perform(request) { form in
            switch self {
            case .gmail:
                let response = try await exchange { try await GoogleCredentials.request(form) }
                if let scope = response.scope, !scope.split(separator: " ").contains("https://mail.google.com/") {
                    throw OAuthSignIn.Failure.message("Allow access to your mail when you sign in to Gmail.")
                }
                let refresh = try refreshToken(response.refresh_token)
                let profile: GoogleProfile = try await profile(
                    "https://www.googleapis.com/oauth2/v3/userinfo", token: response.tokens.accessToken
                )
                let email = try address(profile.email, hint: loginHint)
                var signedIn = ["email": email, "name": profile.name ?? email]
                signedIn["picture"] = profile.picture
                let credential = GoogleCredentials.Credential(refreshToken: refresh, clientID: request.clientID)
                return Grant(auth: self, email: email, profile: signedIn) {
                    try GoogleCredentials.save(email, credential: credential, tokens: response.tokens)
                }
            case .outlook:
                let scope = request.scopes.joined(separator: " ")
                let response = try await exchange { try await MicrosoftCredentials.request(form, scope: scope) }
                let refresh = try refreshToken(response.refresh_token)
                let profile: OutlookProfile = try await profile(
                    "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName",
                    token: response.tokens.accessToken
                )
                let email = try address([profile.mail, profile.userPrincipalName].compactMap { $0 }.first { $0.contains("@") }, hint: loginHint)
                let name = profile.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
                var signedIn = ["email": email, "name": name.flatMap { $0.isEmpty ? nil : $0 } ?? email]
                signedIn["scope"] = response.scope
                return Grant(auth: self, email: email, profile: signedIn) {
                    try MicrosoftCredentials.save(email, refreshToken: refresh, tokens: response.tokens, scope: scope)
                }
            }
        }
    }

    struct Grant: Sendable {
        let auth: MailAuth
        let email: String
        let profile: [String: String]
        let save: @Sendable () throws -> Void

        func commit() async throws -> Receipt {
            let key = auth.refreshKey(email)
            return try await MailCredentialStore.locked(auth.lockPrefix + email) {
                let previous = try MailCredentialStore.read(key)
                let previousScope = auth == .outlook ? try MailCredentialStore.read(MicrosoftCredentials.scopeKey(email)) : nil
                do {
                    try save()
                    let saved = try MailCredentialStore.read(key)
                    return Receipt(auth: auth, email: email, previous: previous, previousScope: previousScope, saved: saved)
                } catch {
                    try auth.restore(email, previous, previousScope)
                    throw error
                }
            }
        }
    }

    struct Receipt: Sendable {
        let auth: MailAuth
        let email: String
        let previous: String?
        let previousScope: String?
        let saved: String?

        func undo() async throws {
            try await MailCredentialStore.locked(auth.lockPrefix + email) {
                // A notification or a replacement sign-in may already have rotated this grant.
                guard try MailCredentialStore.read(auth.refreshKey(email)) == saved else { return }
                try auth.restore(email, previous, previousScope)
            }
        }
    }

    private func restore(_ email: String, _ previous: String?, _ previousScope: String?) throws {
        try clear(email)
        if self == .outlook { try MailCredentialStore.write(MicrosoftCredentials.scopeKey(email), previousScope) }
        try MailCredentialStore.write(refreshKey(email), previous)
    }

    private struct GoogleProfile: Decodable {
        let email: String?
        let name: String?
        let picture: String?
    }

    private struct OutlookProfile: Decodable {
        let mail: String?
        let userPrincipalName: String?
        let displayName: String?
    }

    private func exchange<T>(_ request: () async throws -> T) async throws -> T {
        do { return try await request() }
        catch {
            throw OAuthSignIn.Failure.message("Couldn't complete \(provider) sign-in. Try again.")
        }
    }

    private func profile<T: Decodable>(_ url: String, token: String) async throws -> T {
        var request = URLRequest(url: URL(string: url)!, timeoutInterval: 10)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let profile = try? JSONDecoder().decode(T.self, from: data)
        else { throw OAuthSignIn.Failure.message("Couldn't read the \(provider) profile.") }
        return profile
    }

    private func refreshToken(_ token: String?) throws -> String {
        guard let token, !token.isEmpty else {
            throw OAuthSignIn.Failure.message("\(provider) didn't return a refresh token. Try again.")
        }
        return token
    }

    private func address(_ value: String?, hint: String?) throws -> String {
        guard let email = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), email.contains("@") else {
            throw OAuthSignIn.Failure.message("\(provider) didn't return an email address.")
        }
        if let hint, !hint.isEmpty, email != hint.lowercased() {
            throw OAuthSignIn.Failure.message("That's \(email). Sign in as \(hint).")
        }
        return email
    }
}

// Only an opaque ticket crosses the bridge. A reload can abandon an unfinished sign-in.
@MainActor
final class MailSignIns {
    private var pending: [String: MailAuth.Grant] = [:]
    private var receipts: [String: MailAuth.Receipt] = [:]

    func prepare(_ grant: MailAuth.Grant) -> [String: String] {
        let ticket = UUID().uuidString
        pending[ticket] = grant
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(120))
            self?.pending[ticket] = nil
            self?.receipts[ticket] = nil
        }
        var result = grant.profile
        result["ticket"] = ticket
        return result
    }

    func commit(_ ticket: String) async throws {
        guard let grant = pending.removeValue(forKey: ticket) else { throw OAuthSignIn.Failure.cancelled }
        receipts[ticket] = try await grant.commit()
    }

    func finish(_ ticket: String, keep: Bool) async throws {
        pending[ticket] = nil
        if let receipt = receipts.removeValue(forKey: ticket), !keep { try await receipt.undo() }
    }
}
