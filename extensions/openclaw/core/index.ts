import * as Option from "effect/Option";
import * as S from "effect/Schema";

import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import {
  background,
  supervised,
  evaluate,
  extensionAgent,
  gatewayConnectionProvider,
  logger,
  Device,
  providersState,
  type AgentId,
  type CoreExtension,
  type ExtensionOperations,
} from "@otter/core/extension-kit";
import type { OpenClawCalls } from "../shared/operations.ts";
import { manifest } from "../manifest.ts";
import { normalizeOpenClawUrl, openClawAgent, parseOpenClawSetupCode } from "./openclaw.ts";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const decodeAgent = S.decodeUnknownOption(S.Struct({ agent: S.String }));

function agentOf(params: unknown): AgentId {
  const id = str(Option.getOrUndefined(decodeAgent(params))?.agent);
  if (!id) throw new Error("Choose an agent.");
  return id;
}

/** A secure page (and its worker) can't open a plain `ws://` socket, except to this machine. */
function reachable(url: string, web: boolean): string {
  if (
    web &&
    /^ws:\/\//i.test(url) &&
    !/^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(url)
  )
    throw new Error(
      "The web app can only reach a gateway over wss://. Serve it with Tailscale (step 1) and make a new setup code.",
    );
  return url;
}

function credentials(
  input: Parameters<OpenClawCalls["agent:connectOpenClaw"]>[0],
  web: boolean,
  now: number,
) {
  let url: string;
  if ("code" in input) {
    const code = parseOpenClawSetupCode(str(input.code));
    if (!code)
      throw new Error("That isn't a setup code. Copy what openclaw qr --setup-code-only prints.");
    if (code.expiresAtMs && code.expiresAtMs < now)
      throw new Error(
        "That setup code has expired. Make a new one with openclaw qr --setup-code-only.",
      );
    url = reachable(normalizeOpenClawUrl(code.url), web);
    return { url, token: null, bootstrapToken: code.bootstrapToken };
  }
  url = str(input.url);
  const token = str(input.token);
  if (!url || !token) throw new Error("Paste a setup code, or the gateway address and token.");
  return { url: reachable(normalizeOpenClawUrl(url), web), token, bootstrapToken: null };
}

const agent = Effect.fn("OpenClaw.agent")(function* (params: unknown) {
  const id = yield* evaluate(() => agentOf(params));
  return yield* extensionAgent(id, openClawAgent);
});

const operations = {
  "agent:connectOpenClaw": (params) =>
    Effect.gen(function* () {
      const connection = yield* agent(params);
      const { kind } = yield* Device;
      const now = yield* Clock.currentTimeMillis;
      const { url, token, bootstrapToken } = yield* evaluate(() =>
        credentials(params, kind === "web", now),
      );
      yield* connection.save(
        { url },
        { "device-token": null, "bootstrap-token": bootstrapToken, token },
        () => connection.provider.reset(url),
      );
      logger.info("agent", "OpenClaw connecting", {
        with: "code" in params ? "setup code" : "token",
      });
      yield* background("OpenClaw.refresh", Effect.suspend(connection.refresh));
      return yield* connection.run(() => providersState(false));
    }),
  "agent:allowOpenClawFullAccess": (params) =>
    Effect.gen(function* () {
      const { provider, settings, run, refresh } = yield* agent(params);
      yield* run(() =>
        provider.allowFullAccess(settings, supervised("OpenClaw.refresh", Effect.suspend(refresh))),
      );
      return yield* run(() => providersState());
    }),
  "agent:openClawModels": (params) =>
    Effect.gen(function* () {
      const { provider, settings, run } = yield* agent(params);
      return yield* run(() => provider.models(settings));
    }),
  "agent:changeOpenClaw": (params) =>
    Effect.gen(function* () {
      const { provider, settings, run, refresh } = yield* agent(params);
      const change = params.change ?? {};
      yield* run(() => provider.change(settings, str(params.gatewayAgent) || null, change));
      if ("name" in change || "avatar" in change)
        yield* background("OpenClaw.refresh", Effect.suspend(refresh));
    }),
  "agent:allowOpenClawOwner": (params) =>
    Effect.gen(function* () {
      const { provider, settings, run, refresh } = yield* agent(params);
      yield* run(() => provider.allowOwner(settings));
      yield* run(refresh);
      return yield* run(() => providersState());
    }),
} satisfies ExtensionOperations<OpenClawCalls>;

export default {
  manifest,
  accountOperations: operations,
  activate({ registerAgent, registerConnectionProvider }) {
    registerAgent(openClawAgent);
    registerConnectionProvider(gatewayConnectionProvider(openClawAgent));
  },
} satisfies CoreExtension;
