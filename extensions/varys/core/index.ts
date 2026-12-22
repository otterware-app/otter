import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
  attempt,
  background,
  evaluate,
  extensionAgent,
  gatewayConnectionProvider,
  getOtterUser,
  logger,
  onOtterAccountChange,
  platform,
  providersState,
  subscribe,
  supervised,
  type AgentId,
  type CoreExtension,
  type ExtensionOperations,
} from "@otter/core/extension-kit";
import type { VarysCalls } from "../shared/operations.ts";
import { pair } from "@generalpursuit/varys";
import { manifest } from "../manifest.ts";
import { TOKEN } from "./client.ts";
import { registerRelay, removeRelay, revokeGrant } from "./relay.ts";
import { varysAgent } from "./varys.ts";

const agentParams = S.Struct({ agent: S.String });
const readAgentParams = S.decodeUnknownOption(agentParams);
const pairing = S.Struct({
  link: S.optional(S.Unknown),
  address: S.optional(S.Unknown),
  code: S.optional(S.Unknown),
}).pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))));
const readPairing = S.decodeUnknownSync(pairing);

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The agent a call is for, by its id. */
function agentOf(params: unknown): AgentId {
  const agent = str(Option.getOrUndefined(readAgentParams(params))?.agent);
  if (!agent) throw new Error("Choose an agent.");
  return agent;
}

/** How the grant is listed in varys's Settings → Sharing & access. */
function appName(): string {
  const { kind, deviceName } = platform();
  if (kind === "web") return "Otter on the web";
  return deviceName ? `Otter on ${deviceName}` : "Otter";
}

const agent = (id: AgentId) => extensionAgent(id, varysAgent);

/** This device's grant tells Otter's relay while the Otter account is signed in, and not after. */
const syncRelay = Effect.fn("Varys.relay")(function* (
  connection: Effect.Success<ReturnType<typeof agent>>,
) {
  const { provider, settings, current, run } = connection;
  const client = yield* run(() => provider.client(settings).pipe(Effect.orElseSucceed(() => null)));
  if (!client) return;
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (getOtterUser() && !settings.relayChannel) {
        const relayChannel = yield* run(() => registerRelay(current, client, appName()));
        if (relayChannel) yield* connection.save({ relayChannel });
      } else if (!getOtterUser() && settings.relayChannel) {
        yield* run(() => removeRelay(current, client, settings));
        yield* connection.save({ relayChannel: "" });
      }
    }),
  );
});

const syncRelays = Effect.gen(function* () {
  const owner = getOtterUser();
  const { providers } = yield* providersState();
  yield* Effect.forEach(
    providers.filter((p) => p.kind === varysAgent.kind),
    ({ id }) =>
      supervised(
        "Varys.relay",
        Effect.gen(function* () {
          if (getOtterUser() !== owner) return;
          yield* syncRelay(yield* agent(id));
        }),
      ),
    { concurrency: 4, discard: true },
  );
});

function credentials(params: unknown) {
  const p = readPairing(params);
  const link = str(p.link);
  if (link) return { link };
  const address = str(p.address);
  const code = str(p.code);
  if (!address || !code) throw new Error("Paste the pairing link, or varys's address and code.");
  return { address, code };
}

const operations = {
  "agent:connectVarys": (params) =>
    Effect.gen(function* () {
      const id = yield* evaluate(() => agentOf(params));
      const connection = yield* agent(id);
      const { settings, provider, run } = connection;
      const installation = settings.installation || crypto.randomUUID();
      const code = yield* evaluate(() => credentials(params));
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const paired = yield* run(() =>
            attempt(() => pair({ ...code, name: appName(), installation })),
          );
          if (paired.isErr()) return yield* Effect.fail(new Error(paired.error.message));
          const { address, agentId, token } = paired.value;
          yield* connection.save(
            { address, agentId, installation, relayChannel: "" },
            { [TOKEN]: token },
            provider.reset,
          );
          yield* run(() => removeRelay(connection.current, null, settings));
        }),
      );
      logger.info("agent", "varys paired");
      yield* supervised("Varys.relay", syncRelay(connection));
      yield* background("Varys.refresh", Effect.suspend(connection.refresh));
      return yield* run(() => providersState(false));
    }),
  "agent:disconnectVarys": (params) =>
    Effect.gen(function* () {
      const id = yield* evaluate(() => agentOf(params));
      const connection = yield* agent(id);
      const { provider, settings, run } = connection;
      const client = yield* run(() =>
        provider.client(settings).pipe(Effect.orElseSucceed(() => null)),
      );
      const revoked = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const ended = yield* run(() => revokeGrant(connection.current, client, settings));
          yield* connection.save(
            { address: "", agentId: "", relayChannel: "" },
            { [TOKEN]: null },
            provider.reset,
          );
          return ended;
        }),
      );
      yield* background("Varys.refresh", Effect.suspend(connection.refresh));
      const state = yield* run(() => providersState(false));
      return {
        state,
        ...(!revoked && {
          notice:
            "Disconnected here, but varys couldn't be reached. Remove “" +
            appName() +
            "” in varys's Sharing & access.",
        }),
      };
    }),
  "agent:varysRelay": (params) =>
    Effect.gen(function* () {
      const id = yield* evaluate(() => agentOf(params));
      const connection = yield* agent(id);
      yield* syncRelay(connection);
      return yield* connection.run(() => providersState());
    }),
} satisfies ExtensionOperations<VarysCalls>;

export default {
  manifest,
  accountOperations: operations,
  activate({ registerAgent, registerConnectionProvider }) {
    registerAgent(varysAgent);
    registerConnectionProvider(gatewayConnectionProvider(varysAgent));
  },
  start: Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime();
    yield* subscribe(() => onOtterAccountChange(() => run(supervised("Varys.relay", syncRelays))));
  }),
} satisfies CoreExtension;
