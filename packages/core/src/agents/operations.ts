import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { supervised } from "../runtime/background.ts";
import { attempt, evaluate, type Operations } from "../runtime/effects.ts";
import type { AgentOperations } from "@otter/contracts/agent-operations";
import type { ResultsTo, ScheduledTaskInput } from "@otter/contracts/scheduled";
import { ATTACHMENTS_DIR, stageAttachment, stagedAttachmentUri } from "./attachments.ts";
import * as providers from "./providers.ts";
import * as turns from "./turns.ts";
import * as conversations from "./sessions.ts";
import { makeNotifications } from "./notifications.ts";
import * as scheduling from "./scheduling.ts";
import { agentChannels, deleteAgentChannel, makeAgentChannel } from "./channels.ts";
import { realtime } from "../identity/realtime.ts";
import type { AgentId, ApprovalDecision, ChatAttachment } from "./types.ts";
import { setTurnChat } from "./turn-chats.ts";

type Params = Record<string, unknown> | undefined;

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The agent a call is for (`provider`: chats name their agent so), by its id. */
function providerOf(p: Params): AgentId {
  const id = str(p?.provider);
  if (!id) throw new Error("Choose an agent.");
  return id;
}

function sessionIdOf(p: Params): string {
  const sessionId = str(p?.sessionId);
  if (!sessionId) throw new Error("A session id is required.");
  return sessionId;
}

const MAX_ATTACHMENTS = 10;

function attachmentsOf(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Params[])
    .filter(
      (a): a is Params & ChatAttachment =>
        typeof a?.path === "string" &&
        a.path.startsWith(`${ATTACHMENTS_DIR}/`) &&
        !a.path.includes("..") &&
        typeof a.name === "string" &&
        typeof a.mime === "string" &&
        (a.kind === "image" || a.kind === "file"),
    )
    .slice(0, MAX_ATTACHMENTS)
    .map((a) => ({
      id: str(a.id),
      name: a.name,
      mime: a.mime,
      size: Number(a.size) || 0,
      path: a.path,
      kind: a.kind,
    }));
}

function taskIdOf(p: Params): string {
  const id = str(p?.id);
  if (!id) throw new Error("A task id is required.");
  return id;
}

const MAX_TASK_NAME = 200;
const MAX_TASK_PROMPT = 5000;

function resultsToOf(raw: unknown): ResultsTo {
  const r = raw as Params;
  if (r?.kind === "new-chat" || r?.kind === "off") return { kind: r.kind };
  if (r?.kind === "channel") {
    const channel = str(r.channel);
    const to = str(r.to);
    if (!channel) throw new Error("Choose where its results go.");
    if (!to) throw new Error("Say who on it gets the results.");
    const accountId = str(r.accountId);
    return { kind: "channel", channel, to, ...(accountId ? { accountId } : {}) };
  }
  if (r?.kind === "webhook") {
    const url = str(r.url);
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url))
      throw new Error("A webhook needs an http(s) address.");
    return { kind: "webhook", url };
  }
  throw new Error("Choose where its results go.");
}

/** A task as the app sends it; an edit may keep a schedule the app wouldn't let you pick. */
export function scheduledTaskInputOf(raw: unknown, editing = false): ScheduledTaskInput {
  const p = raw as Params;
  const name = str(p?.name);
  if (!name) throw new Error("Give the task a name.");
  if (name.length > MAX_TASK_NAME) throw new Error("That name is too long.");
  const prompt = typeof p?.prompt === "string" ? p.prompt.trim() : undefined;
  if (prompt !== undefined && !prompt) throw new Error("Say what the agent should do.");
  if (prompt && prompt.length > MAX_TASK_PROMPT) throw new Error("That's too long for a task.");
  const s = p?.schedule as Params;
  let schedule: ScheduledTaskInput["schedule"];
  if (s?.kind === "cron" && str(s.expr)) {
    if (str(s.expr).split(/\s+/).length < 5) throw new Error("That cron expression is incomplete.");
    schedule = { kind: "cron", expr: str(s.expr), ...(str(s.tz) ? { tz: str(s.tz) } : {}) };
  } else if (s?.kind === "every" && Number(s.everyMs) >= (editing ? 1000 : 60_000)) {
    schedule = { kind: "every", everyMs: Math.round(Number(s.everyMs)) };
  } else if (s?.kind === "at" && !Number.isNaN(Date.parse(str(s.at)))) {
    if (!editing && Date.parse(str(s.at)) <= Date.now())
      throw new Error("Pick a time in the future.");
    schedule = { kind: "at", at: new Date(str(s.at)).toISOString() };
  } else throw new Error("Choose when it runs.");
  return {
    name,
    ...(prompt !== undefined ? { prompt } : {}),
    schedule,
    ...(str(p?.agent) ? { agent: str(p?.agent) } : {}),
    ...(p?.resultsTo !== undefined ? { resultsTo: resultsToOf(p.resultsTo) } : {}),
    ...(p?.model === null || str(p?.model) ? { model: str(p?.model) || null } : {}),
    ...(str(p?.revision) ? { revision: str(p?.revision) } : {}),
  };
}

export const agentOperations = Effect.gen(function* () {
  const notifications = yield* makeNotifications;
  const running = yield* turns.makeTurns;
  const run = yield* FiberSet.makeRuntime();
  const operations: Operations<AgentOperations> = {
    providers: () => attempt(() => providers.providersState()),

    refreshProviders: (p) =>
      evaluate(() => {
        run(
          supervised(
            "Agents.refresh",
            providers.refreshProviders(p?.provider ? [providerOf(p)] : undefined),
          ),
        );
        return { ok: true };
      }),

    updateSettings: (params) =>
      attempt(() => providers.updateProviderSettings((params ?? {}) as Record<string, unknown>)),

    add: (params) =>
      Effect.gen(function* () {
        const kind = str(params?.kind);
        if (!kind) return yield* Effect.fail(new Error("Choose a kind of agent."));
        return yield* attempt(() => providers.addAgent(kind));
      }),

    remove: (params) => attempt(() => providers.removeAgent(providerOf(params))),

    send: (p) =>
      Effect.gen(function* () {
        const requestId = str(p?.requestId);
        const input = typeof p?.input === "string" ? p.input : "";
        const skill = p?.skill as Params;
        const skillName = str(skill?.name);
        const attachments = attachmentsOf(p?.attachments);
        if (!requestId || (!input.trim() && !skillName && attachments.length === 0))
          return yield* Effect.fail(new Error("Nothing to send."));
        const chatId = str(p?.chatId);
        if (chatId) setTurnChat(requestId, chatId);
        yield* attempt(() =>
          running.sendTurn(providerOf(p), {
            requestId,
            input,
            sessionId: str(p?.sessionId) || undefined,
            title: str(p?.title) || undefined,
            previousResponseId: str(p?.previousResponseId) || undefined,
            skill: skillName ? { name: skillName, path: str(skill?.path) || undefined } : undefined,
            attachments,
          }),
        );
        return { ok: true };
      }),

    resume: (p) =>
      Effect.gen(function* () {
        const requestId = str(p?.requestId);
        if (!requestId) return yield* Effect.fail(new Error("A request id is required."));
        const chatId = str(p?.chatId);
        if (chatId) setTurnChat(requestId, chatId);
        return {
          resumed: yield* attempt(() =>
            running.resumeTurn(providerOf(p), { requestId, sessionId: sessionIdOf(p) }),
          ),
        };
      }),

    watch: (p) =>
      Effect.gen(function* () {
        const sessions = (Array.isArray(p?.sessions) ? (p.sessions as Params[]) : [])
          .map((s) => ({
            id: str(s?.id),
            since: Number(s?.since) || 0,
            ...(typeof s?.cursor === "string" && s.cursor && { cursor: s.cursor }),
          }))
          .filter((s) => s.id);
        yield* attempt(() => conversations.watchSessions(providerOf(p), sessions));
        return { ok: true };
      }),

    delivered: (p) =>
      Effect.gen(function* () {
        yield* attempt(() =>
          conversations.agentDelivered(str(p?.sessionKey) || undefined, str(p?.kind) || undefined),
        );
        return { ok: true };
      }),

    channels: () => attempt(() => agentChannels()),

    makeChannel: (params) =>
      Effect.gen(function* () {
        const label = str(params?.label);
        if (!label) return yield* Effect.fail(new Error("A label is required."));
        return yield* attempt(() => makeAgentChannel(label));
      }),

    deleteChannel: (params) =>
      Effect.gen(function* () {
        const id = str(params?.id);
        if (!id) return yield* Effect.fail(new Error("A channel is required."));
        yield* attempt(() => deleteAgentChannel(id));
        return { ok: true };
      }),

    notifyAsk: (p) =>
      Effect.gen(function* () {
        const key = str(p?.key);
        const title = str(p?.title);
        const rawKind = str(p?.kind);
        if (
          !key ||
          !title ||
          (rawKind !== "approval" &&
            rawKind !== "question" &&
            rawKind !== "message" &&
            rawKind !== "finished")
        ) {
          return yield* Effect.fail(new Error("A key, kind, and title are required."));
        }
        notifications.notifyAsk(providerOf(p), {
          key,
          kind: rawKind,
          title,
          body: str(p?.body) || undefined,
          chat: str(p?.chat) || undefined,
          session: str(p?.session) || undefined,
          chatTitle: str(p?.chatTitle) || undefined,
          taskName: str(p?.taskName) || undefined,
          options: Array.isArray(p?.options)
            ? p.options.filter((o): o is string => typeof o === "string" && o !== "")
            : undefined,
          persona: str(p?.persona) || undefined,
          mark: str(p?.mark) || undefined,
          viewing: p?.viewing === true,
          appFocused: p?.appFocused === true,
        });
        return { ok: true };
      }),

    dismissNotification: (p) =>
      evaluate(() => {
        notifications.dismissNotification({
          id: str(p?.id) || undefined,
          chat: str(p?.chat) || undefined,
        });
        return { ok: true };
      }),

    watching: (p) =>
      Effect.gen(function* () {
        const window = str(p?.window);
        if (!window) return yield* Effect.fail(new Error("A window is required."));
        realtime().setWatching(window, str(p?.session) || null);
        return { ok: true };
      }),

    presence: (p) =>
      Effect.gen(function* () {
        const window = str(p?.window);
        if (!window) return yield* Effect.fail(new Error("A window is required."));
        realtime().setWindowPresence(window, p?.active === true);
        return { ok: true };
      }),

    noteSent: (p) =>
      evaluate(() => {
        const session = str(p?.session);
        if (session) realtime().noteAgentSent(session);
        return { ok: true };
      }),

    noteResolved: (p) =>
      evaluate(() => {
        const session = str(p?.session);
        if (session) realtime().noteAgentResolved(session, str(p?.id) || undefined);
        return { ok: true };
      }),

    stageAttachments: (p) =>
      attempt(async () => {
        const items = Array.isArray(p?.items) ? (p.items as Params[]) : [];
        const staged: ChatAttachment[] = [];
        const errors: string[] = [];
        for (const item of items.slice(0, MAX_ATTACHMENTS)) {
          try {
            if (item?.bytes instanceof Uint8Array)
              staged.push(
                await stageAttachment(
                  str(item.name) || "Pasted image.png",
                  str(item.mime),
                  item.bytes,
                ),
              );
          } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
          }
        }
        return { attachments: staged, errors };
      }),

    stagedAttachmentUri: (p) =>
      Effect.gen(function* () {
        return { uri: yield* attempt(() => stagedAttachmentUri(str(p?.id), str(p?.name))) };
      }),

    respondApproval: (p) =>
      Effect.gen(function* () {
        const decision = p?.decision as ApprovalDecision;
        if (!["once", "session", "always", "deny"].includes(decision))
          return yield* Effect.fail(new Error("Unknown decision."));
        yield* attempt(() =>
          turns.respondApproval(providerOf(p), str(p?.requestId), str(p?.approvalId), decision),
        );
        return { ok: true };
      }),

    answerQuestion: (p) =>
      Effect.gen(function* () {
        const raw = p?.answers;
        const answers =
          raw && typeof raw === "object"
            ? Object.fromEntries(
                Object.entries(raw as Record<string, unknown>).map(([id, values]) => [
                  id,
                  Array.isArray(values)
                    ? values.filter((v): v is string => typeof v === "string")
                    : [],
                ]),
              )
            : null;
        yield* attempt(() =>
          turns.answerQuestion(providerOf(p), str(p?.requestId), str(p?.questionId), answers),
        );
        return { ok: true };
      }),

    steer: (p) =>
      Effect.gen(function* () {
        const input = typeof p?.input === "string" ? p.input : "";
        if (!input.trim()) return yield* Effect.fail(new Error("Nothing to send."));
        return {
          accepted: yield* attempt(() => turns.steerTurn(providerOf(p), str(p?.requestId), input)),
        };
      }),

    cancel: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => turns.cancelTurn(providerOf(p), str(p?.requestId)));
        return { ok: true };
      }),

    skills: (params) => attempt(() => conversations.listSkills(providerOf(params as Params))),

    sessions: (p) =>
      Effect.gen(function* () {
        const limit = typeof p?.limit === "number" && Number.isFinite(p.limit) ? p.limit : 40;
        return yield* attempt(() =>
          conversations.listSessions(providerOf(p), limit, p?.everywhere === true),
        );
      }),

    sessionMessages: (p) => attempt(() => conversations.readSession(providerOf(p), sessionIdOf(p))),

    readFile: (p) =>
      Effect.gen(function* () {
        const href = str(p?.href);
        if (!href) return yield* Effect.fail(new Error("A file link is required."));
        return yield* attempt(() => conversations.readFile(providerOf(p), str(p?.sessionId), href));
      }),

    fork: (p) =>
      Effect.gen(function* () {
        const before = p?.before as Params | undefined;
        const fromEnd = Number(before?.fromEnd);
        return yield* attempt(() =>
          conversations.forkSession(
            providerOf(p),
            sessionIdOf(p),
            before && {
              requestId: str(before.requestId) || undefined,
              fromEnd: Number.isInteger(fromEnd) && fromEnd >= 0 ? fromEnd : 0,
            },
          ),
        );
      }),

    retitle: (p) =>
      Effect.gen(function* () {
        const title = p && "title" in p ? str(p.title) : "";
        const message = p && "message" in p ? str(p.message) : "";
        if (!title && !message)
          return yield* Effect.fail(new Error("A title or a message is required."));
        return yield* attempt(() =>
          conversations.retitleSession(
            providerOf(p),
            sessionIdOf(p),
            title ? { title } : { message },
          ),
        );
      }),

    talkStart: (p) =>
      attempt(() => conversations.talkStart(providerOf(p), str(p?.sessionId) || undefined)),

    talkAudio: (p) =>
      Effect.gen(function* () {
        const audio = str(p?.audio);
        if (audio)
          yield* attempt(() => conversations.talkAudio(providerOf(p), str(p?.talkId), audio));
        return { ok: true };
      }),

    talkPlayed: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => conversations.talkPlayed(providerOf(p), str(p?.talkId), str(p?.mark)));
        return { ok: true };
      }),

    talkEnd: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => conversations.talkEnd(providerOf(p), str(p?.talkId)));
        return { ok: true };
      }),

    browserView: (p) =>
      Effect.gen(function* () {
        const size = (key: "width" | "height") =>
          Math.round(Math.min(Math.max(Number(p?.[key]) || 1280, 320), 2000));
        return yield* attempt(() =>
          conversations.browserView(providerOf(p), sessionIdOf(p), {
            width: size("width"),
            height: size("height"),
            except: str(p?.except) || undefined,
          }),
        );
      }),

    browserInput: (p) =>
      Effect.gen(function* () {
        const targetId = str(p?.targetId);
        if (!targetId) return yield* Effect.fail(new Error("A tab is required."));
        yield* attempt(() =>
          conversations.browserInput(providerOf(p), {
            targetId,
            profile: str(p?.profile) || undefined,
            take: typeof p?.take === "boolean" ? p.take : undefined,
            seq: typeof p?.seq === "number" ? p.seq : undefined,
            events: Array.isArray(p?.events) ? (p.events as Record<string, unknown>[]) : undefined,
          }),
        );
        return { ok: true };
      }),

    browserEvents: (p) =>
      Effect.gen(function* () {
        const targetId = str(p?.targetId);
        if (!targetId) return yield* Effect.fail(new Error("A tab is required."));
        return yield* attempt(() =>
          conversations.browserEvents(providerOf(p), {
            targetId,
            profile: str(p?.profile) || undefined,
            since: typeof p?.since === "number" ? p.since : undefined,
            run: str(p?.run) || undefined,
            waitMs: Math.min(Math.max(Number(p?.waitMs) || 0, 0), 25_000),
          }),
        );
      }),

    browserUpload: (p) =>
      Effect.gen(function* () {
        const targetId = str(p?.targetId);
        if (!targetId) return yield* Effect.fail(new Error("A tab is required."));
        const files = (Array.isArray(p?.files) ? p.files : []).flatMap((file) => {
          const f = file as Record<string, unknown> | null;
          return typeof f?.name === "string" && typeof f.data === "string"
            ? [{ name: f.name, data: f.data }]
            : [];
        });
        yield* attempt(() =>
          conversations.browserUpload(providerOf(p), {
            targetId,
            profile: str(p?.profile) || undefined,
            files,
          }),
        );
        return { ok: true };
      }),

    scheduled: () => scheduling.listScheduledTasks,

    saveScheduled: (p) =>
      Effect.gen(function* () {
        const id = yield* attempt(() =>
          scheduling.saveScheduledTask(
            providerOf(p),
            str(p?.id) || null,
            scheduledTaskInputOf(p?.task, Boolean(str(p?.id))),
          ),
        );
        return { id };
      }),

    setScheduledEnabled: (p) =>
      Effect.gen(function* () {
        yield* attempt(() =>
          scheduling.setScheduledTaskEnabled(providerOf(p), taskIdOf(p), p?.enabled === true),
        );
        return { ok: true };
      }),

    runScheduled: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => scheduling.runScheduledTask(providerOf(p), taskIdOf(p)));
        return { ok: true };
      }),

    deleteScheduled: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => scheduling.deleteScheduledTask(providerOf(p), taskIdOf(p)));
        return { ok: true };
      }),

    scheduledRuns: (p) =>
      Effect.gen(function* () {
        const limit = Math.min(Math.max(Number(p?.limit) || 20, 1), 100);
        return yield* attempt(() =>
          scheduling.scheduledTaskRuns(providerOf(p), taskIdOf(p), limit),
        );
      }),

    scheduledTargets: (p) =>
      Effect.gen(function* () {
        const channel = str(p?.channel);
        if (!channel) return [];
        return yield* attempt(() =>
          scheduling.scheduledTargets(providerOf(p), str(p?.agent), channel),
        );
      }),

    scheduledModels: (p) => attempt(() => scheduling.scheduledModels(providerOf(p), str(p?.agent))),

    scheduledRunTranscript: (p) =>
      Effect.gen(function* () {
        const runId = str(p?.runId);
        if (!runId) return yield* Effect.fail(new Error("A run id is required."));
        return yield* attempt(() =>
          scheduling.scheduledRunTranscript(providerOf(p), taskIdOf(p), runId),
        );
      }),

    deleteSession: (p) =>
      Effect.gen(function* () {
        yield* attempt(() => conversations.deleteSession(providerOf(p), sessionIdOf(p)));
        return { ok: true };
      }),
  };
  return operations;
});
