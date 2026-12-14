import CryptoKit
import ExpoModulesCore
import Foundation
import NaturalLanguage
import StoreKit
import SwiftUI
@preconcurrency import Translation

/** What the phone apps' JavaScript needs of iOS that Expo's packages don't give it. */
public class OtterMobileModule: Module {
  @MainActor private static let signIn = OAuthSignIn()
  @MainActor private static let mailSignIns = MailSignIns()
  private let mailSockets = MailSockets()

  public func definition() -> ModuleDefinition {
    Name("OtterMobile")

    // What composers left in the temporary folder before the app last quit.
    OnCreate {
      DispatchQueue.global(qos: .utility).async { ChatImages.sweep(olderThan: 60 * 60) }
    }

    ExpoSwiftUI.ViewDefinition(MailTranslationView.self, name: "MailTranslationView", elements: [])

    View(KeyboardDockView.self) {
      Prop("clearance") { (view, clearance: Double) in
        view.clearance = CGFloat(clearance)
      }
    }

    View(ImagePasteView.self) {
      Events("onPasteStart", "onPasteImage", "onPasteFailed", "onPasteEnd")
    }

    View(LiquidTabControlView.self) {
      Events("onSelect", "onLongPress")
      Prop("items") { (view, items: [LiquidTabItemRecord]) in
        view.setItems(items)
      }
      Prop("selectedIndex") { (view, index: Int) in
        view.setSelectedIndex(index)
      }
      Prop("colorScheme") { (view, scheme: String) in
        view.setColorScheme(scheme)
      }
    }

    AsyncFunction("keychainGet") { (service: String, name: String) in
      try Keychain.get(service: service, name: name)
    }
    AsyncFunction("keychainSet") { (service: String, name: String, value: String) in
      try Keychain.set(service: service, name: name, value: value)
    }
    AsyncFunction("keychainDelete") { (service: String, name: String) in
      try Keychain.delete(service: service, name: name)
    }

    AsyncFunction("googleIdToken") { () async throws -> String? in
      do {
        return try await Self.signIn.perform(
          .google(scopes: ["openid", "email", "profile"], options: ["prompt": "select_account"])
        ) { form in
          guard let response = try? await GoogleCredentials.request(form), let token = response.id_token else {
            throw OAuthSignIn.Failure.message("Couldn't reach Google to complete sign-in. Try again.")
          }
          return token
        }
      } catch OAuthSignIn.Failure.cancelled {
        return nil
      }
    }
    AsyncFunction("cancelGoogleSignIn") {
      await Self.signIn.cancel()
    }

    AsyncFunction("mailSignedInAddresses") { (provider: String) in
      try Self.mailAuth(provider).signedInAddresses()
    }
    AsyncFunction("mailSignIn") { (provider: String, loginHint: String?) async throws -> [String: String]? in
      do {
        let grant = try await Self.mailAuth(provider).signIn(browser: Self.signIn, loginHint: loginHint)
        _ = try await grant.commit()
        return grant.profile
      } catch OAuthSignIn.Failure.cancelled {
        return nil
      }
    }
    AsyncFunction("prepareMailSignIn") { (provider: String, loginHint: String?, microsoftScopes: [String]?) async throws -> [String: String]? in
      do {
        let grant = try await Self.mailAuth(provider).signIn(browser: Self.signIn, loginHint: loginHint, microsoftScopes: microsoftScopes)
        return await Self.mailSignIns.prepare(grant)
      } catch OAuthSignIn.Failure.cancelled {
        return nil
      }
    }
    AsyncFunction("commitMailSignIn") { (ticket: String) in
      try await Self.mailSignIns.commit(ticket)
    }
    AsyncFunction("finishMailSignIn") { (ticket: String, keep: Bool) in
      try await Self.mailSignIns.finish(ticket, keep: keep)
    }
    AsyncFunction("mailToken") { (provider: String, email: String, id: Bool, force: Bool) in
      try await Self.mailAuth(provider).token(email, id: id, force: force)
    }
    AsyncFunction("mailForget") { (provider: String, email: String) in
      try await Self.mailAuth(provider).forget(email)
    }

    Function("mailPushConfig") { () -> [String: String]? in
      guard let topic = Bundle.main.bundleIdentifier,
        let environment = Bundle.main.object(forInfoDictionaryKey: "APNsEnvironment") as? String,
        Bundle.main.object(forInfoDictionaryKey: "NotificationAppGroup") is String else { return nil }
      return ["topic": topic, "environment": environment == "development" ? "sandbox" : "production"]
    }

    AsyncFunction("writeMailPushConfiguration") { (configuration: String?) throws in
      guard let group = Bundle.main.object(forInfoDictionaryKey: "NotificationAppGroup") as? String,
        let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
        throw CocoaError(.fileNoSuchFile)
      }
      let directory = container.appending(path: "Notifications", directoryHint: .isDirectory)
      let location = directory.appending(path: "configuration.json")
      guard let configuration else {
        if FileManager.default.fileExists(atPath: location.path) {
          try FileManager.default.removeItem(at: location)
        }
        return
      }
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      try Data(configuration.utf8).write(to: location, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    AsyncFunction("mailSocketOpen") { (host: String, port: Int, tls: Bool) in
      try await self.mailSockets.open(host: host, port: port, tls: tls)
    }
    Function("mailSocketCreate") { (host: String, port: Int, tls: Bool) throws -> String in
      try self.mailSockets.create(host: host, port: port, tls: tls)
    }
    AsyncFunction("mailSocketConnect") { (id: String) in
      try await self.mailSockets.connect(id)
    }
    AsyncFunction("mailSocketRead") { (id: String) in
      try await self.mailSockets.read(id)
    }
    AsyncFunction("mailSocketWrite") { (id: String, base64: String) in
      try await self.mailSockets.write(id, base64: base64)
    }
    AsyncFunction("mailSocketStartTls") { (id: String) in
      try await self.mailSockets.startTLS(id)
    }
    Function("mailSocketClose") { (id: String) in
      self.mailSockets.close(id)
    }
    OnDestroy { [weak self] in
      self?.mailSockets.closeAll()
      Task { @MainActor in Self.signIn.cancel() }
    }

    AsyncFunction("existingMailDrafts") { (userId: String) -> [String] in
      guard !userId.isEmpty else { return [] }
      let key = Data(userId.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
      let directory = URL.applicationSupportDirectory.appending(path: "draft-recovery").appending(path: key)
      let entries = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
      return entries.filter { $0.pathExtension == "json" }.compactMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    AsyncFunction("existingMailDraftAttachment") { (folder: String, filename: String) throws -> String in
      guard UUID(uuidString: folder) != nil, !filename.isEmpty, filename != ".", filename != "..",
        filename == (filename as NSString).lastPathComponent else { throw CocoaError(.fileReadInvalidFileName) }
      let file = URL.applicationSupportDirectory.appending(path: "draft-files").appending(path: folder).appending(path: filename)
      let properties = try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
      guard properties.isRegularFile == true, let size = properties.fileSize, size <= 25 * 1024 * 1024 else {
        throw CocoaError(.fileReadTooLarge)
      }
      return try Data(contentsOf: file).base64EncodedString()
    }

    Function("existingMailSettings") { () -> [String: Any] in
      guard Bundle.main.bundleIdentifier == "dev.otterware.mail" else { return [:] }
      let defaults = UserDefaults.standard
      var saved: [String: Any] = [:]
      for key in ["otter:user", "otter:mailboxes", "otter:addresses"] {
        if let data = defaults.data(forKey: key) {
          saved[key] = String(data: data, encoding: .utf8)
        }
      }
      let uiKeys = [
        "otter:theme-source", "otter:group-messages-by-day", "otter:full-width-rows",
        "otter:full-width-messages", "gmail:advance-direction", "mail:mailboxes", "mail:alias-mail-apart",
      ]
      saved["ui"] = Dictionary(uniqueKeysWithValues: uiKeys.compactMap { key in
        defaults.string(forKey: key).map { (key, $0) }
      })
      var sync: [String: Any] = [:]
      if let mode = defaults.string(forKey: "settings.notificationsMode"), ["off", "inbox", "all"].contains(mode) {
        sync["notificationsMode"] = mode
      }
      sync["readLanguages"] = defaults.stringArray(forKey: "settings.readLanguages")
      sync["autoTranslate"] = defaults.object(forKey: "settings.autoTranslate") as? Bool
      sync["errorReports"] = defaults.object(forKey: "otter:errorReports") as? Bool
      saved["sync"] = sync
      return saved
    }

    AsyncFunction("makeAgentPicture") { (uri: String, maxLength: Int) throws -> String in
      guard let file = URL(string: uri), file.isFileURL,
            let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
        throw AgentPicture.Failure(message: "Couldn't read that image. Choose a PNG, JPEG or WebP.")
      }
      return try AgentPicture.make(from: data, maxLength: maxLength)
    }

    AsyncFunction("makeImageThumbnail") { (uri: String, maxSide: Int) -> String? in
      ChatImages.thumbnail(of: uri, maxSide: maxSide)
    }

    // Each image that reads; the first failure only when none does.
    AsyncFunction("pasteboardImages") { () async throws -> [[String: Any]] in
      var files: [[String: Any]] = []
      var failure: Error?
      for provider in UIPasteboard.general.itemProviders where ChatImages.isImage(provider) {
        do {
          files.append(try await ChatImages.file(from: provider).record)
        } catch {
          failure = failure ?? error
        }
      }
      if files.isEmpty, let failure { throw failure }
      return files
    }

    Function("discardPastedImage") { (uri: String) in
      if let url = URL(string: uri) { ChatImages.discard(url) }
    }

    AsyncFunction("attachableImage") { (uri: String) throws -> [String: Any] in
      try ChatImages.attachable(uri).record
    }

    // Ed25519 for Web Crypto's `subtle` (polyfills.ts), in base64.
    Function("ed25519Generate") { () -> [String: String] in
      let key = Curve25519.Signing.PrivateKey()
      return [
        "privateKey": key.rawRepresentation.base64EncodedString(),
        "publicKey": key.publicKey.rawRepresentation.base64EncodedString(),
      ]
    }
    AsyncFunction("ed25519Sign") { (privateKey: String, data: String) throws -> String in
      guard let raw = Data(base64Encoded: privateKey), let message = Data(base64Encoded: data) else {
        throw Exception(name: "DataError", description: "Not base64.")
      }
      return try Curve25519.Signing.PrivateKey(rawRepresentation: raw).signature(for: message).base64EncodedString()
    }

    Function("ed25519PublicKey") { (privateKey: String) -> String? in
      guard let raw = Data(base64Encoded: privateKey),
            let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else { return nil }
      return key.publicKey.rawRepresentation.base64EncodedString()
    }
    AsyncFunction("existingAgentOutbox") { (user: String) -> String? in
      guard Bundle.main.bundleIdentifier == "dev.otterware.agents" else { return nil }
      let folder = Data(user.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
      let file = URL.applicationSupportDirectory.appending(path: "AgentSync/\(folder)/state.json")
      return try? String(contentsOf: file, encoding: .utf8)
    }
    Function("existingAgentSettings") { () -> [String: String] in
      guard Bundle.main.bundleIdentifier == "dev.otterware.agents" else { return [:] }
      let defaults = UserDefaults.standard
      var settings: [String: String] = [:]
      settings["deviceId"] = defaults.string(forKey: "agent-sync:device")
      if let user = defaults.data(forKey: "otter:user") {
        settings["user"] = String(data: user, encoding: .utf8)
      }
      if defaults.object(forKey: "otter:notifications") as? Bool == false {
        settings["notifications"] = "off"
      }
      return settings
    }

    // Not TestFlight's or Xcode's: those offer the demo mailbox, as WelcomeView.swift did.
    AsyncFunction("isAppStoreInstall") { () async -> Bool in
      guard let result = try? await AppTransaction.shared else { return false }
      switch result {
      case .verified(let transaction), .unverified(let transaction, _):
        return transaction.environment == .production
      }
    }

    Function("formatMailDate") { (timestamp: Double) -> String in
      Date(timeIntervalSince1970: timestamp / 1000).formatted(date: .abbreviated, time: .shortened)
    }

    Function("shortMailDate") { (timestamp: Double) -> String in
      let date = Date(timeIntervalSince1970: timestamp / 1000)
      let now = Date.now
      let calendar = Calendar.current
      if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
      if let days = calendar.dateComponents([.day], from: date, to: now).day, days < 6 {
        return date.formatted(.dateTime.weekday(.abbreviated))
      }
      if calendar.isDate(date, equalTo: now, toGranularity: .year) {
        return date.formatted(.dateTime.day().month(.abbreviated))
      }
      return date.formatted(date: .numeric, time: .omitted)
    }

    Function("formatByteCount") { (bytes: Double) -> String in
      Int64(bytes).formatted(.byteCount(style: .file))
    }

    Function("currentThreadCpuMs") { () -> Double in
      Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1_000_000
    }

    // When the process started (ms since the epoch), to time a cold start from.
    Function("launchedAt") { () -> Double in
      var info = kinfo_proc()
      var size = MemoryLayout<kinfo_proc>.stride
      var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
      guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return 0 }
      let start = info.kp_proc.p_un.__p_starttime
      return Double(start.tv_sec) * 1000 + Double(start.tv_usec) / 1000
    }
  }

  private static func mailAuth(_ provider: String) throws -> MailAuth {
    guard let auth = MailAuth(rawValue: provider) else {
      throw Exception(name: "MailProvider", description: "Unknown mail provider.")
    }
    return auth
  }
}

private final class MailTranslationProps: ExpoSwiftUI.ViewProps {
  @Field var text = ""
  @Field var presented = false
  @Field var automatic = false
  @Field var languages: [String] = []
  var onDismiss = EventDispatcher()
  var onTranslated = EventDispatcher()
}

private struct MailTranslationView: ExpoSwiftUI.View, ExpoSwiftUI.WithHostingView {
  @ObservedObject var props: MailTranslationProps
  @State private var showing = false
  @State private var translation: TranslationSession.Configuration?

  var body: some View {
    Color.clear
      .translationPresentation(isPresented: $showing, text: props.text)
      .onChange(of: props.presented, initial: true) { _, value in showing = value }
      .onChange(of: showing) { _, value in
        if !value && props.presented { props.onDismiss([:]) }
      }
      .task(id: automaticRequest) {
        translation = nil
        guard let request = automaticRequest, !request.text.isEmpty else { return }
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(String(request.text.prefix(4000)))
        let languages = request.languages.isEmpty
          ? Locale.preferredLanguages.map { Locale.Language(identifier: $0) }
          : request.languages.map { Locale.Language(identifier: $0) }
        guard let detected = recognizer.dominantLanguage?.rawValue,
          !languages.contains(where: { $0.languageCode?.identifier == detected }),
          let target = languages.first else { return }
        translation = .init(source: Locale.Language(identifier: detected), target: target)
      }
      .translationTask(translation) { session in
        guard let request = automaticRequest,
          let translated = try? await session.translate(request.text),
          !Task.isCancelled, request == automaticRequest else { return }
        props.onTranslated([
          "text": translated.targetText,
          "source": request.text,
          "languages": request.languages,
          "from": name(of: translated.sourceLanguage),
          "to": name(of: translated.targetLanguage),
        ])
      }
      .accessibilityHidden(true)
  }

  private func name(of language: Locale.Language) -> String {
    let code = language.languageCode?.identifier ?? language.minimalIdentifier
    return Locale.current.localizedString(forLanguageCode: code) ?? code
  }

  private var automaticRequest: Request? {
    props.automatic ? Request(text: props.text, languages: props.languages) : nil
  }

  private struct Request: Equatable {
    var text: String
    var languages: [String]
  }
}
