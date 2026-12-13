import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { isMailboxPicture } from "@otter/contracts/relay";
import { registeredAgents, onAgentTypesChanged } from "@otter/runtime/extensions";
import { broadcast } from "@otter/runtime/events";
import { logger } from "@otter/runtime/logger";
import { subscribe, supervised } from "@otter/runtime/background";
import { attempt, evaluate } from "@otter/runtime/effects";
import { onAgentsChanged } from "@otter/runtime/identity/account-sync";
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

const running = new Map<AgentId, Running>();
let generation = 0;
let stateVersion = 0;

function captureAccount() {
  const owner = getOtterUser();
  const started = generation;
  return () => getOtterUser() === owner && generation === started;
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
  const found = running.get(id);
  if (found?.type === type && owner === found.owner && sameDestination(found, entry)) return found;
  if (found) stopProvider(id);
  const current = () => running.get(id) === active && getOtterUser() === owner;
  const active: Running = {
    owner,
    type,
    settings: settingsOf(type, entry),
    revision: 0,
    provider: type.create({
      id,
      secrets: agentSecrets(id, type.deviceSecrets, () => {
        const revision = active.revision;
        return () => {
          if (!current() || active.revision !== revision) return false;
          const now = getAgentEntry(id);
          return now?.kind === type.kind && sameDestination(active, now);
        };
      }),
      recheck: () => {
        if (current()) void refreshProvider(id);
      },
    }),
  };
  running.set(id, active);
  return active;
}

export function instance(entry: AgentEntry, type: AgentType): ChatProvider {
  return startProvider(entry, type).provider;
}

/** The agents this device runs, as you ordered them. */
export function runnable(all = getProviderSettings()): { entry: AgentEntry; type: AgentType }[] {
  return all.agents.flatMap((entry) => {
    const type = registeredAgents().get(entry.kind);
    return type ? [{ entry, type }] : [];
  });
}

function lookup(id: AgentId) {
  const entry = getAgentEntry(id);
  const type = entry && registeredAgents().get(entry.kind);
  if (!entry || !type) throw new Error("This agent isn't on this device.");
  return { entry, type };
}

export async function agentOf(id: AgentId) {
  const { entry, type } = lookup(id);
  const active = startProvider(entry, type);
  return {
    entry,
    type,
    provider: active.provider,
    settings: settingsOf(type, entry),
    current: () => running.get(id) === active && getOtterUser() === active.owner,
  };
}

/** Capture before queueing work. Checking a stale entry must never start it again. */
export function captureAgent({ entry, type }: { entry: AgentEntry; type: AgentType }) {
  const { id } = entry;
  const sameAccount = captureAccount();
  let active = running.get(id);
  let revision = active?.revision;
  let settings = settingsOf(type, entry);
  function current() {
    if (!sameAccount()) return false;
    if (active && (running.get(id) !== active || active.revision !== revision)) return false;
    if (registeredAgents().get(entry.kind) !== type) return false;
    const now = getAgentEntry(id);
    return (
      now?.kind === entry.kind && JSON.stringify(settingsOf(type, now)) === JSON.stringify(settings)
    );
  }
  function start() {
    if (!current()) return;
    active = startProvider(entry, type);
    revision = active.revision;
    return active.provider;
  }
  function requireCurrent() {
    if (!current()) throw new Error("This agent changed. Try again.");
  }
  async function run<A>(work: () => PromiseLike<A>) {
    requireCurrent();
    try {
      return await work();
    } finally {
      requireCurrent();
    }
  }
  async function save(
    patch: Record<string, unknown>,
    secrets?: Record<string, string | null>,
    reset?: (settings: AgentSettings) => void,
  ) {
    await run(async () => {
      await saveAgentConnection(id, type, patch, secrets ?? {}, current);
      settings = { ...settings, ...patch };
      requireCurrent();
      if (active && secrets) {
        // Only a provider that can detach the old destination may keep its instance.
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
      remember();
    });
  }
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

/** Connecting an agent must use the provider and settings of the extension that owns it. */
export function extensionAgent<S extends AgentSettings, P extends ChatProvider<S>>(
  id: AgentId,
  definition: Pick<AgentType<S>, "kind" | "defaults"> & { create: (context: AgentContext) => P },
) {
  return evaluate(() => {
    const { entry, type } = lookup(id);
    if (type.create !== definition.create || type.kind !== definition.kind)
      throw new Error("Choose an agent of this kind.");
    const scope = captureAgent({ entry, type });
    if (!scope.start()) throw new Error("This agent changed. Try again.");
    return {
      id,
      get provider() {
        return scope.provider as P;
      },
      get settings() {
        return scope.settings as S;
      },
      current: scope.current,
      run: <A>(work: () => PromiseLike<A>) => attempt(() => scope.run(work)),
      save: (
        patch: Partial<S>,
        secrets?: Record<string, string | null>,
        reset?: (settings: S) => void,
      ) => attempt(() => scope.save(patch, secrets, reset && ((settings) => reset(settings as S)))),
      refresh: () => {
        if (scope.current()) return refreshProvider(id);
        return Promise.resolve();
      },
    };
  });
}

export async function agentSettings(id: AgentId): Promise<AgentSettings> {
  return (await agentOf(id)).settings;
}

export async function hasAgent(id: AgentId): Promise<boolean> {
  return runnable().some(({ entry }) => entry.id === id);
}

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

const checked = new Map<AgentId, Checked>();
export const gatewayAuthenticated = (id: AgentId) =>
  checked.get(id)?.auth.status === "authenticated";

export const agentPersona = (id: AgentId, slug: string) =>
  checked.get(id)?.models.find((model) => model.slug === slug);
const checking = new Map<AgentId, Fiber.Fiber<void, Error>>();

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

async function snapshotOf(entry: AgentEntry, type: AgentType): Promise<ProviderSnapshot> {
  const settings = settingsOf(type, entry);
  const provider = instance(entry, type);
  const snapshot = checked.get(entry.id) ?? pendingSnapshot(settings);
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
    settings: { ...settings, ...(await provider.settingsView?.(settings)) },
  };
}

/** What each agent was when this device last ran it: another device's change restarts what it must. */
const known = new Map<AgentId, AgentEntry>();

function remember(): void {
  stateVersion++;
  known.clear();
  for (const entry of getProviderSettings().agents) known.set(entry.id, entry);
}

async function snapshot(): Promise<ProvidersState> {
  const all = getProviderSettings();
  if (known.size === 0) for (const entry of all.agents) known.set(entry.id, entry);
  const shown = runnable(all);
  const providers = await Promise.all(shown.map(({ entry, type }) => snapshotOf(entry, type)));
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
}

async function readState(refresh: boolean, publish?: () => boolean): Promise<ProvidersState> {
  const sameAccount = captureAccount();
  // A slow settingsView can finish after a later edit or status check.
  for (;;) {
    const version = stateVersion;
    let state: ProvidersState;
    try {
      state = await snapshot();
    } finally {
      requireAccount(sameAccount);
    }
    if (version !== stateVersion) continue;
    for (const p of state.providers) {
      if (refresh && p.enabled && (!p.checkedAt || Date.now() - p.checkedAt > STALE_AFTER_MS))
        void check(p.id);
    }
    if (publish?.()) broadcast("agent:providersChanged", state);
    return state;
  }
}

export const providersState = (refresh = true) => readState(refresh);
const broadcastState = (refresh = true, current = () => true) => readState(refresh, current);

function forgetCheck(id: AgentId) {
  stateVersion++;
  const fiber = checking.get(id);
  checking.delete(id);
  fiber?.interruptUnsafe();
  checked.delete(id);
}

function stopProvider(id: AgentId) {
  const active = running.get(id);
  running.delete(id);
  forgetCheck(id);
  try {
    active?.provider.shutdown();
  } catch (error) {
    logger.failure("agent", "Couldn't stop an agent", error);
  }
}

function check(id: AgentId) {
  const active = checking.get(id);
  if (active) return active;
  const user = getOtterUser();
  const probe = Effect.gen(function* () {
    if (getOtterUser() !== user) return;
    const entry = getAgentEntry(id);
    const type = entry && registeredAgents().get(entry.kind);
    if (!entry || !type) return;
    const { settings, current, start } = captureAgent({ entry, type });
    if (!settings.enabled) return;
    const provider = start();
    if (!provider) return;
    const kind = type.kind;
    const result = yield* attempt(() => provider.checkStatus(settings)).pipe(Effect.result);
    if (!current()) return;
    if (result._tag === "Failure") {
      logger.failure("agent", "An agent's check failed", result.failure, {
        agent: kind,
        phase: "connect",
      });
    } else {
      const status = result.success;
      checked.set(id, { ...status, checkedAt: Date.now() });
      stateVersion++;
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
    yield* attempt(() => broadcastState(false, current));
  });
  const fiber = Effect.runFork(supervised("Agents.check", probe));
  checking.set(id, fiber);
  fiber.addObserver(() => {
    if (checking.get(id) === fiber) checking.delete(id);
  });
  return fiber;
}

export const refreshProviders = Effect.fn("Agents.refreshProviders")(function* (ids?: AgentId[]) {
  const all = ids ?? runnable().map(({ entry }) => entry.id);
  yield* Effect.forEach(all, (id) => Fiber.await(check(id)), { concurrency: 4, discard: true });
});

export async function refreshProvider(id: AgentId): Promise<void> {
  forgetCheck(id);
  await Effect.runPromise(Fiber.await(check(id)));
}

async function saveEntries(
  update: (agents: AgentEntry[]) => AgentEntry[],
  selected?: AgentId | null,
): Promise<void> {
  const sameAccount = captureAccount();
  const current = getProviderSettings();
  const next = {
    ...current,
    selected: selected === undefined ? current.selected : selected,
    agents: update(current.agents),
  };
  await saveProviderSettings(next);
  requireAccount(sameAccount);
  remember();
}

export async function saveAgentSettings(
  id: AgentId,
  patch: Partial<AgentSettings> & Record<string, unknown>,
): Promise<void> {
  await saveEntries((agents) =>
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

/** Adds an agent of this kind, as it comes, named for its kind: its form connects it. */
export async function addAgent(
  kind: ProviderKind,
): Promise<{ id: AgentId; state: ProvidersState }> {
  const type = registeredAgents().get(kind);
  if (!type) throw new Error("This kind of agent isn't on this device.");
  if (!getOtterUser()) throw new Error("Sign in to your Otter account to add agents.");
  const sameAccount = captureAccount();
  const id = crypto.randomUUID();
  const current = getProviderSettings();
  await saveEntries(
    (agents) => [
      ...agents,
      { id, kind, name: nameFor(type, agents), settings: {} as AgentSettings },
    ],
    current.selected ?? id,
  );
  requireAccount(sameAccount);
  logger.info("agent", "added", { kind, id });
  const state = await broadcastState();
  requireAccount(sameAccount);
  return { id, state };
}

async function forget(entry: AgentEntry, remote: boolean): Promise<boolean> {
  const { id, kind } = entry;
  const sameAccount = captureAccount();
  const type = registeredAgents().get(kind);
  const active = running.get(id) ?? (!remote && type ? startProvider(entry, type) : undefined);
  const revision = active?.revision;
  const live = () =>
    sameAccount() &&
    registeredAgents().get(kind) === type &&
    running.get(id) === active &&
    active?.revision === revision &&
    (!active || (active.type === type && active.owner === getOtterUser()));
  const current = () =>
    live() &&
    (remote ? !agentExists(id) : JSON.stringify(getAgentEntry(id)) === JSON.stringify(entry));
  if (!current()) return false;
  if (type && active?.provider.remove) {
    try {
      await active.provider.remove(settingsOf(type, entry));
    } catch (error) {
      if (current()) logger.info("agent", "not removed elsewhere", { id, error: String(error) });
    }
    if (!current()) return false;
  }
  try {
    await forgetAgentSettings(
      id,
      registeredAgents("all").get(kind)?.secrets ?? [],
      remote,
      current,
    );
  } catch (error) {
    if (!current()) return false;
    throw error;
  } finally {
    if (live() && !agentExists(id)) {
      stopProvider(id);
      known.delete(id);
    }
  }
  return sameAccount() && !agentExists(id);
}

function followAgents(agents?: Set<string>) {
  const sameAccount = captureAccount();
  return attempt(async () => {
    if (!sameAccount()) return;
    const listed = new Map(getProviderSettings().agents.map((a) => [a.id, a]));
    const removed = [...known.values()].filter((a) => !listed.has(a.id) && !agentExists(a.id));
    if (!agents) {
      for (const id of running.keys()) if (!listed.has(id)) stopProvider(id);
    }
    for (const id of agents ?? []) {
      const entry = listed.get(id);
      const type = entry && registeredAgents().get(entry.kind);
      const before = known.get(id);
      if (!entry || !type || !before) continue;
      const diff = changedSettings(before.settings, entry.settings);
      if (Object.keys(diff).length > 0) restartIfNeeded(entry, type, diff);
      else {
        const active = running.get(id);
        if (active) active.revision++;
        void refreshProvider(id);
      }
    }
    remember();
    await Promise.all(removed.map((entry) => forget(entry, true)));
    if (sameAccount()) await broadcastState();
  });
}

export const followProviders = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  let owner = getOtterUser();
  yield* subscribe(() =>
    onAgentTypesChanged((kind) => {
      const active = registeredAgents().get(kind);
      for (const [id, service] of running) {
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

/** Removes the agent, its settings and its secrets; its chats stay, with no agent to run on. */
export async function removeAgent(id: AgentId): Promise<ProvidersState> {
  const sameAccount = captureAccount();
  const entry = getAgentEntry(id);
  if (!entry) return providersState();
  const removed = await forget(entry, false);
  requireAccount(sameAccount);
  if (!removed) throw new Error("This agent changed. Try again.");
  logger.info("agent", "removed", { kind: entry.kind, id });
  return broadcastState();
}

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

/** `{ selected?, [id]: settings, name, avatar }`: what the windows change. */
export async function updateProviderSettings(
  patch: Record<string, unknown>,
): Promise<ProvidersState> {
  const sameAccount = captureAccount();
  const current = getProviderSettings();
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
  await saveProviderSettings({ ...current, selected, agents });
  requireAccount(sameAccount);
  remember();
  for (const [entry, type, change, active] of changes)
    if (running.get(entry.id) === active) restartIfNeeded(entry, type, change);
  return broadcastState();
}

function restartIfNeeded(
  entry: AgentEntry,
  type: AgentType,
  change: Record<string, unknown>,
): void {
  const restart = (type.restartFields ?? []).some((key) => key in change);
  if (!restart && !("enabled" in change)) return;
  const enabled = settingsOf(type, entry).enabled;
  if (restart || !enabled) stopProvider(entry.id);
  if (enabled) check(entry.id);
}

export function shutdownProviders(): void {
  generation++;
  for (const id of checking.keys()) forgetCheck(id);
  for (const id of running.keys()) stopProvider(id);
  checked.clear();
  known.clear();
}
