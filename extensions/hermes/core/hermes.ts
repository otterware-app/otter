import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Deferred from "effect/Deferred";
import * as Schedule from "effect/Schedule";
import type { CheckedStatus } from "@otter/contracts/agent-provider";
import { keepRun, keptRun } from "./saved-runs.ts";
/**
 * Hermes over its built-in API server (https://<host>:8642, Bearer API_SERVER_KEY). Each Otter
 * chat is a Hermes session (/api/sessions), and each turn a run into it (runs.ts), which outlives
 * the app. Servers without the Sessions API chain the Responses API (/v1/responses with
 * previous_response_id) instead.
 */

import {
  evaluate,
  TurnRefused,
  dataUrl,
  logger,
  readAttachment,
  type AgentContext,
  type AgentType,
  type ChatAttachment,
  type ChatProvider,
  type ProviderFailure,
  type ProviderModel,
  type ProviderModelOption,
  type Skill,
  utf8Decode,
} from "@otter/core/extension-kit";
import {
  PROBE_TIMEOUT_MS,
  apiRoot,
  connectedPlatforms,
  rawMessages,
  authHeaders,
  contentText,
  listSessions as rawSessions,
  readError,
  refusal,
  requireReady,
  sessionMessages,
  sessionOf,
  toSession,
  field,
  request,
  answer,
  readSessionAnswer,
  type Ready,
} from "./http.ts";
import { follow, newRun, newRuns, settle, startRun, type Run } from "./runs.ts";
import {
  DELIVERED,
  deliveredNow,
  deliveredReply,
  newDeliveries,
  ranTo,
  stopWatching,
  watchDeliveries,
  type Deliveries,
} from "./deliveries.ts";
import { streamResponsesTurn } from "./responses.ts";
import { hermesSchedules } from "./schedules.ts";
import { HERMES_DEFAULTS, type HermesSettings } from "./settings.ts";

export { normalizeHermesBaseUrl } from "./http.ts";
export { hermesSchedule, hermesTask } from "./schedules.ts";

/** Sessions of Otter's own: those started through the API, and those its plugin delivered. */
const OWN_SOURCES = ["api_server", "otter"];

/** The Responses API streams only while the app holds it: a stream this quiet is a dead one. */
const IDLE_TIMEOUT_MS = 180_000;

/** Whole request cap is 10 MB; base64 grows images by a third. */
const HERMES_IMAGE_BUDGET = 7 * 1024 * 1024;
const HERMES_TEXT_BUDGET = 60 * 1024;
const TEXT_TYPES = /^(text\/|application\/(json|xml)|message\/rfc822)/;

const hermesContent = Effect.fnUntraced(function* (input: string, attachments: ChatAttachment[]) {
  const unsupported = attachments.filter((a) => a.kind === "file" && !TEXT_TYPES.test(a.mime));
  if (unsupported.length > 0) {
    return yield* Effect.fail(
      new TurnRefused(
        `Hermes can't read ${unsupported.map((a) => a.name).join(", ")}: its API takes images and text files only. Try Codex or Claude for PDFs and Office documents.`,
      ),
    );
  }
  const images = attachments.filter((a) => a.kind === "image");
  const imageBytes = images.reduce((sum, a) => sum + a.size, 0);
  if (imageBytes > HERMES_IMAGE_BUDGET) {
    return yield* Effect.fail(
      new TurnRefused("Those images are too large for Hermes together (7 MB max per message)."),
    );
  }
  let text = input;
  for (const doc of attachments.filter((a) => a.kind === "file")) {
    const body = utf8Decode(yield* readAttachment(doc));
    text += `\n\n--- ${doc.name} ---\n${body}`;
  }
  if (new TextEncoder().encode(text).byteLength > HERMES_TEXT_BUDGET) {
    return yield* Effect.fail(
      new TurnRefused("The attached text is too long for Hermes (about 60 KB per message)."),
    );
  }
  return [
    { type: "text", text: text || "See the attached image." },
    ...(yield* Effect.forEach(
      images,
      (image) =>
        dataUrl(image).pipe(Effect.map((url) => ({ type: "image_url", image_url: { url } }))),
      { concurrency: "unbounded" },
    )),
  ];
});

const REASONING_EFFORTS: [string, string][] = [
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra High"],
];

const flag = S.optional(S.Boolean).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const capabilities = S.Struct({ fast: flag, reasoning: flag, can_disable_reasoning: flag });
type Capabilities = typeof capabilities.Type;
const byModel = S.optional(
  S.Record(recordKey, capabilities.pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))))),
).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined))));
const rawModel = S.Union([S.String, S.Struct({ id: field, slug: field, name: field })]);
type RawModel = typeof rawModel.Type;
const rawProvider = S.Struct({
  slug: field,
  name: field,
  authenticated: flag,
  models: S.optional(
    S.Array(rawModel.pipe(S.catchDecoding(() => Effect.succeed(Option.some(""))))),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  capabilities: byModel,
});
type RawProvider = typeof rawProvider.Type;
const modelOptions = S.Struct({
  model: field,
  provider: field,
  providers: S.optional(
    S.NullOr(S.Array(rawProvider.pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))))),
  ),
  capabilities: byModel,
});
const readModelOptions = S.decodeUnknownEffect(modelOptions);
type RawModelOptions = typeof modelOptions.Type;
const modelsSchema = S.Struct({
  data: S.optional(
    S.NullOr(
      S.Array(S.Struct({ id: field }).pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))))),
    ),
  ),
});
const readModelsSchema = S.decodeUnknownEffect(modelsSchema);
const skillList = S.mutable(
  S.Array(
    S.Struct({ name: field, description: field, category: field }).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some({}))),
    ),
  ),
);
const skillsSchema = S.Union([skillList, S.Struct({ data: S.optional(S.NullOr(skillList)) })]);
const readSkillsSchema = S.decodeUnknownEffect(skillsSchema);

function hermesModelOptions(caps: Capabilities | undefined): ProviderModelOption[] {
  const options: ProviderModelOption[] = [];
  if (caps?.reasoning) {
    options.push({
      id: "reasoningEffort",
      label: "Reasoning",
      choices: [
        { id: "", label: "Default", description: "Hermes' configured effort" },
        ...(caps.can_disable_reasoning ? [{ id: "none", label: "Off" }] : []),
        ...REASONING_EFFORTS.map(([id, label]) => ({ id, label })),
      ].map((c, i) => (i === 0 ? { ...c, isDefault: true } : c)),
    });
  }
  if (caps?.fast) {
    options.push({
      id: "serviceTier",
      label: "Service Tier",
      choices: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "Priority processing, increased usage",
        },
      ],
    });
  }
  return options;
}

/**
 * GET /api/model/options — the providers and models Hermes is configured for
 * (the dashboard's model picker). Slugs are `provider::model`; the gateway's
 * current default is marked. Older gateways without the endpoint → [].
 */
const fetchHermesCatalog = Effect.fnUntraced(
  function* (baseUrl: string, key: string) {
    const response = yield* request(`${apiRoot(baseUrl)}/api/model/options`, {
      headers: authHeaders(key),
    });
    if (!response.ok) return [];
    const catalog = yield* answer(response, readModelOptions);
    return (catalog.providers ?? []).flatMap((provider) => providerModels(provider, catalog));
  },
  Effect.timeout(PROBE_TIMEOUT_MS),
  Effect.orElseSucceed(() => {
    logger.info("agent", "hermes model options failed");
    return [];
  }),
);

function providerModels(provider: RawProvider, catalog: RawModelOptions): ProviderModel[] {
  const { slug, name, authenticated, models, capabilities } = provider;
  if (!slug || authenticated === false) return [];
  const providerName = name ?? slug;
  return (models ?? []).map(identified).flatMap((model) => {
    if (!model.id) return [];
    const isCurrent = slug === catalog.provider && model.id === catalog.model;
    return {
      slug: `${slug}::${model.id}`,
      name: model.id === "default" ? providerName : model.name,
      subProvider: providerName,
      ...(isCurrent ? { isDefault: true } : {}),
      options: hermesModelOptions(capabilities?.[model.id] ?? catalog.capabilities?.[model.id]),
    };
  });
}

function identified(model: RawModel): { id: string; name: string } {
  if (typeof model === "string") return { id: model, name: model };
  const id = model.id ?? model.slug ?? "";
  return { id, name: model.name ?? id };
}

function turnModelFields(settings: HermesSettings): Record<string, unknown> {
  const { model, reasoningEffort, serviceTier } = settings;
  const [provider, modelId] = model.includes("::") ? model.split("::", 2) : ["", ""];
  const modelOptions: Record<string, unknown> = {};
  if (reasoningEffort === "none") modelOptions.reasoning = { enabled: false };
  else if (reasoningEffort) modelOptions.reasoning = { effort: reasoningEffort };
  if (serviceTier && serviceTier !== "default") modelOptions.service_tier = serviceTier;
  return {
    ...(modelId ? { model: modelId, provider } : {}),
    ...(Object.keys(modelOptions).length > 0 ? { model_options: modelOptions } : {}),
  };
}

export const probeHermesSessions = Effect.fnUntraced(
  function* (baseUrl: string, key: string) {
    const response = yield* request(`${apiRoot(baseUrl)}/api/sessions?limit=1`, {
      headers: authHeaders(key),
    });
    return response.ok;
  },
  Effect.timeout(PROBE_TIMEOUT_MS),
  Effect.orElseSucceed(() => false),
);

export const fetchHermesModels = Effect.fnUntraced(function* (baseUrl: string, key: string) {
  const response = yield* request(`${baseUrl}/models`, {
    headers: authHeaders(key),
  });
  if (!response.ok)
    return yield* refusal(
      response,
      response.status === 401
        ? "The API key was rejected (401)."
        : `The server answered ${response.status}. Is that the API server URL?`,
    );
  const data = yield* answer(response, readModelsSchema);
  return (data.data ?? []).map((m) => m.id ?? "").filter(Boolean);
}, Effect.timeout(PROBE_TIMEOUT_MS));

/** A new session, which Hermes names itself from the first message (as its own apps' chats). */
const createSession = Effect.fnUntraced(function* (ready: Ready) {
  const response = yield* request(`${ready.root}/api/sessions`, {
    method: "POST",
    headers: authHeaders(ready.key, true),
    body: JSON.stringify({ source: "api_server" }),
  });
  if (!response.ok) return yield* refusal(response, yield* readError(response));
  const body = yield* answer(response, readSessionAnswer);
  const id = toSession(body.session ?? {}).id;
  if (!id) return yield* Effect.fail(new Error("The server returned no session id."));
  return id;
});

/** What an agent in an Otter chat is told about sending to Otter (send_message, a scheduled task's deliver). */
export const otterTargetsNote = (sessionId: string) =>
  [
    "You are in a chat in Otter, the user's app for mail, calendar and agents. Otter is one of your platforms (`otter`):",
    `- "otter:${sessionId}": this chat.`,
    '- "otter:new" (or "otter"): a new Otter chat for each delivery, for a scheduled task that should post a fresh chat every run (a morning brief, an alert).',
  ].join("\n");

const patchSession = Effect.fnUntraced(function* (
  ready: Ready,
  sessionId: string,
  patch: Record<string, unknown>,
) {
  const response = yield* request(`${ready.root}/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    headers: authHeaders(ready.key, true),
    body: JSON.stringify(patch),
  });
  if (!response.ok) return yield* refusal(response, yield* readError(response));
}, Effect.timeout(PROBE_TIMEOUT_MS));

/**
 * Before a run of yours says it's done: where it ended in the session (its reply after the last
 * message of yours), so what Hermes writes after it is told apart, and, after a new chat's first
 * turn, the name Hermes gave the session.
 */
function ownRun(deliveries: Deliveries, run: Run, first: boolean): Run {
  const { ready, sessionId, requestId, emit } = run;
  const finishing = Effect.gen(function* () {
    const [rows, session] = yield* Effect.all(
      [
        rawMessages(ready, sessionId, 50).pipe(Effect.orElseSucceed(() => [])),
        first
          ? sessionOf(ready, sessionId).pipe(Effect.orElseSucceed(() => null))
          : Effect.succeed(null),
      ],
      { concurrency: 2 },
    );
    const reply = run.text.text.trim();
    const after = rows.slice(rows.findLastIndex((m) => m.role === "user") + 1);
    const end = after.find(
      (m) => m.role === "assistant" && contentText(m.content).trim() === reply,
    );
    if (reply && end?.id !== undefined) ranTo(deliveries, sessionId, end.id);
    const title = session?.title?.trim();
    if (title) emit({ requestId, type: "title", title });
  });
  return { ...run, finishing };
}

function createHermes(agent: AgentContext): ChatProvider<HermesSettings> {
  const { id, secrets } = agent;
  const runs = newRuns(id);
  const { activity } = runs;
  const deliveries = newDeliveries(agent, runs);
  let skillsCache: { at: number; baseUrl: string; data: Skill[] } | null = null;
  /** Hermes has Otter's plugin: its agent can send to Otter's chats. */
  let otterPlatform = false;
  /** Turns over the Responses API, which end when the app lets go of them. */
  const responding = new Map<string, Deferred.Deferred<void>>();
  const closed = Deferred.makeUnsafe<void>();

  return {
    otherSessions: true,
    settingsView() {
      return Effect.gen(function* () {
        return { hasKey: (yield* secrets.get("key")).length > 0 };
      });
    },

    checkStatus(settings) {
      return Effect.gen(function* () {
        const base = {
          version: null,
          models: [],
          model: null,
          sessions: false,
        };
        const key = yield* secrets.get("key");
        if (!settings.baseUrl || !key) {
          return {
            ...base,
            installed: false,
            status: "warning" as const,
            auth: { status: "unknown" as const },
            message: "Add the API server URL and key to connect.",
          };
        }
        return yield* Effect.gen(function* (): Effect.fn.Return<
          CheckedStatus,
          Error | ProviderFailure
        > {
          const ready = {
            baseUrl: settings.baseUrl,
            root: apiRoot(settings.baseUrl),
            key,
            agentModel: "",
          };
          const [agentModels, sessions, catalog, platforms] = yield* Effect.all(
            [
              fetchHermesModels(settings.baseUrl, key),
              probeHermesSessions(settings.baseUrl, key),
              fetchHermesCatalog(settings.baseUrl, key),
              connectedPlatforms(ready).pipe(Effect.orElseSucceed((): string[] => [])),
            ],
            { concurrency: 4 },
          );
          otterPlatform = platforms.includes("otter");
          const models: ProviderModel[] =
            catalog.length > 0
              ? catalog
              : agentModels.map((slug) => ({
                  slug: "",
                  name: slug,
                  isDefault: true,
                }));
          const host = yield* evaluate(() => new URL(settings.baseUrl).host);
          return {
            ...base,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models,
            sessions,
            message: `${host} · ${
              sessions ? "chats persist on Hermes" : "no Sessions API, chats chain by response id"
            }`,
          };
        }).pipe(
          Effect.catchTag(
            "ProviderSignedOut",
            ({ message }) =>
              Effect.succeed<CheckedStatus>({
                ...base,
                installed: true,
                status: "error",
                auth: { status: "unauthenticated" },
                message,
              }),
            ({ message }) =>
              Effect.succeed<CheckedStatus>({
                ...base,
                installed: false,
                status: "error",
                auth: { status: "unknown" },
                message: `Can't reach Hermes. Are you on Tailscale? (${message})`,
              }),
          ),
        );
      });
    },

    sendTurn(turn, settings, emit) {
      return Effect.gen(function* () {
        const { requestId } = turn;
        const ready = yield* requireReady(settings, secrets).pipe(Effect.orElseSucceed(() => null));
        if (!ready) return emit({ requestId, type: "error", message: "not_configured" });

        const detached = () => emit({ requestId, type: "error", message: "detached" });
        if (activity.closed) return detached();
        const input = turn.skill
          ? `[IMPORTANT: The user invoked the "${turn.skill.name}" skill. Load it with skill_view and follow its instructions.]${
              turn.input ? `\n\n${turn.input}` : ""
            }`
          : turn.input;

        // Attachments ride as content parts: images inline, text documents as text. Hermes' API
        // refuses other documents (PDF, Office).
        const message = turn.attachments?.length
          ? yield* hermesContent(input, turn.attachments)
          : input;
        if (activity.closed) return detached();
        const modelFields = turnModelFields(settings);

        let sessionId = turn.sessionId;
        const first = !sessionId;
        if (!sessionId && !turn.previousResponseId && settings.sessions) {
          sessionId = yield* Effect.raceFirst(
            createSession(ready),
            Deferred.await(closed).pipe(Effect.as(undefined)),
          ).pipe(
            Effect.orElseSucceed(() => {
              logger.info("agent", "hermes session create failed, chaining");
              return undefined;
            }),
          );
          if (sessionId) emit({ requestId, type: "session", sessionId });
        }

        if (activity.closed) return detached();
        if (sessionId) {
          // A restart can erase a run before the user row is written, even for identical prompts.
          const after = first
            ? 0
            : yield* rawMessages(ready, sessionId, 1).pipe(
                Effect.map((rows) => (rows.length ? rows.at(-1)?.id : 0)),
                Effect.orElseSucceed(() => undefined),
              );
          if (activity.closed) return detached();
          const started = yield* Effect.raceFirst(
            startRun(
              ready,
              requestId,
              sessionId,
              message,
              modelFields,
              otterPlatform ? otterTargetsNote(sessionId) : undefined,
            ),
            Deferred.await(closed).pipe(Effect.as(undefined)),
          ).pipe(
            Effect.orElseSucceed(() => {
              logger.info("agent", "hermes run not started", { requestId });
              return undefined;
            }),
          );
          if (!started)
            return activity.closed
              ? detached()
              : emit({ requestId, type: "error", message: "unreachable" });
          if (started.error !== undefined)
            return emit({ requestId, type: "error", message: started.error });
          const resumeFrom = { runId: started.runId, after };
          yield* keepRun(id, requestId, { ...resumeFrom, sessionId, at: Date.now() });
          emit({ requestId, type: "resumePoint", resumeFrom });
          return yield* follow(
            runs,
            ownRun(
              deliveries,
              newRun(requestId, started.runId, sessionId, ready, emit, after),
              first,
            ),
          );
        }

        const cancel = yield* Deferred.make<void>();
        responding.set(requestId, cancel);
        const send = streamResponsesTurn({
          requestId,
          input,
          previousResponseId: turn.previousResponseId,
          modelFields,
          ready,
          idle: IDLE_TIMEOUT_MS,
          emit,
        }).pipe(Effect.orElseSucceed(() => "unreachable"));
        try {
          const message = yield* Effect.raceFirst(
            send,
            Deferred.await(cancel).pipe(Effect.as("cancelled")),
          );
          if (message) {
            logger.info("agent", "hermes turn failed", { requestId, message });
            emit({ requestId, type: "error", message });
          }
        } finally {
          responding.delete(requestId);
        }
      });
    },

    /**
     * A run this device started and lost (the app quit, the connection stayed down) is followed
     * again from its first event; one started elsewhere, or no longer on the gateway, shows what
     * its session holds. A scheduled run that came to Otter is its session's reply.
     */
    resume({ requestId, sessionId, resumeFrom }, settings, emit) {
      return Effect.gen(function* () {
        const current = runs.following.get(requestId);
        if (current) {
          for (const pending of runs.pendingApprovals.values())
            if (pending.requestId === requestId)
              emit({ requestId, type: "approval", approval: pending.approval });
          return;
        }
        const ready = yield* requireReady(settings, secrets).pipe(Effect.orElseSucceed(() => null));
        if (!ready) return emit({ requestId, type: "error", message: "detached" });
        return yield* Effect.gen(function* () {
          if (requestId.startsWith(DELIVERED)) {
            emit({
              requestId,
              type: "transcript",
              messages: yield* deliveredReply(ready, requestId),
            });
            return emit({ requestId, type: "done", responseId: null });
          }
          const kept = yield* keptRun(id, requestId);
          if (runs.following.has(requestId)) return;
          if (kept) {
            logger.info("agent", "hermes resume", { requestId, runId: kept.runId });
            emit({ requestId, type: "transcript", messages: [] });
            return yield* follow(
              runs,
              ownRun(
                deliveries,
                newRun(requestId, kept.runId, sessionId, ready, emit, kept.after),
                false,
              ),
            );
          }
          // Another device owns the stream. Only read its status and saved transcript.
          const end =
            resumeFrom &&
            (yield* settle(
              runs,
              newRun(requestId, resumeFrom.runId, sessionId, ready, emit, resumeFrom.after),
            ));
          emit(end ?? { requestId, type: "error", message: "detached" });
        }).pipe(
          Effect.orElseSucceed(() => {
            logger.info("agent", "hermes resume failed", { requestId });
            emit({ requestId, type: "error", message: "detached" });
          }),
        );
      });
    },

    watch(settings, sessions, started, read) {
      if (settings.sessions) watchDeliveries(deliveries, sessions, started, read);
    },

    delivered() {
      deliveredNow(deliveries);
    },

    respondApproval(requestId, approvalId, decision) {
      return Effect.gen(function* () {
        const pending = runs.pendingApprovals.get(approvalId);
        if (!pending || pending.requestId !== requestId) return;
        const { ready, runId, emit } = pending;
        const response = yield* request(
          `${ready.root}/v1/runs/${encodeURIComponent(runId)}/approval`,
          {
            method: "POST",
            headers: authHeaders(ready.key, true),
            body: JSON.stringify({
              choice: decision,
              request_id: pending.wireId,
              execution_generation: pending.generation,
            }),
          },
        );
        if (!response.ok && response.status !== 409)
          return yield* refusal(response, yield* readError(response));
        if (runs.pendingApprovals.get(approvalId) !== pending) return;
        runs.pendingApprovals.delete(approvalId);
        emit({ requestId, type: "approvalResolved", approvalId, expired: response.status === 409 });
      });
    },

    cancel(requestId) {
      const run = runs.following.get(requestId);
      if (run) {
        activity.run(
          request(`${run.ready.root}/v1/runs/${encodeURIComponent(run.runId)}/stop`, {
            method: "POST",
            headers: authHeaders(run.ready.key),
          }).pipe(Effect.ignore),
        );
        Deferred.doneUnsafe(
          run.stop,
          Effect.succeed({ requestId, type: "error", message: "cancelled" }),
        );
      }
      const cancel = responding.get(requestId);
      if (cancel) Deferred.doneUnsafe(cancel, Effect.void);
    },

    /**
     * POST /v1/runs/{id}/steer — lands after the current batch of tool calls.
     * Right after the run starts the agent may not accept steers yet: retry briefly.
     */
    steer(requestId, input) {
      return Effect.gen(function* () {
        const steer = Effect.gen(function* () {
          const run = runs.following.get(requestId);
          if (!run) return false;
          const response = yield* request(
            `${run.ready.root}/v1/runs/${encodeURIComponent(run.runId)}/steer`,
            {
              method: "POST",
              headers: authHeaders(run.ready.key, true),
              body: JSON.stringify({ message: input }),
            },
          ).pipe(
            Effect.timeout(1200),
            Effect.orElseSucceed(() => null),
          );
          if (response?.status === 409) return yield* new SteerNotReady();
          return response?.ok ?? false;
        }).pipe(
          Effect.retry({ times: 2, schedule: Schedule.spaced(300) }),
          Effect.catchTag("SteerNotReady", () => Effect.succeed(false)),
        );
        return (yield* Effect.raceFirst(steer, Deferred.await(closed))) ?? false;
      });
    },

    listSkills(settings) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets).pipe(Effect.orElseSucceed(() => null));
        if (!ready) return [];
        if (
          skillsCache &&
          skillsCache.baseUrl === ready.baseUrl &&
          Date.now() - skillsCache.at < 300_000
        )
          return skillsCache.data;
        return yield* Effect.gen(function* () {
          const response = yield* request(`${ready.baseUrl}/skills`, {
            headers: authHeaders(ready.key),
          });
          if (!response.ok) return skillsCache?.data ?? [];
          const body = yield* answer(response, readSkillsSchema);
          const raw = Array.isArray(body) ? body : (body.data ?? []);
          const skills = raw.map((s) => ({
            name: String(s.name ?? ""),
            description: String(s.description ?? ""),
            category: s.category ?? null,
          }));
          skillsCache = { at: Date.now(), baseUrl: ready.baseUrl, data: skills };
          return skills;
        }).pipe(Effect.orElseSucceed(() => skillsCache?.data ?? []));
      });
    },

    listSessions(settings, limit, everywhere) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets);
        const sessions = everywhere
          ? yield* rawSessions(ready, limit)
          : (yield* Effect.forEach(OWN_SOURCES, (source) => rawSessions(ready, limit, source), {
              concurrency: 2,
            })).flat();
        return sessions
          .map(toSession)
          .filter((s) => s.id)
          .sort((a, b) => b.lastActive - a.lastActive)
          .slice(0, limit);
      });
    },

    readSession(settings, sessionId) {
      return Effect.gen(function* () {
        return yield* sessionMessages(yield* requireReady(settings, secrets), sessionId);
      });
    },

    /** A name you give the chat is the session's on Hermes too; asked again, Hermes's own name for it. */
    retitle(settings, sessionId, name) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets);
        if ("title" in name) {
          yield* patchSession(ready, sessionId, { title: name.title });
          return name.title;
        }
        return (yield* sessionOf(ready, sessionId))?.title?.trim() || null;
      });
    },

    schedules: hermesSchedules(agent),

    deleteSession(settings, sessionId) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets);
        const response = yield* request(
          `${ready.root}/api/sessions/${encodeURIComponent(sessionId)}`,
          {
            method: "DELETE",
            headers: authHeaders(ready.key),
          },
        );
        if (!response.ok && response.status !== 404)
          return yield* refusal(response, yield* readError(response));
      });
    },

    shutdown() {
      stopWatching(deliveries);
      activity.close();
      Deferred.doneUnsafe(closed, Effect.void);
      for (const run of runs.following.values())
        Deferred.doneUnsafe(run.stop, Effect.succeed(undefined));
      for (const cancel of responding.values()) Deferred.doneUnsafe(cancel, Effect.void);
    },
  };
}

class SteerNotReady extends Data.TaggedError("SteerNotReady") {}

export const hermesAgent = {
  kind: "hermes",
  displayName: "Hermes",
  defaults: HERMES_DEFAULTS,
  fields: { enabled: "boolean", model: "string", reasoningEffort: "string", serviceTier: "string" },
  restartFields: ["baseUrl"],
  secrets: ["key"],
  create: createHermes,
} satisfies AgentType<HermesSettings>;
