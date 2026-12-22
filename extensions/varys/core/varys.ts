/**
 * varys, through its SDK (@generalpursuit/varys) with this device's app grant, which works as
 * you. Each Otter chat is a varys thread and each turn a message of yours into it, sent with
 * Otter's request id as varys's and followed to its end over Live. Runs belong to varys, not
 * the app: a turn the app quit during is picked up again (`resume`).
 */

import * as Effect from "effect/Effect";
import type { CheckedStatus } from "@otter/contracts/agent-provider";
import type { Varys } from "@generalpursuit/varys";
import {
  attempt,
  evaluate,
  agentActivity,
  getOtterUser,
  logger,
  readAttachment,
  UserError,
  type AgentContext,
  type AgentType,
  type ChatAttachment,
  type ChatProvider,
  type Emit,
  type SendTurnInput,
} from "@otter/core/extension-kit";

import { TOKEN, answered, failed, varysConnection } from "./client.ts";
import {
  AGENT_RUN,
  DELIVERED,
  agentRunTurn,
  deliveredNow,
  deliveredReply,
  newDeliveries,
  resumeAgentRun,
  stopWatching,
  watchDeliveries,
} from "./deliveries.ts";
import { sameChoice, varysModels } from "./models.ts";
import { revokeGrant } from "./relay.ts";
import { varysSchedules } from "./schedules.ts";
import { VARYS_DEFAULTS, type VarysSettings } from "./settings.ts";
import { DETACHED, followTurn, messagesOf, newTurn, newTurns } from "./turns.ts";

/** What Otter needs its grant to do: chats, and what they ask of you. */
const SCOPES = ["threads:read", "threads:write", "inbox"];

/** How far back a chat opened from varys's threads reads. */
const READ_ITEMS = 500;

const upload = Effect.fnUntraced(function* (
  varys: Varys,
  threadId: string,
  draft: boolean,
  attachments: readonly ChatAttachment[],
) {
  const ids: string[] = [];
  for (const attachment of attachments) {
    const bytes = yield* attempt(() => readAttachment(attachment));
    const file = yield* evaluate(() => new Blob([bytes.slice()], { type: attachment.mime }));
    const uploaded = yield* answered(() =>
      varys.threads.upload(threadId, file, { name: attachment.name, draft }),
    );
    ids.push(uploaded.attachmentId);
  }
  return ids;
});

/** A thread's items, the older ones too, up to `READ_ITEMS`. */
const threadItems = Effect.fnUntraced(function* (varys: Varys, threadId: string) {
  const { conversation } = yield* answered(() => varys.threads.read(threadId));
  const pages = [conversation.items];
  let count = conversation.items.length;
  let earlier = conversation.earlier;
  while (earlier && count < READ_ITEMS) {
    const before = pages[0][0]?.id;
    if (!before) break;
    const page = yield* answered(() => varys.threads.older(threadId, { before, limit: 100 }));
    if (page.items.length === 0) break;
    pages.unshift(page.items);
    count += page.items.length;
    earlier = page.earlier;
  }
  return pages.flat();
});

/** A message picks a skill by naming it, as varys reads it. */
const withSkill = ({ input, skill }: SendTurnInput) =>
  skill ? `Use the skill \`${skill.name}\`.${input ? `\n\n${input}` : ""}` : input;

const emitTitle = Effect.fnUntraced(function* (
  varys: Varys,
  threadId: string,
  requestId: string,
  emit: Emit,
) {
  const view = yield* attempt(() => varys.threads.read(threadId));
  if (view.isOk()) emit({ requestId, type: "title", title: view.value.title });
});

export type VarysProvider = ChatProvider<VarysSettings> & {
  /** The client for this device's grant; null while it isn't paired. */
  client(settings: VarysSettings): Effect.Effect<Varys | null, Error>;
  reset(settings: VarysSettings): void;
};

export const varysAgent = {
  kind: "varys",
  displayName: "varys",
  defaults: VARYS_DEFAULTS,
  fields: { enabled: "boolean", model: "string", reasoningEffort: "string", serviceTier: "string" },
  // A model the owner's logins can't use now falls back to varys's default.
  strictModels: true,
  // Each device pairs on its own, with a grant of its own.
  deviceFields: ["address", "agentId", "installation", "relayChannel"],
  restartFields: ["address", "agentId", "installation"],
  secrets: [TOKEN],
  deviceSecrets: [TOKEN],
  create: createVarys,
} satisfies AgentType<VarysSettings>;

export function createVarys(agent: AgentContext): VarysProvider {
  const connection = varysConnection(agent);
  const activity = agentActivity();
  const catalog = varysModels();
  const turns = newTurns();
  const deliveries = newDeliveries(turns);
  const turnOf = (requestId: string) =>
    turns.following.get(requestId)?.turn ?? agentRunTurn(deliveries, requestId);

  function detach() {
    for (const { turn, end } of turns.following.values())
      end({ requestId: turn.requestId, type: "error", message: DETACHED });
    stopWatching(deliveries);
    catalog.forget();
  }

  const provider: VarysProvider = {
    client: connection.client,

    reset(settings) {
      detach();
      connection.reset(settings);
    },

    settingsView(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          return {
            paired: (yield* attempt(() => agent.secrets.get(TOKEN))).length > 0,
            relay: settings.relayChannel ? "on" : getOtterUser() ? "off" : "signedOut",
          };
        }),
      );
    },

    checkStatus(settings) {
      return Effect.runPromise(
        Effect.gen(function* (): Effect.fn.Return<CheckedStatus, Error> {
          const base = {
            version: null,
            models: [{ slug: "", name: "varys", isDefault: true }],
            model: null,
            sessions: true,
          };
          const varys = yield* connection.client(settings).pipe(Effect.orElseSucceed(() => null));
          if (!varys)
            return {
              ...base,
              installed: false,
              status: "warning",
              auth: { status: "unknown" },
              message: "Pair with an app code from varys to connect.",
            };
          const me = yield* attempt(() => varys.me());
          if (me.isErr())
            return {
              ...base,
              installed: true,
              status: "error",
              auth: { status: me.error.code === "signed_out" ? "unauthenticated" : "unknown" },
              message: me.error.message,
            };
          const host = yield* evaluate(() => new URL(settings.address).host);
          const missing = SCOPES.filter(
            (scope) => !me.value.scopes.some((granted) => granted === scope),
          );
          if (me.value.actsAs !== "client" || missing.length > 0)
            return {
              ...base,
              installed: true,
              status: "warning",
              auth: { status: "authenticated", label: me.value.name },
              message: `${host}: this app code doesn't work as you with chats and approvals. Make one with the Chat client preset, and pair again.`,
            };
          const listed = yield* catalog.list(varys);
          const models = listed.models && listed.models.length > 0 ? listed.models : base.models;
          return {
            ...base,
            installed: true,
            status: "ready",
            auth: { status: "authenticated", label: me.value.name },
            models,
            message:
              "refused" in listed && listed.refused === "FORBIDDEN"
                ? `${host} · Pair again to pick varys's models here.`
                : host,
          };
        }),
      );
    },

    sendTurn(turn, settings, emit) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const { requestId } = turn;
          const varys = yield* connection.client(settings).pipe(Effect.orElseSucceed(() => null));
          if (!varys) return emit({ requestId, type: "error", message: "not_configured" });
          const first = !turn.sessionId;
          const threadId = turn.sessionId ?? crypto.randomUUID();
          const sent = yield* Effect.gen(function* () {
            const [attachments, choice] = yield* Effect.all(
              [
                upload(varys, threadId, first, turn.attachments ?? []),
                catalog.choiceOf(varys, settings),
              ],
              { concurrency: 2 },
            );
            const message = {
              requestId,
              text: withSkill(turn),
              ...(attachments.length > 0 && { attachments }),
            };
            if (!first && choice) {
              const { model } = yield* answered(() => varys.threads.read(threadId));
              if (!sameChoice(model, choice))
                yield* answered(() => varys.threads.setModel(threadId, choice));
            }
            return first
              ? yield* attempt(() =>
                  varys.threads.start({
                    id: threadId,
                    ...message,
                    ...(choice && { model: choice }),
                  }),
                )
              : yield* attempt(() => varys.threads.send(threadId, message));
          }).pipe(
            Effect.catch((error) =>
              error instanceof UserError
                ? Effect.fail(error)
                : Effect.sync(() => {
                    emit({ requestId, type: "error", message: failed(error) });
                    return null;
                  }),
            ),
          );
          if (!sent) return;
          if (sent.isErr()) {
            logger.info("agent", "varys message not taken", { requestId, code: sent.error.code });
            return emit({ requestId, type: "error", message: failed(sent.error) });
          }
          if (first) emit({ requestId, type: "session", sessionId: threadId });
          yield* followTurn(newTurn(turns, requestId, threadId, varys, emit));
          if (first) yield* emitTitle(varys, threadId, requestId, emit);
        }),
      );
    },

    /**
     * A turn this device lost: what's asked again where it still follows it, else followed again
     * from its start (the run so far, then the rest). A run the agent started, or what it wrote
     * while no run was followed, shows as its chat follows it.
     */
    resume({ requestId, sessionId }, settings, emit) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const current = turns.following.get(requestId);
          if (current) {
            for (const { requestId: owner, ask } of turns.asks.values()) {
              if (owner !== requestId) continue;
              emit(
                "approval" in ask
                  ? { requestId, type: "approval", approval: ask.approval }
                  : { requestId, type: "question", question: ask.question },
              );
            }
            return;
          }
          const varys = yield* connection.client(settings).pipe(Effect.orElseSucceed(() => null));
          if (!varys) return emit({ requestId, type: "error", message: DETACHED });
          const detached = () => {
            logger.info("agent", "varys resume failed", { requestId });
            emit({ requestId, type: "error", message: DETACHED });
          };
          if (requestId.startsWith(AGENT_RUN))
            return yield* resumeAgentRun(deliveries, varys, requestId, sessionId, emit).pipe(
              Effect.orElseSucceed(detached),
            );
          if (requestId.startsWith(DELIVERED)) {
            const messages = yield* deliveredReply(varys, requestId).pipe(
              Effect.orElseSucceed(() => null),
            );
            if (!messages) return detached();
            emit({ requestId, type: "transcript", messages });
            return emit({ requestId, type: "done", responseId: null });
          }
          const missing = yield* answered(() => varys.receipt(requestId)).pipe(
            Effect.as(undefined),
            Effect.catchTag("VarysRefused", ({ code }) =>
              Effect.succeed(code === "RECEIPT_NOT_FOUND" ? "not_received" : DETACHED),
            ),
            Effect.orElseSucceed(() => DETACHED),
          );
          if (missing) return emit({ requestId, type: "error", message: missing });
          if (turns.following.has(requestId)) return;
          logger.info("agent", "varys resume", { requestId });
          emit({ requestId, type: "transcript", messages: [] });
          yield* followTurn(newTurn(turns, requestId, sessionId, varys, emit));
        }),
      );
    },

    watch(settings, sessions, started, read) {
      activity.run(
        connection.client(settings).pipe(
          Effect.flatMap((varys) =>
            varys
              ? watchDeliveries(deliveries, varys, settings, sessions, started, read)
              : Effect.void,
          ),
          Effect.orElseSucceed(() => logger.info("agent", "varys watch failed")),
        ),
      );
    },

    delivered(_settings, sessionKey) {
      deliveredNow(deliveries, sessionKey);
    },

    cancel(requestId) {
      const turn = turnOf(requestId);
      if (!turn) return;
      // The chat stops at once; varys stops the run, or its wait for your answer.
      turns.following.get(requestId)?.end({ requestId, type: "error", message: "cancelled" });
      activity.run(
        attempt(() => turn.varys.threads.stop(turn.threadId)).pipe(
          Effect.map((stopped) => {
            if (stopped.isErr())
              logger.info("agent", "varys didn't stop", { requestId, code: stopped.error.code });
          }),
          Effect.ignore,
        ),
      );
    },

    /** Joins the run after its current step. */
    steer(requestId, input) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const turn = turnOf(requestId);
          if (!turn) return false;
          return (yield* attempt(() =>
            turn.varys.threads.steer(turn.threadId, { text: input }),
          )).isOk();
        }),
      );
    },

    respondApproval(requestId, approvalId, decision) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const turn = turnOf(requestId);
          if (!turn || turns.asks.get(approvalId)?.requestId !== requestId) return;
          yield* answered(() =>
            turn.varys.inbox.decide(approvalId, {
              approve: decision !== "deny",
              ...(decision === "session" && { inThread: true }),
            }),
          ).pipe(
            Effect.catchTag("VarysRefused", (error) =>
              error.code === "INBOX_ITEM_CLOSED" ? Effect.void : Effect.fail(error),
            ),
          );
          turns.asks.delete(approvalId);
          turn.emit({ requestId, type: "approvalResolved", approvalId });
        }),
      );
    },

    /** Skipped, a question stays in varys's inbox, to answer there. */
    answerQuestion(requestId, questionId, answers) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const turn = turnOf(requestId);
          if (!turn || turns.asks.get(questionId)?.requestId !== requestId) return;
          const text = answers?.[questionId]?.join(", ").trim();
          if (text) {
            yield* answered(() => turn.varys.inbox.answer(questionId, text)).pipe(
              Effect.catchTag("VarysRefused", (error) =>
                error.code === "INBOX_ITEM_CLOSED" ? Effect.void : Effect.fail(error),
              ),
            );
          }
          turns.asks.delete(questionId);
          turn.emit({ requestId, type: "questionResolved", questionId });
        }),
      );
    },

    listSkills(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const varys = yield* connection.client(settings).pipe(Effect.orElseSucceed(() => null));
          if (!varys) return [];
          const skills = yield* attempt(() => varys.skills.list());
          if (skills.isErr()) {
            logger.info("agent", "varys skills unavailable", { code: skills.error.code });
            return [];
          }
          return skills.value.map(({ name, description }) => ({
            name,
            description,
            category: null,
          }));
        }),
      );
    },

    listSessions(settings, limit) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const varys = yield* connection.client(settings);
          if (!varys) return [];
          const { threads } = yield* answered(() => varys.threads.list());
          return threads.slice(0, limit).map((thread) => ({
            id: thread.id,
            title: thread.title,
            // A routine's threads say so, as its chats on Scheduled do.
            source: thread.routine ? `Scheduled · ${thread.routine.title}` : "varys",
            lastActive: Date.parse(thread.updatedAt),
            // varys doesn't count a thread's messages: one with none has no preview.
            messageCount: thread.preview ? 1 : 0,
            preview: thread.preview?.text ?? null,
          }));
        }),
      );
    },

    readSession(settings, sessionId) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const varys = yield* connection.client(settings);
          if (!varys) return yield* Effect.fail(new Error("Connect varys in Settings first."));
          return messagesOf(yield* threadItems(varys, sessionId));
        }),
      );
    },

    /** A name you give the chat is the thread's in varys too; asked again, varys's own name for it. */
    retitle(settings, sessionId, name) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const varys = yield* connection.client(settings);
          if (!varys) return yield* Effect.fail(new Error("Connect varys in Settings first."));
          if ("title" in name) {
            yield* answered(() => varys.threads.rename(sessionId, name.title));
            return name.title;
          }
          return (yield* answered(() => varys.threads.read(sessionId))).title;
        }),
      );
    },

    // Deleting a thread is for your own devices in varys: the chat goes, the thread stays.
    deleteSession() {
      return Effect.runPromise(Effect.void);
    },

    schedules: varysSchedules(agent.id, connection),

    remove(settings) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const owner = getOtterUser();
          const version = connection.version;
          const current = () => owner === getOtterUser() && version === connection.version;
          yield* revokeGrant(
            current,
            yield* connection.client(settings).pipe(Effect.orElseSucceed(() => null)),
            settings,
          );
        }),
      );
    },

    shutdown() {
      detach();
      activity.close();
      connection.close();
    },
  };
  return provider;
}
