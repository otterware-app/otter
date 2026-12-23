import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { interactionServices } from "./interactions.ts";
import { asError } from "./effects.ts";
import { requestFailure } from "./connections/provider-failure.ts";
import type {
  GoogleAuth,
  MicrosoftAuth,
  Platform,
  NotificationSpec,
  NotificationMatch,
} from "./platform.ts";
import { currentService, service } from "./scope.ts";

function operation<P extends unknown[], A>(work: (...args: P) => Promise<A>) {
  return (...args: P) =>
    Effect.tryPromise({
      try: () => work(...args),
      catch: (cause) => requestFailure(asError(cause)),
    });
}

function files(storage: Platform["files"]) {
  return {
    read: operation((path: string) => storage.read(path)),
    write: operation((path: string, data: string | Uint8Array) => storage.write(path, data)),
    list: operation((dir: string) => storage.list(dir)),
    remove: operation((path: string) => storage.remove(path)),
    uri: storage?.uri?.bind(storage),
  };
}
function secrets(storage: Platform["secrets"]) {
  return {
    get: operation((key: string) => storage.get(key)),
    set: operation((key: string, value: string) => storage.set(key, value)),
    delete: operation((key: string) => storage.delete(key)),
  };
}

type DeviceInfo = Pick<
  Platform,
  | "kind"
  | "desktopPlatform"
  | "appVersion"
  | "releaseTrack"
  | "offlineDownloads"
  | "deviceName"
  | "errorReports"
  | "openRelaySocket"
  | "relayUrl"
  | "relaySession"
  | "onPresence"
  | "onResume"
  | "broadcast"
  | "log"
>;

function notifications(host: Platform) {
  return {
    notify: (spec: NotificationSpec) => Effect.sync(() => host.notify(spec)),
    dismissNotification: (match: NotificationMatch) =>
      Effect.sync(() => host.dismissNotification?.(match)),
    setUnreadCount: (unread: number) => Effect.sync(() => host.setUnreadCount(unread)),
    showUpcoming: (list: Parameters<NonNullable<Platform["showUpcoming"]>>[0]) =>
      Effect.sync(() => host.showUpcoming?.(list)),
  };
}

function sockets(host: Platform) {
  return {
    connect: (name: string, port: number, tls: boolean) =>
      Effect.tryPromise({
        try: async (signal) => {
          const socket = await host.connect(name, port, { tls, signal });
          if (signal.aborted) socket.close();
          return socket;
        },
        catch: (cause) => requestFailure(asError(cause)),
      }),
  };
}

const diagnosticsOf = (host: Platform) =>
  host.supportDiagnostics ? operation(host.supportDiagnostics.bind(host))() : Effect.succeed(null);
export const Diagnostics = Context.Service<ReturnType<typeof diagnosticsOf>>("otter/Diagnostics");
export const DeviceInfo = Context.Service<DeviceInfo>("otter/Device");
export const NotificationCenter =
  Context.Service<ReturnType<typeof notifications>>("otter/Notifications");
export const SocketProvider = Context.Service<ReturnType<typeof sockets>>("otter/Sockets");
export const GoogleSignIn = Context.Service<GoogleAuth>("otter/GoogleSignIn");
export const MicrosoftSignIn = Context.Service<MicrosoftAuth | undefined>("otter/MicrosoftSignIn");
export const FileStorage = Context.Service<ReturnType<typeof files>>("otter/Files");
export const SecretStorage = Context.Service<ReturnType<typeof secrets>>("otter/Secrets");

const browser = (host: Platform) => host.browser && operation(host.browser.run.bind(host.browser));
export const BrowserCommands = Context.Service<ReturnType<typeof browser>>("otter/BrowserCommands");
export const DatabaseProvider =
  Context.Service<Effect.Effect<ReturnType<Platform["database"]>>>("otter/Database");
const catalog = (host: Platform) =>
  host.privateCatalog
    ? operation(host.privateCatalog.bind(host))().pipe(Effect.catch(() => Effect.succeed(null)))
    : Effect.succeed(undefined);
export const PrivateCatalog = Context.Service<ReturnType<typeof catalog>>("otter/PrivateCatalog");
export const diagnostics = Effect.flatten(service(Diagnostics));
export const Database = Effect.flatten(service(DatabaseProvider));
export const Device = service(DeviceInfo);
export const deviceInfo = () => currentService(DeviceInfo);
export const Notifications = service(NotificationCenter);
export const Sockets = service(SocketProvider);
export const Google = service(GoogleSignIn);
export const Microsoft = service(MicrosoftSignIn);
export const Files = service(FileStorage);
export const Secrets = service(SecretStorage);
export const Browser = service(BrowserCommands);

export function hostServices(host: Platform) {
  return interactionServices(host).pipe(
    Context.add(DeviceInfo, host),
    Context.add(
      DatabaseProvider,
      Effect.sync(() => host.database()),
    ),
    Context.add(PrivateCatalog, catalog(host)),
    Context.add(Diagnostics, diagnosticsOf(host)),
    Context.add(NotificationCenter, notifications(host)),
    Context.add(SocketProvider, sockets(host)),
    Context.add(GoogleSignIn, host.google),
    Context.add(MicrosoftSignIn, host.microsoft),
    Context.add(FileStorage, files(host.files)),
    Context.add(SecretStorage, secrets(host.secrets)),
    Context.add(BrowserCommands, browser(host)),
  );
}
