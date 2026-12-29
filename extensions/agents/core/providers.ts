import * as Clock from "effect/Clock";
import * as Fiber from "effect/Fiber";
import { backendState, captureContext } from "@otter/runtime/scope";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { isMailboxPicture } from "@otter/contracts/relay";
import { registeredAgents, onAgentTypesChanged } from "@otter/runtime/extensions";
import { broadcast } from "@otter/runtime/events";
import { logger } from "@otter/runtime/logger";
import { forkForBackend, subscribe, supervised } from "@otter/runtime/background";
import { evaluate } from "@otter/runtime/effects";
import { chatKey } from "@otter/contracts/agent-sync";
import { deliveredChatId } from "@otter/contracts/chats";
import { entryRemoved, onAgentsChanged, undisturbed } from "@otter/runtime/identity/account-sync";
import { getOtterUser, onOtterAccountChange } from "@otter/runtime/identity/otter-account";
import {
  agentExists,
  agentSecrets,
  changedSettings,
  forgetAgentSettings,
  getAgentEntry,
  getProviderSettings,
  saveAgentConnection,
  saveProviderSettings,
} from "./settings.ts";
import {
  RUNTIME_MODES,
  type AgentContext,
  type AgentEntry,
  type AgentId,
  type AgentSettings,
  type AgentType,
  type ChatProvider,
  type CheckedStatus,
  type ProviderKind,
  type ProviderSettings,
  type ProviderSnapshot,
  type ProvidersState,
} from "@otter/contracts/agent-provider";

type Running = {
  provider: ChatProvider;
  type: AgentType;
  owner: ReturnType<typeof getOtterUser>;
  settings: AgentSettings;
  revision: number;
};

const providerState = backendState(() => ({
  running: new Map<AgentId, Running>(),
  checking: new Map<AgentId, Fiber.Fiber<void, Error>>(),
  checked: new Map<AgentId, Checked>(),
  known: new Map<AgentId, AgentEntry>(),
  generation: 0,
  stateVersion: 0,
}));

function captureAccount() {
  const owner = getOtterUser();
  const started = providerState.current().generation;
  return () => getOtterUser() === owner && providerState.current().generation === started;
}

function requireAccount(current: () => boolean) {
  if (!current()) throw new Error("The Otter account changed.");
}

export const settingsOf = (type: AgentType, entry: AgentEntry): AgentSettings => ({
  ...type.defaults,
  ...entry.settings,
});

function sameDestination(active: Running, entry: AgentEntry) {
  const settings = settingsOf(active.type, entry);
  return !active.type.restartFields?.some((key) => settings[key] !== active.settings[key]);
}

function startProvider(entry: AgentEntry, type: AgentType): Running {
  const { id } = entry;
  const owner = getOtterUser();
  const { running } = providerState.current();
  const found = running.get(id);
  if (found?.type === type && owner === found.owner && sameDestination(found, entry)) return found;
  if (found) stopProvider(id);
  const current = () =>
    providerState.current().running.get(id) === active && getOtterUser() === owner;
  const run = Effect.runForkWith(captureContext());
  const active: Running = {
    owner,
    type,
    settings: settingsOf(type, entry),
    revision: 0,
    provider: type.create({
      id,
      secrets: agentSecrets(id, type.deviceSecrets, () => {
        const revision = active.revision;
        return Effect.gen(function* () {
          if (!current() || active.revision !== revision) return false;
          const now = yield* getAgentEntry(id);
          return now?.kind === type.kind && sameDestination(active, now);
        }).pipe(undisturbed);
      }),
      chatDeleted: (sessionId) => entryRemoved(chatKey(deliveredChatId(id, sessionId))),
      recheck() {
        run(Effect.suspend(() => (current() ? Effect.asVoid(recheck(id)) : Effect.void)));
      },
    }),
  };
  running.set(id, active);
  return active;
}

export function instance(entry: AgentEntry, type: AgentType): ChatProvider {
  return startProvider(entry, type).provider;
}

export function runnable(all: ProviderSettings): { entry: AgentEntry; type: AgentType }[] {
  return all.agents.flatMap((entry) => {
    const type = registeredAgents().get(entry.kind);
    return type ? [{ entry, type }] : [];
  });
}

const lookup = Effect.fnUntraced(function* (id: AgentId) {
  const entry = yield* getAgentEntry(id);
  const type = entry && registeredAgents().get(entry.kind);
  if (!entry || !type) return yield* Effect.fail(new Error("This agent isn't on this device."));
  return { entry, type };
});

export const agentOf = Effect.fnUntraced(function* (id: AgentId) {
  const { entry, type } = yield* lookup(id);
  const active = yield* evaluate(() => startProvider(entry, type));
  return {
    entry,
    type,
    provider: active.provider,
    settings: settingsOf(type, entry),
    current: () =>
      providerState.current().running.get(id) === active && getOtterUser() === active.owner,
  };
}, undisturbed);

/** Capture before queueing work. Checking a stale entry must never start it again. */
export function captureAgent({ entry, type }: { entry: AgentEntry; type: AgentType }) {
  const { id } = entry;
  const sameAccount = captureAccount();
  let active = providerState.current().running.get(id);
  let revision = active?.revision;
  let settings = settingsOf(type, entry);
  const current = Effect.gen(function* () {
    if (!sameAccount()) return false;
    if (
      active &&
      ((yield* providerState).running.get(id) !== active || active.revision !== revision)
    )
      return false;
    if (registeredAgents().get(entry.kind) !== type) return false;
    const now = yield* getAgentEntry(id);
    return (
      now?.kind === entry.kind && JSON.stringify(settingsOf(type, now)) === JSON.stringify(settings)
    );
  }).pipe(undisturbed);
  const start = Effect.gen(function* () {
    if (!(yield* current)) return;
    active = yield* evaluate(() => startProvider(entry, type));
    revision = active.revision;
    return active.provider;
  }).pipe(undisturbed);
  const requireCurrent = Effect.flatMap(current, (live) =>
    live ? Effect.void : Effect.fail(new Error("This agent changed. Try again.")),
  );
  const run = Effect.fnUntraced(function* <A>(work: () => Effect.Effect<A, Error>) {
    yield* requireCurrent;
    const outcome = yield* Effect.result(Effect.uninterruptible(Effect.flatten(evaluate(work))));
    yield* requireCurrent;
    return yield* Effect.fromResult(outcome);
  });
  const save = Effect.fnUntraced(
    function* (
      patch: Record<string, unknown>,
      secrets?: Record<string, string | null>,
      reset?: (settings: AgentSettings) => void,
    ) {
      yield* requireCurrent;
      const outcome = yield* Effect.result(
        saveAgentConnection(id, type, patch, secrets ?? {}, current),
      );
      if (outcome._tag === "Failure") {
        yield* requireCurrent;
        return yield* Effect.fail(outcome.failure);
      }
      settings = { ...settings, ...patch };
      yield* requireCurrent;
      yield* evaluate(() => {
        if (active && secrets) {
          if (reset) {
            active.settings = settings;
            revision = ++active.revision;
            forgetCheck(id);
            reset(settings);
          } else {
            stopProvider(id);
            active = startProvider({ ...entry, settings }, type);
            revision = active.revision;
          }
        }
      });
      yield* remember;
      yield* requireCurrent;
    },
    undisturbed,
    Effect.uninterruptible,
  );
  return {
    entry,
    get settings() {
      return settings;
    },
    get provider() {
      return active?.provider;
    },
    start,
    current,
    run,
    save,
  };
}

export const extensionAgent = Effect.fnUntraced(function* <
  S extends AgentSettings,
  P extends ChatProvider<S>,
>(
  id: AgentId,
  definition: Pick<AgentType<S>, "kind" | "defaults"> & { create: (context: AgentContext) => P },
) {
  const { entry, type } = yield* lookup(id);
  if (type.create !== definition.create || type.kind !== definition.kind)
    return yield* Effect.fail(new Error("Choose an agent of this kind."));
  const scope = captureAgent({ entry, type });
  if (!(yield* scope.start)) return yield* Effect.fail(new Error("This agent changed. Try again."));
  return {
    id,
    get provider() {
      return scope.provider as P;
    },
    get settings() {
      return scope.settings as S;
    },
    current: scope.current,
    run: scope.run,
    save: (
      patch: Partial<S>,
      secrets?: Record<string, string | null>,
      reset?: (settings: S) => void,
    ) => scope.save(patch, secrets, reset && ((settings) => reset(settings as S))),
    refresh: () =>
      Effect.flatMap(scope.current, (live) => (live ? refreshProvider(id) : Effect.void)),
  };
}, undisturbed);

export const agentSettings = (id: AgentId) => Effect.map(agentOf(id), (agent) => agent.settings);

function selectedOf(
  settings: ProviderSettings,
  shown: { entry: AgentEntry; type: AgentType }[],
): AgentId | null {
  const usable = shown.filter(({ entry, type }) => settingsOf(type, entry).enabled);
  if (usable.some(({ entry }) => entry.id === settings.selected)) return settings.selected;
  return usable[0]?.entry.id ?? null;
}

const STALE_AFTER_MS = 5 * 60_000;

type Checked = CheckedStatus & { checkedAt: number | null };

export const gatewayAuthenticated = (id: AgentId) =>
  providerState.current().checked.get(id)?.auth.status === "authenticated";

export const agentPersona = (id: AgentId, slug: string) =>
  providerState
    .current()
    .checked.get(id)
    ?.models.find((model) => model.slug === slug);

function pendingSnapshot(settings: AgentSettings): Checked {
  return {
    installed: false,
    version: null,
    status: settings.enabled ? "warning" : "disabled",
    auth: { status: "unknown" },
    checkedAt: null,
    models: [],
    model: null,
    sessions: false,
  };
}

const snapshotOf = Effect.fnUntraced(function* (
  entry: AgentEntry,
  type: AgentType,
): Effect.fn.Return<ProviderSnapshot, Error> {
  const settings = settingsOf(type, entry);
  const provider = yield* evaluate(() => instance(entry, type));
  const snapshot = (yield* providerState).checked.get(entry.id) ?? pendingSnapshot(settings);
  const fallback = snapshot.models.find((m) => m.isDefault)?.slug ?? snapshot.models[0]?.slug;
  const chosen =
    settings.model && (!type.strictModels || snapshot.models.some((m) => m.slug === settings.model))
      ? settings.model
      : null;
  return {
    ...snapshot,
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    avatar: entry.avatar ?? null,
    enabled: settings.enabled,
    status: settings.enabled ? snapshot.status : "disabled",
    model: chosen || fallback || null,
    forks: Boolean(provider.fork),
    titles: Boolean(provider.retitle),
    liveBrowser: Boolean(provider.browserView),
    otherSessions: Boolean(provider.otherSessions),
    settings: {
      ...settings,
      ...(provider.settingsView ? yield* provider.settingsView(settings) : {}),
    },
  };
});

const remember = Effect.gen(function* () {
  const { agents } = yield* getProviderSettings;
  const state = yield* providerState;
  state.stateVersion++;
  state.known.clear();
  for (const entry of agents) state.known.set(entry.id, entry);
});

const snapshot = Effect.fnUntraced(function* (): Effect.fn.Return<ProvidersState, Error> {
  const all = yield* getProviderSettings;
  const { known } = yield* providerState;
  if (known.size === 0) for (const entry of all.agents) known.set(entry.id, entry);
  const shown = runnable(all);
  const providers = yield* Effect.forEach(shown, ({ entry, type }) => snapshotOf(entry, type), {
    concurrency: "unbounded",
  });
  return {
    providers,
    selected: selectedOf(all, shown),
    kinds: getOtterUser()
      ? [...registeredAgents().values()].map((type) => ({
          kind: type.kind,
          name: type.displayName,
        }))
      : [],
    others: all.agents
      .filter((entry) => !registeredAgents().has(entry.kind))
      .map(({ id, name, kind }) => ({ id, name, kind })),
  };
});

export const providersState = Effect.fnUntraced(function* (
  refresh = true,
  publish?: Effect.Effect<boolean, Error>,
): Effect.fn.Return<ProvidersState, Error> {
  const sameAccount = captureAccount();
  const registry = yield* providerState;
  // A slow settingsView can finish after a later edit or status check.
  for (;;) {
    const version = registry.stateVersion;
    const result = yield* Effect.result(snapshot());
    yield* evaluate(() => requireAccount(sameAccount));
    const state = yield* Effect.fromResult(result);
    if (version !== registry.stateVersion) continue;
    const now = yield* Clock.currentTimeMillis;
    for (const p of state.providers) {
      if (refresh && p.enabled && (p.checkedAt === null || now - p.checkedAt > STALE_AFTER_MS))
        yield* check(p.id);
    }
    if (publish && (yield* publish)) broadcast("agent:providersChanged", state);
    return state;
  }
});

const broadcastState = (
  refresh = true,
  current: Effect.Effect<boolean, Error> = Effect.succeed(true),
) => providersState(refresh, current);

function forgetCheck(id: AgentId) {
  const state = providerState.current();
  state.stateVersion++;
  const fiber = state.checking.get(id);
  state.checking.delete(id);
  fiber?.interruptUnsafe();
  state.checked.delete(id);
}

function stopProvider(id: AgentId) {
  const { running } = providerState.current();
  const active = running.get(id);
  running.delete(id);
  forgetCheck(id);
  try {
    active?.provider.shutdown();
  } catch (error) {
    logger.failure("agent", "Couldn't stop an agent", error);
  }
}

const check = Effect.fnUntraced(function* (id: AgentId) {
  const state = yield* providerState;
  const { checking } = state;
  const active = checking.get(id);
  if (active) return active;
  const user = getOtterUser();
  const probe = Effect.gen(function* () {
    if (getOtterUser() !== user) return;
    const entry = yield* getAgentEntry(id);
    const type = entry && registeredAgents().get(entry.kind);
    if (!entry || !type) return;
    const { settings, current, start } = captureAgent({ entry, type });
    if (!settings.enabled) return;
    const provider = yield* start;
    if (!provider) return;
    const kind = type.kind;
    const result = yield* provider.checkStatus(settings).pipe(Effect.result);
    if (!(yield* current)) return;
    if (result._tag === "Failure") {
      logger.failure("agent", "An agent's check failed", result.failure, {
        agent: kind,
        phase: "connect",
      });
    } else {
      const status = result.success;
      state.checked.set(id, {
        ...status,
        checkedAt: yield* Clock.currentTimeMillis,
      });
      state.stateVersion++;
      logger.info("agent", "provider checked", {
        kind,
        id,
        status: status.status,
        version: status.version,
      });
      if (status.status === "error" && status.installed && status.auth.status !== "unauthenticated")
        logger.failure("agent", "An agent's status is an error", new Error(status.message), {
          agent: kind,
          phase: "connect",
        });
    }
    // A failed probe leaves a stale snapshot. A broadcast must never trigger the next probe.
    yield* broadcastState(false, current);
  });
  const fiber = yield* forkForBackend(supervised("Agents.check", probe), {
    startImmediately: true,
  });
  checking.set(id, fiber);
  fiber.addObserver(() => {
    if (checking.get(id) === fiber) checking.delete(id);
  });
  return fiber;
}, undisturbed);

export const refreshProviders = Effect.fn("Agents.refreshProviders")(function* (ids?: AgentId[]) {
  const all = ids ?? runnable(yield* getProviderSettings).map(({ entry }) => entry.id);
  yield* Effect.forEach(all, (id) => Effect.flatMap(check(id), Fiber.await), {
    concurrency: 4,
    discard: true,
  });
});

const recheck = Effect.fnUntraced(function* (id: AgentId) {
  forgetCheck(id);
  return yield* check(id);
});

export const refreshProvider = (id: AgentId) =>
  Effect.asVoid(Effect.flatMap(recheck(id), Fiber.await));

const saveEntries = Effect.fnUntraced(
  function* (
    update: (agents: AgentEntry[]) => AgentEntry[],
    selected?: AgentId | null,
  ): Effect.fn.Return<void, Error> {
    const sameAccount = captureAccount();
    const current = yield* getProviderSettings;
    const next = {
      ...current,
      selected: selected === undefined ? current.selected : selected,
      agents: update(current.agents),
    };
    yield* saveProviderSettings(next);
    yield* evaluate(() => requireAccount(sameAccount));
    yield* remember;
  },
  undisturbed,
  Effect.uninterruptible,
);

export function saveAgentSettings(
  id: AgentId,
  patch: Partial<AgentSettings> & Record<string, unknown>,
) {
  return saveEntries((agents) =>
    agents.map((a) => (a.id === id ? { ...a, settings: { ...a.settings, ...patch } } : a)),
  );
}

const MAX_NAME = 60;

function nameFor(type: AgentType, taken: AgentEntry[]): string {
  const names = new Set(taken.map((a) => a.name));
  if (!names.has(type.displayName)) return type.displayName;
  for (let n = 2; ; n++)
    if (!names.has(`${type.displayName} ${n}`)) return `${type.displayName} ${n}`;
}

export const addAgent = Effect.fnUntraced(function* (
  kind: ProviderKind,
): Effect.fn.Return<{ id: AgentId; state: ProvidersState }, Error> {
  const type = registeredAgents().get(kind);
  if (!type) return yield* Effect.fail(new Error("This kind of agent isn't on this device."));
  if (!getOtterUser())
    return yield* Effect.fail(new Error("Sign in to your Otter account to add agents."));
  const sameAccount = captureAccount();
  const id = crypto.randomUUID();
  const current = yield* getProviderSettings;
  yield* saveEntries(
    (agents) => [
      ...agents,
      { id, kind, name: nameFor(type, agents), settings: {} as AgentSettings },
    ],
    current.selected ?? id,
  );
  yield* evaluate(() => requireAccount(sameAccount));
  logger.info("agent", "added", { kind, id });
  const state = yield* broadcastState();
  yield* evaluate(() => requireAccount(sameAccount));
  return { id, state };
});

const forget = Effect.fnUntraced(
  function* (entry: AgentEntry, remote: boolean): Effect.fn.Return<boolean, Error> {
    const { id, kind } = entry;
    const sameAccount = captureAccount();
    const type = registeredAgents().get(kind);
    const active = yield* evaluate(
      () =>
        providerState.current().running.get(id) ??
        (!remote && type ? startProvider(entry, type) : undefined),
    );
    const revision = active?.revision;
    const live = () =>
      sameAccount() &&
      registeredAgents().get(kind) === type &&
      providerState.current().running.get(id) === active &&
      active?.revision === revision &&
      (!active || (active.type === type && active.owner === getOtterUser()));
    const current = Effect.gen(function* () {
      if (!live()) return false;
      if (remote) return !(yield* agentExists(id));
      return JSON.stringify(yield* getAgentEntry(id)) === JSON.stringify(entry);
    });
    if (!(yield* current)) return false;
    if (type && active?.provider.remove) {
      const removed = yield* Effect.result(active.provider.remove(settingsOf(type, entry)));
      if (!(yield* current)) return false;
      if (removed._tag === "Failure")
        logger.info("agent", "not removed elsewhere", { id, error: String(removed.failure) });
    }
    const result = yield* Effect.result(
      forgetAgentSettings(id, registeredAgents("all").get(kind)?.secrets ?? [], remote, current),
    );
    const stale = result._tag === "Failure" && !(yield* current);
    if (live() && !(yield* agentExists(id))) {
      stopProvider(id);
      (yield* providerState).known.delete(id);
    }
    if (stale) return false;
    yield* Effect.fromResult(result);
    return sameAccount() && !(yield* agentExists(id));
  },
  undisturbed,
  Effect.uninterruptible,
);

function followAgents(agents?: Set<string>) {
  const sameAccount = captureAccount();
  return Effect.gen(function* () {
    if (!sameAccount()) return;
    const { known, running } = yield* providerState;
    const listed = new Map((yield* getProviderSettings).agents.map((a) => [a.id, a]));
    const removed = yield* Effect.filter([...known.values()], (a) =>
      listed.has(a.id) ? Effect.succeed(false) : Effect.map(agentExists(a.id), (kept) => !kept),
    );
    if (!agents) {
      for (const id of running.keys()) if (!listed.has(id)) stopProvider(id);
    }
    for (const id of agents ?? []) {
      const entry = listed.get(id);
      const type = entry && registeredAgents().get(entry.kind);
      const before = known.get(id);
      if (!entry || !type || !before) continue;
      const diff = changedSettings(before.settings, entry.settings);
      if (Object.keys(diff).length > 0) yield* restartIfNeeded(entry, type, diff);
      else {
        const active = running.get(id);
        if (active) active.revision++;
        yield* recheck(id);
      }
    }
    yield* remember;
    yield* Effect.forEach(removed, (entry) => forget(entry, true), {
      concurrency: "unbounded",
      discard: true,
    });
    if (sameAccount()) yield* broadcastState();
  }).pipe(undisturbed);
}

export const followProviders = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  let owner = getOtterUser();
  yield* subscribe(() =>
    onAgentTypesChanged((kind) => {
      const active = registeredAgents().get(kind);
      for (const [id, service] of providerState.current().running) {
        if (service.type.kind === kind && service.type !== active) stopProvider(id);
      }
      run(supervised("Agents.availability", followAgents()));
    }),
  );
  yield* subscribe(() =>
    onAgentsChanged(({ agents }) => {
      run(supervised("Agents.updated", followAgents(agents)).pipe(Effect.uninterruptible));
    }),
  );
  yield* subscribe(() =>
    onOtterAccountChange(() => {
      const next = getOtterUser();
      if (owner !== next) {
        owner = next;
        shutdownProviders();
      }
      run(supervised("Agents.account", followAgents()).pipe(Effect.uninterruptible));
    }),
  );
});

export const removeAgent = Effect.fnUntraced(function* (
  id: AgentId,
): Effect.fn.Return<ProvidersState, Error> {
  const sameAccount = captureAccount();
  const entry = yield* getAgentEntry(id);
  if (!entry) return yield* providersState(true);
  const removed = yield* forget(entry, false);
  yield* evaluate(() => requireAccount(sameAccount));
  if (!removed) return yield* Effect.fail(new Error("This agent changed. Try again."));
  logger.info("agent", "removed", { kind: entry.kind, id });
  return yield* broadcastState();
});

function checkedPatch(type: AgentType, raw: unknown): Partial<AgentSettings> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = (type.fields as Record<string, string | undefined>)[key];
    if (field === "boolean" && typeof value === "boolean") out[key] = value;
    else if (field === "string" && typeof value === "string") out[key] = value.trim();
    else if (field === "runtimeMode" && RUNTIME_MODES.includes(value as never)) out[key] = value;
    else if (
      field === "strings" &&
      Array.isArray(value) &&
      value.every((v) => typeof v === "string")
    )
      out[key] = [...new Set(value)].sort();
  }
  return out as Partial<AgentSettings>;
}

function identityPatch(raw: unknown): Partial<Pick<AgentEntry, "name" | "avatar">> {
  const p = raw as Record<string, unknown> | null;
  const out: Partial<Pick<AgentEntry, "name" | "avatar">> = {};
  if (typeof p?.name === "string" && p.name.trim()) out.name = p.name.trim().slice(0, MAX_NAME);
  if (p?.avatar === "" || isMailboxPicture(p?.avatar))
    out.avatar = (p?.avatar as string) || undefined;
  return out;
}

export const updateProviderSettings = Effect.fnUntraced(function* (
  patch: Record<string, unknown>,
): Effect.fn.Return<ProvidersState, Error> {
  const sameAccount = captureAccount();
  const current = yield* getProviderSettings;
  const { running } = yield* providerState;
  const changes: [AgentEntry, AgentType, Partial<AgentSettings>, Running | undefined][] = [];
  const agents = current.agents.map((entry) => {
    const type = registeredAgents().get(entry.kind);
    if (!type || !(entry.id in patch)) return entry;
    const change = checkedPatch(type, patch[entry.id]);
    const next = {
      ...entry,
      ...identityPatch(patch[entry.id]),
      settings: { ...entry.settings, ...change },
    };
    if (Object.keys(change).length) changes.push([next, type, change, running.get(entry.id)]);
    return next;
  });
  const selected =
    typeof patch.selected === "string" && agents.some((a) => a.id === patch.selected)
      ? patch.selected
      : current.selected;
  yield* saveProviderSettings({ ...current, selected, agents }).pipe(
    Effect.andThen(evaluate(() => requireAccount(sameAccount))),
    Effect.andThen(remember),
    Effect.andThen(
      Effect.gen(function* () {
        for (const [entry, type, change, active] of changes)
          if (running.get(entry.id) === active) yield* restartIfNeeded(entry, type, change);
      }),
    ),
    undisturbed,
    Effect.uninterruptible,
  );
  return yield* broadcastState();
});

const restartIfNeeded = Effect.fnUntraced(function* (
  entry: AgentEntry,
  type: AgentType,
  change: Record<string, unknown>,
) {
  const restart = (type.restartFields ?? []).some((key) => key in change);
  if (!restart && !("enabled" in change)) return;
  const enabled = settingsOf(type, entry).enabled;
  if (restart || !enabled) stopProvider(entry.id);
  if (enabled) yield* check(entry.id);
});

export function shutdownProviders(): void {
  const state = providerState.current();
  state.generation++;
  for (const id of state.checking.keys()) forgetCheck(id);
  for (const id of state.running.keys()) stopProvider(id);
  state.checked.clear();
  state.known.clear();
}
