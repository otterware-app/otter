import * as Predicate from "effect/Predicate";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { serverFor, utilityServer } from "./servers.ts";
import type { CodexSpawnError } from "./codex-app-server.ts";
import { agentActivity, evaluate, codexStep, dataUrl, TextStream } from "@otter/core/extension-kit";
import {
  agentWorkspace,
  logger,
  readAgentFile,
  withAttachmentPaths,
} from "@otter/otter-desktop/extension-kit";
import type {
  AgentType,
  ChatProvider,
  ChatSessionMessage,
  Emit,
  ProviderModel,
  SendTurnInput,
} from "@otter/core/extension-kit";
import { CODEX_DEFAULTS, type CodexSettings } from "./settings.ts";
import { type Sessions, type Session, type ActiveTurn } from "./session.ts";
import { PROBE_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "./timeouts.ts";
import { listModels, planLabel, turnOptions } from "./models.ts";
import { openSession, armIdle, stopSession } from "./sessions.ts";
import { turnPolicy, settleApprovals, approvalResponse } from "./permissions.ts";
import { itemSchema, userText, toolOutput } from "./messages.ts";

export const codexAgent: AgentType<CodexSettings> = {
  kind: "codex",
  displayName: "Codex",
  defaults: CODEX_DEFAULTS,
  fields: {
    enabled: "boolean",
    binaryPath: "string",
    homePath: "string",
    launchArgs: "string",
    model: "string",
    reasoningEffort: "string",
    serviceTier: "string",
    runtimeMode: "runtimeMode",
  },
  deviceFields: ["binaryPath", "homePath", "launchArgs"],
  restartFields: ["binaryPath", "homePath", "launchArgs"],
  create: createCodex,
};

/**
 * Codex's own lookup of the ChatGPT workspace failed (not a 401 or a timeout, which it words
 * apart): seen while the computer was offline.
 */
class RoutingFailed extends Data.TaggedError("RoutingFailed") {}
class AccessRevoked extends Data.TaggedError("AccessRevoked") {}
const optionalText = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const accountInfo = S.Struct({
  account: S.optional(
    S.NullOr(S.Struct({ type: S.String, email: optionalText, planType: optionalText })),
  ),
  requiresOpenaiAuth: S.Boolean.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(false))),
    S.withDecodingDefault(Effect.succeed(false)),
  ),
});
const readAccountInfo = S.decodeUnknownEffect(accountInfo);
const skills = S.Struct({
  data: S.Array(
    S.Struct({
      skills: S.Array(
        S.Struct({
          name: S.String,
          description: S.String.pipe(
            S.catchDecoding(() => Effect.succeed(Option.some(""))),
            S.withDecodingDefault(Effect.succeed("")),
          ),
          shortDescription: optionalText,
          path: S.String,
          enabled: S.Boolean.pipe(
            S.catchDecoding(() => Effect.succeed(Option.some(false))),
            S.withDecodingDefault(Effect.succeed(false)),
          ),
        }),
      ),
    }),
  ),
});
const readSkills = S.decodeUnknownEffect(skills);
const threads = S.Struct({
  data: S.Array(
    S.Struct({
      id: S.String,
      name: optionalText,
      preview: optionalText,
      updatedAt: S.Finite.pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(0))),
        S.withDecodingDefault(Effect.succeed(0)),
      ),
    }),
  ),
});
const readThreads = S.decodeUnknownEffect(threads);
const history = S.Struct({ data: S.Array(S.Struct({ items: S.Array(itemSchema) })) });
const readHistory = S.decodeUnknownEffect(history);
const startedTurn = S.Struct({ turn: S.Struct({ id: S.String }) });
const readStartedTurn = S.decodeUnknownEffect(startedTurn);

/** One Codex agent: its own app-servers, as it may run another binary or account (`homePath`). */
export function createCodex(): ChatProvider<CodexSettings> {
  const activity = agentActivity();
  const sessions: Sessions = new Map();
  const starting = new Map<string, Deferred.Deferred<void>>();
  const turnsByRequest = new Map<string, Session>();
  const utility = utilityServer();
  let knownModels: ProviderModel[] = [];

  const provider: ChatProvider<CodexSettings> = {
    checkStatus(settings) {
      const base = {
        models: [] as ProviderModel[],
        model: settings.model || null,
        sessions: true,
      };
      const probe = Effect.scoped(
        Effect.gen(function* () {
          const server = yield* serverFor(settings);
          const account = yield* server
            .request("account/read", {}, PROBE_TIMEOUT_MS, readAccountInfo)
            .pipe(
              Effect.mapError((error): Error | RoutingFailed =>
                error.message === "workspace routing discovery failed"
                  ? new RoutingFailed()
                  : error,
              ),
              Effect.retry({ times: 1, while: Predicate.isTagged("RoutingFailed") }),
              Effect.catchTag("RoutingFailed", () => Effect.succeed(null)),
            );
          if (!account) {
            return {
              ...base,
              installed: true,
              version: server.version,
              status: "warning" as const,
              auth: { status: "unknown" as const },
              message: "Codex couldn't reach ChatGPT to check your account. Check your connection.",
            };
          }
          const version = server.version;
          if (!account.account && account.requiresOpenaiAuth) {
            return {
              ...base,
              installed: true,
              version,
              status: "error" as const,
              auth: { status: "unauthenticated" as const },
              message: "Codex CLI is not authenticated. Run `codex login` and try again.",
            };
          }
          const models = yield* listModels(server);
          knownModels = models;
          const acct = account.account;
          const fallbackModel = models.find((m) => m.isDefault)?.slug ?? models[0]?.slug ?? null;
          return {
            ...base,
            installed: true,
            version,
            status: "ready" as const,
            models,
            model: settings.model || fallbackModel,
            auth: acct
              ? {
                  status: "authenticated" as const,
                  label:
                    acct.type === "chatgpt"
                      ? planLabel(acct.planType)
                      : acct.type === "apiKey"
                        ? "API key"
                        : acct.type,
                  ...(acct.email ? { email: acct.email } : {}),
                }
              : { status: "unknown" as const },
          };
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: PROBE_TIMEOUT_MS,
          orElse: () => Effect.fail(new Error("Timed out while checking Codex.")),
        }),
      );
      const failed = (message: string, installed = true) => ({
        ...base,
        installed,
        version: null,
        status: "error" as const,
        auth: { status: "unknown" as const },
        message,
      });
      return activity.owned(
        probe.pipe(
          Effect.mapError((error): Error | CodexSpawnError | AccessRevoked =>
            error.message.startsWith(
              "Your access token could not be refreshed because your refresh token was revoked.",
            )
              ? new AccessRevoked()
              : error,
          ),
          Effect.catchTag("AccessRevoked", () =>
            Effect.succeed({
              ...failed("Codex CLI is not authenticated. Run `codex login` and try again."),
              auth: { status: "unauthenticated" as const },
            }),
          ),
          Effect.catchTag("CodexSpawnError", ({ message }) =>
            Effect.succeed(
              failed(
                `${message}. Install it with \`npm i -g @openai/codex\` or set the binary path.`,
                false,
              ),
            ),
          ),
          Effect.catch(({ message }) =>
            Effect.succeed(failed(`Codex app-server probe failed: ${message}`)),
          ),
        ),
      );
    },

    sendTurn(turn: SendTurnInput, settings: CodexSettings, emit: Emit) {
      return activity.owned(
        Effect.suspend(() => {
          const { requestId } = turn;
          const cancelled = Deferred.makeUnsafe<void>();
          starting.set(requestId, cancelled);
          const send = Effect.scoped(
            Effect.gen(function* () {
              const attached = turn.attachments ?? [];
              const images = yield* Effect.forEach(
                attached.filter((a) => a.kind === "image"),
                (image) => dataUrl(image).pipe(Effect.map((url) => ({ type: "image", url }))),
                { concurrency: "unbounded" },
              );
              const session = yield* openSession(sessions, settings, turn.sessionId).pipe(
                Effect.tapError((error) =>
                  Effect.sync(() =>
                    logger.info("agent", "codex session failed", { error: String(error) }),
                  ),
                ),
                Effect.catchTag("CodexSpawnError", () => Effect.succeed("not_installed")),
                Effect.catch(({ message }) => Effect.succeed(`agent_error: ${message}`)),
              );
              if (typeof session === "string")
                return emit({ requestId, type: "error", message: session });
              let interrupted = false;
              yield* Effect.addFinalizer((exit) =>
                Effect.sync(() => {
                  turnsByRequest.delete(requestId);
                  if (session.turn?.requestId === requestId) session.turn = null;
                  if (interrupted || exit._tag === "Failure") stopSession(sessions, session);
                  else armIdle(sessions, session);
                }),
              );
              if (session.threadId !== turn.sessionId)
                emit({ requestId, type: "session", sessionId: session.threadId });
              session.idleTimer?.interruptUnsafe();
              session.mode = settings.runtimeMode;

              const finished = Deferred.makeUnsafe<void>();
              session.turn = {
                requestId,
                emit,
                turnId: null,
                cancelRequested: false,
                text: new TextStream(requestId, emit),
                error: null,
                approvals: new Map(),
                finish: () => {
                  if (session.turn?.requestId === requestId) {
                    interrupted = session.turn.cancelRequested;
                    session.turn = null;
                  }
                  Deferred.doneUnsafe(finished, Effect.void);
                },
              };
              starting.delete(requestId);
              turnsByRequest.set(requestId, session);
              const input: unknown[] = [];
              if (turn.skill?.path)
                input.push({
                  type: "skill",
                  name: turn.skill.name,
                  path: turn.skill.path,
                });
              const base =
                turn.input || (attached.length ? "" : `Use the ${turn.skill?.name ?? ""} skill.`);
              input.push(
                { type: "text", text: withAttachmentPaths(base, attached), text_elements: [] },
                ...images,
              );
              const result = yield* Effect.result(
                session.server.request(
                  "turn/start",
                  {
                    threadId: session.threadId,
                    input,
                    ...(settings.model ? { model: settings.model } : {}),
                    ...turnOptions(settings, knownModels),
                    ...turnPolicy(settings),
                  },
                  REQUEST_TIMEOUT_MS,
                  readStartedTurn,
                ),
              );
              if (result._tag === "Failure") {
                const error = result.failure;
                if (Deferred.isDoneUnsafe(finished)) return;
                emit({
                  requestId,
                  type: "error",
                  message: `agent_error: ${String(error instanceof Error ? error.message : error)}`,
                });
                session.turn = null;
                stopSession(sessions, session);
                return;
              }
              const active: ActiveTurn | null = session.turn;
              if (active?.requestId === requestId) {
                active.turnId ??= result.success.turn.id;
                if (active.cancelRequested && !Deferred.isDoneUnsafe(finished))
                  provider.cancel(requestId);
              }
              yield* Deferred.await(finished);
            }),
          );
          return Effect.raceFirst(
            send,
            Deferred.await(cancelled).pipe(
              Effect.tap(() =>
                Effect.sync(() => emit({ requestId, type: "error", message: "cancelled" })),
              ),
            ),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                starting.delete(requestId);
              }),
            ),
          );
        }),
      );
    },

    steer(requestId, input) {
      return activity.owned(
        Effect.gen(function* () {
          const session = turnsByRequest.get(requestId);
          const turn = session?.turn;
          if (!session || !turn?.turnId || turn.requestId !== requestId) return false;
          return yield* session.server
            .request(
              "turn/steer",
              {
                threadId: session.threadId,
                expectedTurnId: turn.turnId,
                input: [{ type: "text", text: input, text_elements: [] }],
              },
              REQUEST_TIMEOUT_MS,
            )
            .pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.sync(() => {
                  logger.info("agent", "codex steer failed", { error: String(error) });
                  return false;
                }),
              ),
            );
        }),
      );
    },

    cancel(requestId) {
      const pending = starting.get(requestId);
      if (pending) {
        Deferred.doneUnsafe(pending, Effect.void);
        return;
      }
      const session = turnsByRequest.get(requestId);
      const turn = session?.turn;
      if (!session || !turn || turn.requestId !== requestId) return;
      turn.cancelRequested = true;
      if (!turn.turnId || turn.interruptSent) return;
      turn.interruptSent = true;
      // An open approval blocks Codex's loop: settle it before interrupting.
      settleApprovals(session, turn, "cancel");
      session.tools.cancelApprovals();
      activity.run(
        session.server
          .request(
            "turn/interrupt",
            { threadId: session.threadId, turnId: turn.turnId },
            REQUEST_TIMEOUT_MS,
          )
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                logger.info("agent", "codex interrupt failed", {
                  error: String(error),
                });
                stopSession(sessions, session);
              }),
            ),
          ),
      );
    },

    respondApproval(requestId, approvalId, decision) {
      return evaluate(() => {
        const session = turnsByRequest.get(requestId);
        const turn = session?.turn;
        const request = turn?.approvals.get(approvalId);
        if (!session || !turn || !request) return;
        turn.approvals.delete(approvalId);
        session.server.respond(request.id, approvalResponse(request, decision));
        turn.emit({ requestId, type: "approvalResolved", approvalId });
      });
    },

    listSkills(settings) {
      return activity.owned(
        Effect.gen(function* () {
          const cwd = yield* agentWorkspace;
          const response = yield* utility.use(settings, (server) =>
            server.request("skills/list", { cwds: [cwd] }, PROBE_TIMEOUT_MS, readSkills),
          );
          const seen = new Set<string>();
          return response.data
            .flatMap((entry) => entry.skills)
            .filter((s) => s.enabled && !seen.has(s.name) && seen.add(s.name))
            .map((s) => ({
              name: s.name,
              description: s.shortDescription || s.description,
              category: null,
              path: s.path,
            }));
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              logger.info("agent", "codex skills failed", { error: String(error) });
              return [];
            }),
          ),
        ),
      );
    },

    listSessions(settings, limit) {
      return activity.owned(
        Effect.gen(function* () {
          const cwd = yield* agentWorkspace;
          const response = yield* utility.use(settings, (server) =>
            server.request(
              "thread/list",
              { cwd, limit, sortKey: "updated_at", useStateDbOnly: true },
              PROBE_TIMEOUT_MS,
              readThreads,
            ),
          );
          return response.data.map((t) => ({
            id: t.id,
            title: t.name ?? null,
            source: "codex",
            lastActive: (t.updatedAt ?? 0) * 1000,
            messageCount: t.preview ? 1 : 0,
            preview: t.preview ?? null,
          }));
        }),
      );
    },

    readSession(settings, sessionId) {
      return activity.owned(
        Effect.gen(function* () {
          const response = yield* utility.use(settings, (server) =>
            server.request(
              "thread/turns/list",
              {
                threadId: sessionId,
                itemsView: "full",
                sortDirection: "asc",
                limit: 100,
              },
              PROBE_TIMEOUT_MS,
              readHistory,
            ),
          );
          const messages: ChatSessionMessage[] = [];
          for (const turn of response.data) {
            for (const item of turn.items) {
              const step = codexStep(item);
              if (item.type === "userMessage")
                messages.push({ role: "user", text: userText(item) });
              else if (item.type === "agentMessage")
                messages.push({ role: "assistant", text: String(item.text ?? "") });
              else if (step) {
                messages.push({ role: "assistant", text: "", toolCalls: [step] });
                messages.push({ role: "tool", text: toolOutput(item) });
              }
            }
          }
          return messages;
        }),
      );
    },

    readFile: (_settings, _sessionId, href) => activity.owned(readAgentFile(href)),

    deleteSession(settings, sessionId) {
      return activity.owned(
        Effect.gen(function* () {
          const live = sessions.get(sessionId);
          if (live) stopSession(sessions, live);
          yield* utility.use(settings, (server) =>
            server.request("thread/archive", { threadId: sessionId }, PROBE_TIMEOUT_MS),
          );
        }),
      );
    },

    shutdown() {
      activity.close();
      for (const session of sessions.values()) stopSession(sessions, session);
      utility.stop();
    },
  };
  return provider;
}
