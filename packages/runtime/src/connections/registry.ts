import * as Predicate from "effect/Predicate";
import type {
  ConnectionOptions,
  ConnectionProviderInfo,
  ConnectionRef,
  ConnectionSummary,
} from "@otter/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import {
  AccountChanged,
  accountDataId,
  activeAccountDataId,
  captureAccount,
} from "../account-copy.ts";
import { backendState, captureBackend } from "../scope.ts";
import { evaluate, RequestOrigin } from "../effects.ts";
import { broadcast } from "../events.ts";
import { logger } from "../logger.ts";

export type ConnectionInstance = Pick<ConnectionSummary, "id" | "label" | "signedIn" | "resources">;

/** Providers receive only their own local IDs. Settings and tools see namespaced, public rows. */
export type ConnectionProvider = {
  id: string;
  title: string;
  source?: "extension" | "agent" | "account";
  resources: readonly string[];
  /** Perform a slow access check up front so list() can project the latest local state. */
  prepareList?(): Effect.Effect<void, Error>;
  list(): Effect.Effect<readonly ConnectionInstance[], Error>;
  check?(id: string): Effect.Effect<ConnectionInstance | null, Error>;
  connect?(
    options: ConnectionOptions,
    origin?: number,
  ): Effect.Effect<ConnectionInstance | null, Error>;
  reauthorize?(
    id: string,
    options: ConnectionOptions,
    origin?: number,
  ): Effect.Effect<ConnectionInstance | null, Error>;
  disconnect?(id: string): Effect.Effect<void, Error>;
};

type Availability = () => boolean | symbol | undefined;
type Registration = { provider: ConnectionProvider; enabled: Availability };
const providers = backendState(() => new Map<string, Registration>());

export function registerConnectionProvider(
  provider: ConnectionProvider,
  enabled: Availability = () => true,
) {
  const registry = providers.current();
  const id = provider.id;
  if (!id || id.includes(":") || registry.has(id))
    throw new Error(`Invalid or duplicate connection provider: ${id}.`);
  const registration = { provider, enabled };
  registry.set(id, registration);
  return () => {
    if (registry.get(id) === registration) registry.delete(id);
  };
}

const active = () => [...providers.current().values()].filter((entry) => entry.enabled());

export function connectionProviders(): ConnectionProviderInfo[] {
  return active().map(({ provider }) => ({
    id: provider.id,
    title: provider.title,
    source: provider.source ?? "extension",
    resources: [...provider.resources],
    actions: (["connect", "reauthorize", "disconnect"] as const).filter(
      (action) => !!provider[action],
    ),
  }));
}

function publicRow(provider: ConnectionProvider, row: ConnectionInstance): ConnectionSummary {
  const source = provider.source ?? "extension";
  if (!row.id || typeof row.id !== "string") throw new Error("Missing connection id.");
  return {
    id: source === "account" ? row.id : provider.id + ":" + row.id,
    provider: provider.id,
    title: provider.title,
    source,
    label: row.label,
    signedIn: row.signedIn,
    resources: row.resources.map(({ kind, granted, enabled, needs }) => {
      if (!provider.resources.includes(kind)) throw new Error("Undeclared connection resource.");
      return {
        kind,
        granted,
        enabled,
        needs: needs.map(({ operation, consequence, allow }) => ({
          operation,
          consequence,
          allow,
        })),
      };
    }),
  };
}

function captureOwner() {
  const backend = captureBackend();
  const current = captureAccount();
  return () => {
    if (!backend() || !current()) throw new AccountChanged();
  };
}

function captureProviders() {
  return [...providers.current().values()].flatMap((entry) => {
    const { provider } = entry;
    const activation = entry.enabled();
    if (!activation) return [];
    const current = () =>
      entry.enabled() === activation && providers.current().get(provider.id) === entry;
    return [{ current, provider }];
  });
}

export const registeredConnections = Effect.fn("Connections.list")(function* () {
  const check = captureOwner();
  const sources = captureProviders();
  const read = ({ current, provider }: (typeof sources)[number], prepare: boolean) =>
    Effect.gen(function* () {
      yield* evaluate(check);
      if (!current()) return [];
      if (
        prepare &&
        (provider.prepareList || provider.source === "account" || provider.source === "agent")
      ) {
        if (provider.prepareList) yield* provider.prepareList();
        return;
      }
      const rows = yield* provider.list();
      return yield* evaluate(() => {
        const ids = new Set<string>();
        return rows.map((row) => {
          if (ids.has(row.id)) throw new Error("Duplicate connection id.");
          ids.add(row.id);
          return publicRow(provider, row);
        });
      });
    }).pipe(
      Effect.catchCause((cause) => {
        if (
          Cause.hasInterruptsOnly(cause) ||
          Predicate.isTagged(Cause.squash(cause), "AccountChanged") ||
          provider.source === "account"
        )
          return Effect.failCause(cause);
        logger.warn("connections", `Couldn't list ${provider.id} connections.`);
        return Effect.succeed([]);
      }),
    );

  const groups = yield* Effect.forEach(sources, (source) => read(source, true), { concurrency: 4 });
  // Read prepared snapshots only after the slowest provider finishes probing.
  for (const [i, source] of sources.entries()) {
    if (groups[i] === undefined) groups[i] = yield* read(source, false);
  }
  yield* evaluate(check);
  return sources.flatMap(({ current }, i) => (current() ? (groups[i] ?? []) : []));
});

type Action = "check" | "connect" | "reauthorize" | "disconnect";
type Request = Omit<ConnectionRef, "id"> & ConnectionOptions & { id?: string };

function assertOwner(request: Request) {
  const active = activeAccountDataId();
  if (request?.owner !== (active ?? null) || accountDataId() !== active) throw new AccountChanged();
}

function localId(provider: ConnectionProvider, { id }: Request): string {
  const prefix = provider.source === "account" ? "" : provider.id + ":";
  if (typeof id !== "string" || !id.startsWith(prefix) || id.length === prefix.length)
    throw new Error("Choose a connection.");
  return id.slice(prefix.length);
}

function requestedEmail({ email }: Request): Pick<ConnectionOptions, "email"> {
  if (email === undefined) return {};
  if (typeof email !== "string" || !email.trim()) throw new Error("Enter an email address.");
  return { email: email.trim() };
}

function requestedSharedMail(
  provider: ConnectionProvider,
  { sharedMail }: Request,
): Pick<ConnectionOptions, "sharedMail"> {
  const isKnown = sharedMail === "address" || sharedMail === "directory";
  return provider.id === "microsoft" && isKnown ? { sharedMail } : {};
}

function requestedServices(
  provider: ConnectionProvider,
  { services }: Request,
): Pick<ConnectionOptions, "services"> {
  if (services === undefined) return {};
  const isSupported = (kind: string) =>
    (kind === "mail" || kind === "calendar") && provider.resources.includes(kind);
  if (!Array.isArray(services) || !services.length || !services.every(isSupported))
    throw new Error("Choose a supported service.");
  return { services: [...new Set(services)] };
}

function resolve(request: Request, action: Action) {
  assertOwner(request);
  const entry = providers.current().get(request.provider);
  const activation = entry?.enabled();
  if (!entry || !activation) throw new Error("This connection provider isn't available.");
  const { provider } = entry;
  const id = action === "connect" ? "" : localId(provider, request);
  const options: ConnectionOptions = {
    ...(action === "reauthorize" && requestedSharedMail(provider, request)),
    ...(action === "connect" && requestedEmail(request)),
    ...requestedServices(provider, request),
  };
  const assertSameOwner = captureOwner();
  return {
    provider,
    id,
    options,
    check() {
      assertSameOwner();
      if (providers.current().get(provider.id) !== entry || entry.enabled() !== activation)
        throw new Error("The connection provider changed.");
    },
  };
}

export const connectionAction = Effect.fn("Connections.action")(function* (
  action: Action,
  request: Request,
) {
  const { provider, id, options, check } = yield* evaluate(() => resolve(request, action));
  const origin = yield* RequestOrigin;
  let row: ConnectionInstance | null = null;
  if (action !== "connect") {
    row = provider.check
      ? yield* provider.check(id)
      : ((yield* provider.list()).find((item) => item.id === id) ?? null);
    yield* evaluate(check);
    if (row && row.id !== id) return yield* Effect.fail(new Error("The connection changed."));
    if (!row && action !== "check")
      return yield* Effect.fail(new Error("That connection no longer exists."));
  }
  if (action !== "check") {
    const unsupported = new Error("Manage this connection in its own settings.");
    if (action === "connect" && provider.connect) row = yield* provider.connect(options, origin);
    else if (action === "reauthorize" && provider.reauthorize)
      row = yield* provider.reauthorize(id, options, origin);
    else if (action === "disconnect" && provider.disconnect) {
      yield* provider.disconnect(id);
      row = null;
    } else return yield* Effect.fail(unsupported);
    yield* evaluate(check);
    broadcast("connections:changed");
  }
  return yield* evaluate(() => row && publicRow(provider, row));
});
