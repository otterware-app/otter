import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { serverFor, utilityServer } from "./servers.ts";
import { CodexSpawnError } from "./codex-app-server.ts";
import { agentActivity, attempt, codexStep, dataUrl, TextStream } from "@otter/core/extension-kit";
import {
  agentWorkspace,
  logger,
  readAgentFile,
  withAttachmentPaths,
} from "@otter/otter-desktop/extension-kit";
import type {
  AgentType,
  ChatProvider,
  ChatSession,
  ChatSessionMessage,
  Emit,
  ProviderModel,
  SendTurnInput,
  Skill,
} from "@otter/core/extension-kit";
import { CODEX_DEFAULTS, type CodexSettings } from "./settings.ts";
import { type Sessions, type Session, type ActiveTurn } from "./session.ts";
import { PROBE_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "./timeouts.ts";
import { listModels, planLabel, turnOptions } from "./models.ts";
import { openSession, armIdle, stopSession } from "./sessions.ts";
import { turnPolicy, settleApprovals, approvalResponse } from "./permissions.ts";
import { type Item, userText, toolOutput } from "./messages.ts";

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
const routingFailed = (error: unknown) =>
  error instanceof Error && error.message === "workspace routing discovery failed";

/** One Codex agent: its own app-servers, as it may run another binary or account (`homePath`). */
export function createCodex(): ChatProvider<CodexSettings> {
  const activity = agentActivity();
  const sessions: Sessions = new Map();
  const turnsByRequest = new Map<string, Session>();
  const utility = utilityServer();
  let knownModels: ProviderModel[] = [];

  const provider: ChatProvider<CodexSettings> = {
    async checkStatus(settings) {
      const base = {
        models: [] as ProviderModel[],
        model: settings.model || null,
        sessions: true,
      };
      try {
        const probe = Effect.scoped(
          Effect.gen(function* () {
            const server = yield* serverFor(settings);
            return yield* attempt(async () => {
              const readAccount = () =>
                server.request<{
                  account: {
                    type: string;
                    email?: string | null;
                    planType?: string;
                  } | null;
                  requiresOpenaiAuth: boolean;
                }>("account/read", {}, PROBE_TIMEOUT_MS);
              let account: Awaited<ReturnType<typeof readAccount>>;
              try {
                account = await readAccount().catch((error: unknown) => {
                  if (routingFailed(error)) return readAccount();
                  throw error;
                });
              } catch (error) {
                if (!routingFailed(error)) throw error;
                return {
                  ...base,
                  installed: true,
                  version: server.version,
                  status: "warning" as const,
                  auth: { status: "unknown" as const },
                  message:
                    "Codex couldn't reach ChatGPT to check your account. Check your connection.",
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
              const models = await listModels(server);
              knownModels = models;
              const acct = account.account;
              const fallbackModel =
                models.find((m) => m.isDefault)?.slug ?? models[0]?.slug ?? null;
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
            });
          }),
        ).pipe(
          Effect.timeoutOrElse({
            duration: PROBE_TIMEOUT_MS,
            orElse: () => Effect.fail(new Error("Timed out while checking Codex.")),
          }),
        );
        return await Effect.runPromise(probe, { signal: activity.signal });
      } catch (error) {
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
            status: "error",
            auth: { status: "unauthenticated" },
            message: "Codex CLI is not authenticated. Run `codex login` and try again.",
          };
        return {
          ...base,
          installed: !missing,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: missing
            ? `${message}. Install it with \`npm i -g @openai/codex\` or set the binary path.`
            : `Codex app-server probe failed: ${message}`,
        };
      }
    },

    async sendTurn(turn: SendTurnInput, settings: CodexSettings, emit: Emit) {
      const { requestId } = turn;
      const attached = turn.attachments ?? [];
      const images = await Promise.all(
        attached
          .filter((a) => a.kind === "image")
          .map(async (image) => ({ type: "image", url: await dataUrl(image) })),
      );
      let session: Session;
      try {
        session = await openSession(sessions, settings, turn.sessionId, activity.signal);
        activity.signal.throwIfAborted();
      } catch (error) {
        logger.info("agent", "codex session failed", {
          error: String(error),
        });
        const message =
          error instanceof CodexSpawnError
            ? "not_installed"
            : `agent_error: ${String(error instanceof Error ? error.message : error)}`;
        return emit({ requestId, type: "error", message });
      }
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
          Deferred.doneUnsafe(finished, Effect.void);
        },
      };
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
      try {
        const started = await session.server.request<{ turn: { id: string } }>(
          "turn/start",
          {
            threadId: session.threadId,
            input,
            ...(settings.model ? { model: settings.model } : {}),
            ...turnOptions(settings, knownModels),
            ...turnPolicy(settings),
          },
          REQUEST_TIMEOUT_MS,
        );
        const active = session.turn as ActiveTurn | null;
        if (active?.requestId === requestId) {
          active.turnId ??= started.turn.id;
          if (active.cancelRequested) provider.cancel(requestId);
        }
        await Effect.runPromise(Deferred.await(finished));
      } catch (error) {
        if (Deferred.isDoneUnsafe(finished)) return;
        emit({
          requestId,
          type: "error",
          message: `agent_error: ${String(error instanceof Error ? error.message : error)}`,
        });
      } finally {
        turnsByRequest.delete(requestId);
        if (session.turn?.requestId === requestId) session.turn = null;
        armIdle(sessions, session);
      }
    },

    async steer(requestId, input) {
      const session = turnsByRequest.get(requestId);
      const turn = session?.turn;
      if (!session || !turn?.turnId || turn.requestId !== requestId) return false;
      try {
        await session.server.request(
          "turn/steer",
          {
            threadId: session.threadId,
            expectedTurnId: turn.turnId,
            input: [{ type: "text", text: input, text_elements: [] }],
          },
          REQUEST_TIMEOUT_MS,
        );
        return true;
      } catch (error) {
        logger.info("agent", "codex steer failed", { error: String(error) });
        return false;
      }
    },

    cancel(requestId) {
      const session = turnsByRequest.get(requestId);
      const turn = session?.turn;
      if (!session || !turn || turn.requestId !== requestId) return;
      if (!turn.turnId) {
        turn.cancelRequested = true;
        return;
      }
      // An open approval blocks Codex's loop: settle it before interrupting.
      settleApprovals(session, turn, "cancel");
      session.tools.cancelApprovals();
      void session.server
        .request(
          "turn/interrupt",
          { threadId: session.threadId, turnId: turn.turnId },
          REQUEST_TIMEOUT_MS,
        )
        .catch((error: unknown) => {
          logger.info("agent", "codex interrupt failed", {
            error: String(error),
          });
          session.server.kill();
        });
    },

    async respondApproval(requestId, approvalId, decision) {
      const session = turnsByRequest.get(requestId);
      const turn = session?.turn;
      const request = turn?.approvals.get(approvalId);
      if (!session || !turn || !request) return;
      turn.approvals.delete(approvalId);
      session.server.respond(request.id, approvalResponse(request, decision));
      turn.emit({ requestId, type: "approvalResolved", approvalId });
    },

    async listSkills(settings): Promise<Skill[]> {
      try {
        const cwd = await agentWorkspace();
        const response = await utility.use(settings, (server) =>
          server.request<{
            data: {
              skills: {
                name: string;
                description: string;
                shortDescription?: string;
                path: string;
                enabled: boolean;
              }[];
            }[];
          }>("skills/list", { cwds: [cwd] }, PROBE_TIMEOUT_MS),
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
      } catch (error) {
        logger.info("agent", "codex skills failed", { error: String(error) });
        return [];
      }
    },

    async listSessions(settings, limit): Promise<ChatSession[]> {
      const cwd = await agentWorkspace();
      const response = await utility.use(settings, (server) =>
        server.request<{
          data: {
            id: string;
            name?: string | null;
            preview?: string;
            updatedAt?: number;
            source?: string;
          }[];
        }>(
          "thread/list",
          { cwd, limit, sortKey: "updated_at", useStateDbOnly: true },
          PROBE_TIMEOUT_MS,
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
    },

    async readSession(settings, sessionId): Promise<ChatSessionMessage[]> {
      const response = await utility.use(settings, (server) =>
        server.request<{ data: { items: Item[] }[] }>(
          "thread/turns/list",
          {
            threadId: sessionId,
            itemsView: "full",
            sortDirection: "asc",
            limit: 100,
          },
          PROBE_TIMEOUT_MS,
        ),
      );
      const messages: ChatSessionMessage[] = [];
      for (const turn of response.data) {
        for (const item of turn.items) {
          const step = codexStep(item);
          if (item.type === "userMessage") messages.push({ role: "user", text: userText(item) });
          else if (item.type === "agentMessage")
            messages.push({ role: "assistant", text: String(item.text ?? "") });
          else if (step) {
            messages.push({ role: "assistant", text: "", toolCalls: [step] });
            messages.push({ role: "tool", text: toolOutput(item) });
          }
        }
      }
      return messages;
    },

    readFile: (_settings, _sessionId, href) => readAgentFile(href),

    async deleteSession(settings, sessionId) {
      const live = sessions.get(sessionId);
      if (live) stopSession(sessions, live);
      await utility.use(settings, (server) =>
        server.request("thread/archive", { threadId: sessionId }, PROBE_TIMEOUT_MS),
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
export { DEFAULT_SERVICE_TIER } from "./models.ts";
