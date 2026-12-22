import * as Data from "effect/Data";
import { z } from "zod";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { serverFor, utilityServer } from "./servers.ts";
import { CodexSpawnError } from "./codex-app-server.ts";
import {
  agentActivity,
  attempt,
  evaluate,
  codexStep,
  dataUrl,
  TextStream,
} from "@otter/core/extension-kit";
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
const optionalText = z.string().optional().catch(undefined);
const accountInfo = z.object({
  account: z.object({ type: z.string(), email: optionalText, planType: optionalText }).nullish(),
  requiresOpenaiAuth: z.boolean().catch(false),
});
const skills = z.object({
  data: z.array(
    z.object({
      skills: z.array(
        z.object({
          name: z.string(),
          description: z.string().catch(""),
          shortDescription: optionalText,
          path: z.string(),
          enabled: z.boolean().catch(false),
        }),
      ),
    }),
  ),
});
const threads = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: optionalText,
      preview: optionalText,
      updatedAt: z.number().catch(0),
    }),
  ),
});
const history = z.object({ data: z.array(z.object({ items: itemSchema.array() })) });
const startedTurn = z.object({ turn: z.object({ id: z.string() }) });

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
            .request("account/read", {}, PROBE_TIMEOUT_MS, accountInfo)
            .pipe(
              Effect.mapError((error): Error | RoutingFailed =>
                error.message === "workspace routing discovery failed"
                  ? new RoutingFailed()
                  : error,
              ),
              Effect.retry({ times: 1, while: (error) => error instanceof RoutingFailed }),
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
      return Effect.runPromise(
        probe.pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              const message = error instanceof Error ? error.message : String(error);
              const missing = error instanceof CodexSpawnError;
              if (
                message.startsWith(
                  "Your access token could not be refreshed because your refresh token was revoked.",
                )
              )
                return {
                  ...base,
                  installed: true,
                  version: null,
                  status: "error" as const,
                  auth: { status: "unauthenticated" as const },
                  message: "Codex CLI is not authenticated. Run `codex login` and try again.",
                };
              return {
                ...base,
                installed: !missing,
                version: null,
                status: "error" as const,
                auth: { status: "unknown" as const },
                message: missing
                  ? `${message}. Install it with \`npm i -g @openai/codex\` or set the binary path.`
                  : `Codex app-server probe failed: ${message}`,
              };
            }),
          ),
        ),
        { signal: activity.signal },
      );
    },

    sendTurn(turn: SendTurnInput, settings: CodexSettings, emit: Emit) {
      const { requestId } = turn;
      const cancelled = Deferred.makeUnsafe<void>();
      starting.set(requestId, cancelled);
      const send = Effect.scoped(
        Effect.gen(function* () {
          const attached = turn.attachments ?? [];
          const images = yield* Effect.forEach(
            attached.filter((a) => a.kind === "image"),
            (image) =>
              attempt(() => dataUrl(image)).pipe(Effect.map((url) => ({ type: "image", url }))),
            { concurrency: "unbounded" },
          );
          const opened = yield* Effect.result(openSession(sessions, settings, turn.sessionId));
          if (opened._tag === "Failure") {
            const error = opened.failure;
            logger.info("agent", "codex session failed", {
              error: String(error),
            });
            const message =
              error instanceof CodexSpawnError
                ? "not_installed"
                : `agent_error: ${String(error instanceof Error ? error.message : error)}`;
            return emit({ requestId, type: "error", message });
          }
          const session = opened.success;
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
              startedTurn,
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
      return Effect.runPromise(
        Effect.raceFirst(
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
        ),
        { signal: activity.signal },
      );
    },

    steer(requestId, input) {
      return Effect.runPromise(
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
        { signal: activity.signal },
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
      return Effect.runPromise(
        evaluate(() => {
          const session = turnsByRequest.get(requestId);
          const turn = session?.turn;
          const request = turn?.approvals.get(approvalId);
          if (!session || !turn || !request) return;
          turn.approvals.delete(approvalId);
          session.server.respond(request.id, approvalResponse(request, decision));
          turn.emit({ requestId, type: "approvalResolved", approvalId });
        }),
      );
    },

    listSkills(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const cwd = yield* attempt(() => agentWorkspace());
          const response = yield* utility.use(settings, (server) =>
            server.request("skills/list", { cwds: [cwd] }, PROBE_TIMEOUT_MS, skills),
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
        { signal: activity.signal },
      );
    },

    listSessions(settings, limit) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const cwd = yield* attempt(() => agentWorkspace());
          const response = yield* utility.use(settings, (server) =>
            server.request(
              "thread/list",
              { cwd, limit, sortKey: "updated_at", useStateDbOnly: true },
              PROBE_TIMEOUT_MS,
              threads,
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
        { signal: activity.signal },
      );
    },

    readSession(settings, sessionId) {
      return Effect.runPromise(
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
              history,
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
        { signal: activity.signal },
      );
    },

    readFile: (_settings, _sessionId, href) =>
      Effect.runPromise(
        attempt(() => readAgentFile(href)),
        { signal: activity.signal },
      ),

    deleteSession(settings, sessionId) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const live = sessions.get(sessionId);
          if (live) stopSession(sessions, live);
          yield* utility.use(settings, (server) =>
            server.request("thread/archive", { threadId: sessionId }, PROBE_TIMEOUT_MS),
          );
        }),
        { signal: activity.signal },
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
