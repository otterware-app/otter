import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import {
  SELECTED_KEY,
  agentDeviceKey,
  agentKey,
  secretKey,
  type AgentMutation,
  type AgentRecord,
} from "@otter/contracts/agent-sync";

import { registeredAgents } from "@otter/runtime/extensions";
import {
  deviceId,
  entries,
  entry,
  mutate,
  readAgentSecret,
  commitSecrets,
} from "@otter/runtime/identity/account-sync";
import { getOtterUser } from "@otter/runtime/identity/otter-account";
import type {
  AgentEntry,
  AgentId,
  AgentSecrets,
  AgentSettings,
  AgentType,
  ProviderSettings,
} from "@otter/contracts/agent-provider";

/**
 * The agents you added (each one's kind, name, picture and settings, and the one new chats start
 * with), from the account's (agent-sync.ts): what every device shares, and over it this device's
 * own fields (a CLI's path). Their secrets (a Hermes API key, an OpenClaw token) follow the account
 * too, except the ones that pair this device alone; they're in the platform's secrets under the
 * agent's id, never sent to the renderer, never logged.
 */

const fields = S.Record(recordKey, S.Unknown);
const storedAgent = S.Struct({
  id: S.String,
  kind: S.String,
  name: S.String,
  avatar: S.optional(
    S.UndefinedOr(S.String).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  ),
  settings: fields,
  addedAt: S.Finite.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(0))),
    S.withDecodingDefault(Effect.succeed(0)),
  ),
});
const selectedAgent = S.NullOr(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(null))),
);
const readFields = S.decodeUnknownSync(S.NullishOr(fields));
const readAgent = S.decodeUnknownSync(S.NullishOr(storedAgent));
const findAgent = S.decodeUnknownOption(storedAgent);
const readSelected = S.decodeUnknownSync(selectedAgent);

const deviceFields = (kind: string) =>
  (registeredAgents("all").get(kind)?.deviceFields ?? []) as readonly string[];

function split(kind: string, settings: Record<string, unknown>) {
  const own = deviceFields(kind);
  const shared: Record<string, unknown> = {};
  const device: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings))
    (own.includes(key) ? device : shared)[key] = value;
  return { shared, device };
}

function onDevice({ id, kind, name, avatar, settings }: AgentRecord, device: string): AgentEntry {
  return {
    id,
    kind,
    name,
    ...(avatar && { avatar }),
    settings: {
      ...settings,
      ...readFields(entry<unknown>(agentDeviceKey(id, device))),
    } as AgentSettings,
  };
}

export function getAgentEntry(id: AgentId): AgentEntry | undefined {
  if (!getOtterUser()) return;
  const record = readAgent(entry<unknown>(agentKey(id)));
  return record ? onDevice(record, deviceId()) : undefined;
}

/** No agents without an Otter account: they're the account's. */
export function getProviderSettings(): ProviderSettings {
  if (!getOtterUser()) return { selected: null, agents: [] };
  const device = deviceId();
  const agents = entries<unknown>("agent/")
    .flatMap(({ value }) => Option.getOrUndefined(findAgent(value)) ?? [])
    .sort((a, b) => a.addedAt - b.addedAt)
    .map((record) => onDevice(record, device));
  return { selected: readSelected(entry<unknown>(SELECTED_KEY)), agents };
}

export const changedSettings = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => JSON.stringify(before[key]) !== JSON.stringify(value),
    ),
  );

/** Writes what differs from the agents as they are: each change its own mutation, so devices don't overwrite one another. */
export const saveProviderSettings = (next: ProviderSettings) =>
  evaluate(() => {
    const current = getProviderSettings();
    const device = deviceId();
    const mutations: AgentMutation[] = [];
    let addedAt = Math.max(
      0,
      ...entries<unknown>("agent/").map(
        ({ value }) => Option.getOrUndefined(findAgent(value))?.addedAt ?? 0,
      ),
    );
    for (const agent of next.agents) {
      const before = current.agents.find((a) => a.id === agent.id);
      const after = split(agent.kind, agent.settings);
      if (!before) {
        mutations.push({
          op: "agent.set",
          id: agent.id,
          kind: agent.kind,
          name: agent.name,
          ...(agent.avatar && { avatar: agent.avatar }),
          settings: after.shared,
          addedAt: ++addedAt,
        });
      } else {
        const prior = split(before.kind, before.settings);
        const settings = changedSettings(prior.shared, after.shared);
        const avatar =
          (agent.avatar ?? null) === (before.avatar ?? null) ? undefined : (agent.avatar ?? null);
        if (agent.name !== before.name || avatar !== undefined || Object.keys(settings).length > 0)
          mutations.push({
            op: "agent.set",
            id: agent.id,
            kind: agent.kind,
            ...(agent.name !== before.name && { name: agent.name }),
            ...(avatar !== undefined && { avatar }),
            ...(Object.keys(settings).length > 0 && { settings }),
          });
        after.device = changedSettings(prior.device, after.device);
      }
      if (Object.keys(after.device).length > 0)
        mutations.push({ op: "agent.device", id: agent.id, device, settings: after.device });
    }
    for (const agent of current.agents)
      if (!next.agents.some((a) => a.id === agent.id))
        mutations.push({ op: "agent.remove", id: agent.id });
    if (next.selected !== current.selected) mutations.push({ op: "select", id: next.selected });
    return mutate(mutations);
  }).pipe(Effect.flatten);

export const forgetAgentSettings = (
  id: AgentId,
  names: readonly string[],
  remote: boolean,
  current: () => boolean,
) =>
  evaluate(() => {
    // An older install may have device secrets with no corresponding entry in the copy.
    const deviceSecrets = new Map(names.map((name) => [secretKey(id, name), null] as const));
    return mutate(remote ? [] : [{ op: "agent.remove", id }], undefined, {
      current,
      deviceSecrets,
    });
  }).pipe(Effect.flatten);

/** A new destination and its credentials must become readable together. */
export const saveAgentConnection = (
  id: AgentId,
  type: AgentType,
  patch: Record<string, unknown>,
  secrets: Record<string, string | null>,
  current: () => boolean,
) =>
  evaluate(() => {
    const mutations: AgentMutation[] = [];
    const deviceSecrets = new Map<string, string | null>();
    for (const [name, value] of Object.entries(secrets)) {
      if (!type.secrets?.includes(name)) throw new Error("Unknown agent secret.");
      if (type.deviceSecrets?.includes(name)) deviceSecrets.set(secretKey(id, name), value);
      else mutations.push({ op: "secret.set", agent: id, name, value });
    }
    const { shared, device } = split(type.kind, patch);
    if (Object.keys(shared).length)
      mutations.push({ op: "agent.set", id, kind: type.kind, settings: shared });
    if (Object.keys(device).length)
      mutations.push({ op: "agent.device", id, device: deviceId(), settings: device });
    return mutate(mutations, undefined, { current, deviceSecrets });
  }).pipe(Effect.flatten);

/** `deviceSecrets` stay on this device; the others are the account's, kept by the relay. */
export function agentSecrets(
  id: AgentId,
  deviceSecrets: readonly string[] = [],
  capture: () => () => boolean = () => () => true,
): AgentSecrets {
  const own = (name: string) => deviceSecrets.includes(name);
  function write(name: string, value: string | null) {
    const current = capture();
    const key = secretKey(id, name);
    return evaluate(() => {
      if (own(name) || (value === null && entry(key) == null))
        return commitSecrets(new Map([[key, value]]), current, () => undefined);
      return mutate([{ op: "secret.set", agent: id, name, value }], undefined, { current });
    }).pipe(
      Effect.flatten,
      Effect.when(Effect.sync(current)),
      Effect.asVoid,
      Effect.catch((error) => (current() ? Effect.fail(error) : Effect.void)),
    );
  }
  return {
    get: (name) => readAgentSecret(secretKey(id, name), capture()),
    set: write,
    delete: (name) => write(name, null),
  };
}

/** Not removed: it may only be out of sight, without the account. */
export const agentExists = (id: AgentId) => entry(agentKey(id)) !== null;
