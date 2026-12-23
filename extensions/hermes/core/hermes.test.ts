import {
  evaluate,
  UserError,
  TurnRefused,
  type AgentRun,
  type ChatAttachment,
  type ChatEvent,
} from "@otter/core/extension-kit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { setPlatform, type Platform } from "@otter/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { HermesSettings } from "./settings.ts";

const files = vi.hoisted(() => new Map<string, string>());
const platform = {
  kind: "desktop",
  appVersion: "test",
  log: () => {},
  files: {
    read: async (name: string) =>
      files.has(name) ? new TextEncoder().encode(files.get(name)) : null,
    write: async (name: string, data: string) => void files.set(name, data),
  },
} as unknown as Platform;
const current = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  saveAgentSettings: vi.fn(() => Effect.void),
  agentSettings: () => evaluate(() => current.settings),
}));
const { hermesAgent } = await import("./hermes.ts");
const secrets = {
  get: () => evaluate(() => "test-key"),
  set: () => evaluate(() => {}),
  delete: () => evaluate(() => {}),
};
const create = (id = "hermes-1") => hermesAgent.create({ id, secrets, recheck: () => {} });
let hermes: ReturnType<typeof create>;
const settings = {
  baseUrl: "https://hermes.test/v1",
  agentModel: "hermes",
  sessions: true,
  model: "",
  reasoningEffort: "",
  serviceTier: "",
} as HermesSettings;

type Frame = Record<string, unknown>;
type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;

function sse(frames: Frame[], first = 0): Response {
  return new Response(
    `: open\n\n${frames.map((f, i) => `id: ${first + i}\ndata: ${JSON.stringify({ ...f, seq: first + i })}\n\n`).join("")}`,
  );
}

let calls: { url: URL; init: RequestInit }[] = [];
function serve(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      calls.push({ url, init });
      const key = `${init.method ?? "GET"} ${url.pathname}`;
      const route = routes[key];
      if (!route) return Response.json({ error: "not found" }, { status: 404 });
      return route(url, init);
    }),
  );
}

beforeEach(() => {
  setPlatform({ ...platform });
  files.clear();
  hermes = create();
});
afterEach(() => {
  hermes.shutdown();
  vi.unstubAllGlobals();
});

function replies(events: ChatEvent[]): string[] {
  const text = new Map<string, string>();
  for (const event of events) {
    if (event.type === "delta") text.set(event.id!, (text.get(event.id!) ?? "") + event.text);
    else if (event.type === "text") text.set(event.id, event.text);
  }
  return [...text.values()];
}

async function send(
  input: { requestId?: string; sessionId?: string; previousResponseId?: string } = {},
) {
  const events: ChatEvent[] = [];
  await Effect.runPromise(
    hermes.sendTurn(
      { requestId: "req-1", input: "Check", sessionId: "session-1", ...input },
      settings,
      (event) => events.push(event),
    ),
  );
  return events;
}

const started = { "POST /v1/runs": () => Response.json({ run_id: "run-1", status: "started" }) };

describe("Hermes replies", () => {
  it("runs into the chat's session, once per message", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () =>
        sse([
          { event: "message.delta", delta: "Done." },
          { event: "run.completed", output: "Done." },
        ]),
    });
    const events = await send();
    const post = calls.find((c) => c.init.method === "POST")!;
    expect(post.url.pathname).toBe("/v1/runs");
    expect((post.init.headers as Record<string, string>)["Idempotency-Key"]).toBe("req-1");
    expect(JSON.parse(String(post.init.body))).toEqual({ input: "Check", session_id: "session-1" });
    expect(replies(events)).toEqual(["Done."]);
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("tells the agent about Otter's chats when Hermes has Otter's plugin", async () => {
    serve({
      "GET /v1/models": () => Response.json({ data: [{ id: "hermes-agent" }] }),
      "GET /api/sessions": () => Response.json({ data: [] }),
      "GET /health/detailed": () => Response.json({ platforms: { otter: { state: "connected" } } }),
      ...started,
      "GET /v1/runs/run-1/events": () => sse([{ event: "run.completed", output: "Done." }]),
    });
    expect((await Effect.runPromise(hermes.checkStatus(settings))).status).toBe("ready");
    await send();
    const body = JSON.parse(String(calls.find((c) => c.url.pathname === "/v1/runs")!.init.body));
    expect(body.instructions).toContain('"otter:session-1": this chat.');
    expect(body.instructions).toContain('"otter:new"');
  });

  it("keeps commentary when the final reply has no deltas", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () =>
        sse([
          { event: "message.interim", text: "I'll check." },
          { event: "tool.started", tool: "browser", preview: "example.com", tool_call_id: "c1" },
          { event: "tool.completed", tool: "browser", tool_call_id: "c1", preview: "ok" },
          { event: "run.completed", output: "Done." },
        ]),
    });
    const events = await send();
    expect(replies(events)).toEqual(["I'll check.", "Done."]);
    expect(events.find((e) => e.type === "toolResult")).toMatchObject({ id: "c1", output: "ok" });
  });

  it("backfills a resolved image without duplicating streamed commentary", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () =>
        sse([
          { event: "message.delta", delta: "I'll check." },
          { event: "message.interim", text: "I'll check.", already_streamed: true },
          { event: "tool.started", tool: "browser" },
          { event: "message.delta", delta: "Done.\nMEDIA:/tmp/image.png" },
          { event: "run.completed", output: "Done.\n![image](data:image/png;base64,aGVsbG8=)" },
        ]),
    });
    expect(replies(await send())).toEqual([
      "I'll check.",
      "Done.\n![image](data:image/png;base64,aGVsbG8=)",
    ]);
  });

  it("follows a dropped stream again from its last event", async () => {
    let attempt = 0;
    serve({
      ...started,
      "GET /v1/runs/run-1": () => Response.json({ run_id: "run-1", status: "running" }),
      "GET /v1/runs/run-1/events": (url) =>
        attempt++ === 0
          ? sse([
              { event: "message.delta", delta: "Half " },
              { event: "message.delta", delta: "way" },
            ])
          : sse(
              [
                { event: "message.delta", delta: " there." },
                { event: "run.completed", output: "Half way there." },
              ],
              Number(url.searchParams.get("last_seq")) + 1,
            ),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sending = send();
      await vi.waitFor(() =>
        expect(calls.some((c) => c.url.pathname === "/v1/runs/run-1")).toBe(true),
      );
      await vi.advanceTimersByTimeAsync(5_000);
      const events = await sending;
      expect(
        calls.filter((c) => c.url.pathname.endsWith("/events")).map((c) => c.url.search),
      ).toEqual(["?last_seq=-1", "?last_seq=1"]);
      expect(replies(events)).toEqual(["Half way there."]);
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names a new chat as Hermes does", async () => {
    serve({
      "POST /api/sessions": () => Response.json({ session: { id: "session-9" } }),
      ...started,
      "GET /v1/runs/run-1/events": () => sse([{ event: "run.completed", output: "Hi." }]),
      "GET /api/sessions/session-9": () =>
        Response.json({ session: { id: "session-9", title: "Greeting the user" } }),
    });
    const events = await send({ sessionId: undefined });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ source: "api_server" });
    expect(events.map((e) => e.type)).toEqual(["session", "resumePoint", "delta", "title", "done"]);
    expect(events.find((e) => e.type === "title")).toMatchObject({ title: "Greeting the user" });
  });

  it.each([
    { prompt: { prompt_id: "ap", execution_generation: 3 }, decision: "always", status: 200 },
    { prompt: { request_id: "ap" }, decision: "deny", status: 200 },
    { prompt: { request_id: 0 }, decision: "once", status: 200 },
    { prompt: { prompt_id: "ap", execution_generation: 3 }, decision: "once", status: 409 },
  ] as const)(
    "answers the exact prompt with $decision ($status)",
    async ({ prompt, decision, status }) => {
      const events: ChatEvent[] = [];
      let answered: Promise<unknown> | undefined;
      serve({
        ...started,
        "GET /v1/runs/run-1/events": () =>
          sse([
            { event: "approval.request", ...prompt },
            { event: "run.completed", output: "Done" },
          ]),
        "POST /v1/runs/run-1/approval": () => Response.json({}, { status }),
      });
      await Effect.runPromise(
        hermes.sendTurn(
          { requestId: "req-1", sessionId: "session-1", input: "Check" },
          settings,
          (e) => {
            events.push(e);
            if (e.type === "approval")
              answered = Effect.runPromise(
                hermes.respondApproval("req-1", e.approval.id, decision),
              );
          },
        ),
      );
      expect(events.some((e) => e.type === "approval")).toBe(true);
      await answered;
      expect(
        JSON.parse(String(calls.find((c) => c.url.pathname.endsWith("/approval"))?.init.body)),
      ).toEqual({
        request_id: "request_id" in prompt ? prompt.request_id : prompt.prompt_id,
        choice: decision,
        ...("execution_generation" in prompt ? { execution_generation: 3 } : {}),
      });
      expect(events.filter((e) => e.type === "approvalResolved")).toHaveLength(1);
      if (status === 409)
        expect(events).toContainEqual(
          expect.objectContaining({ type: "approvalResolved", expired: true }),
        );
    },
  );

  it("asks before a command, and hears when it was answered elsewhere", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () =>
        sse([
          {
            event: "approval.request",
            request_id: "ap-1",
            command: "rm -rf build",
            choices: ["once", "deny"],
          },
          { event: "approval.responded", request_id: "ap-1", choice: "once" },
          { event: "run.completed", output: "Removed." },
        ]),
    });
    const events = await send();
    expect(events.find((e) => e.type === "approval")).toMatchObject({
      approval: { id: "ap-1", detail: "rm -rf build", choices: ["once", "deny"] },
    });
    expect(events.filter((e) => e.type === "approvalResolved")).toHaveLength(1);
  });

  it("says how a run ended without a reply", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () =>
        sse([{ event: "run.failed", error: "Model unavailable", completed: false }]),
    });
    expect((await send()).at(-1)).toMatchObject({
      type: "error",
      message: "agent_error: Model unavailable",
    });
  });

  it("times out a silent Responses stream once and releases its reader", async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      serve({ "POST /v1/responses": () => new Response(new ReadableStream({ cancel })) });
      const sending = send({ sessionId: undefined, previousResponseId: "previous" });
      await vi.advanceTimersByTimeAsync(180_001);
      expect(await sending).toEqual([{ requestId: "req-1", type: "error", message: "timeout" }]);
      expect(cancel).toHaveBeenCalledOnce();
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves completed commentary items in Responses chats", async () => {
    serve({
      "POST /v1/responses": () =>
        new Response(
          [
            {
              type: "response.output_item.added",
              item: {
                id: "intro",
                type: "message",
                content: [{ type: "output_text", text: "I'll check." }],
              },
            },
            { type: "response.output_item.added", item: { id: "answer", type: "message" } },
            { type: "response.output_text.delta", delta: "Done." },
            { type: "response.completed", response: { id: "response" } },
          ]
            .map((e) => `data: ${JSON.stringify(e)}\n\n`)
            .join(""),
        ),
    });
    const events = await send({ sessionId: undefined, previousResponseId: "previous" });
    expect(replies(events)).toEqual(["I'll check.", "Done."]);
    expect(events.at(-1)).toMatchObject({ type: "done", responseId: "response" });
  });
});

it("reads split UTF-8 frames and settles a run when the stream ends without a final event", async () => {
  const bytes = new TextEncoder().encode(
    ': keepalive\n\ndata: {"event":"unknown"}\n\ndata: {"event":"message.delta","seq":1,"delta":"🦦"}\n\n',
  );
  serve({
    ...started,
    "GET /v1/runs/run-1/events": () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          },
        }),
      ),
    "GET /v1/runs/run-1": () => Response.json({ status: "completed", output: "🦦" }),
  });
  const events = await send();
  expect(events.filter((event) => event.type === "delta")).toHaveLength(1);
  expect(replies(events)).toEqual(["🦦"]);
  expect(events.filter((event) => event.type === "done" || event.type === "error")).toEqual([
    { requestId: "req-1", type: "done", responseId: null },
  ]);
});

it.each([
  [
    { type: "response.completed", response: {} },
    { type: "done", responseId: "first" },
  ],
  [
    { type: "response.failed", response: { error: { message: "Broke" } } },
    { type: "error", message: "agent_error: Broke" },
  ],
  [{ type: "response.failed" }, { type: "error", message: "agent_error" }],
])("shows a Responses chat's tools and ending once for %j", async (ending, expected) => {
  const added = (item: Frame) => ({ type: "response.output_item.added", item });
  const finished = (item: Frame) => ({ type: "response.output_item.done", item });
  const call = { type: "function_call", name: "terminal", arguments: '{"command":"ls"}' };
  const output = { type: "function_call_output", output: [{ text: "a" }, {}, { text: "b" }] };
  const frames = [
    { type: "response.created", response: { id: "first" } },
    added(call),
    finished(call),
    added(output),
    finished(output),
    added({ type: "function_call_output", output: "plain" }),
    added({ type: "function_call_output" }),
    finished({ type: "message", content: "Whole." }),
    { type: "response.unknown" },
    ending,
    ending,
  ];
  serve({
    "POST /v1/responses": () =>
      new Response(
        [...frames.map((f) => JSON.stringify(f)), "[DONE]", "not json"]
          .map((data) => `data: ${data}\n\n`)
          .join(""),
      ),
  });
  const events = await send({ sessionId: undefined, previousResponseId: "previous" });
  const requestId = "req-1";
  expect(events.filter((event) => event.type !== "text" && event.type !== "delta")).toEqual([
    { requestId, type: "tool", step: expect.objectContaining({ title: "Ran ls" }) },
    { requestId, type: "toolResult", output: "ab" },
    { requestId, type: "toolResult", output: "plain" },
    { requestId, type: "toolResult", output: "" },
    { requestId, ...expected },
  ]);
  expect(replies(events)).toEqual(["Whole."]);
});

it("keeps the retry time when Hermes limits requests", async () => {
  const retryAt = Date.parse("2038-01-19T03:14:00Z");
  serve({
    "GET /api/sessions": () =>
      Response.json(
        { error: "Please wait." },
        { status: 429, headers: { "retry-after": new Date(retryAt).toUTCString() } },
      ),
  });
  await expect(Effect.runPromise(hermes.listSessions(settings, 1, true))).rejects.toMatchObject({
    _tag: "ProviderRateLimited",
    retryAt,
    message: "Please wait.",
  });
});

it("reports a rejected Hermes key as signed out", async () => {
  serve({ "GET /v1/models": () => new Response(null, { status: 401 }) });
  expect(await Effect.runPromise(hermes.checkStatus(settings))).toMatchObject({
    installed: true,
    auth: { status: "unauthenticated" },
    status: "error",
    message: "The API key was rejected (401).",
  });
});

it("keeps a rejected authorization header out of the connection error", async () => {
  serve({
    "GET /v1/models": (_url, init) => Response.json({}, { headers: init.headers }),
  });
  const provider = hermesAgent.create({
    id: "bad-key",
    secrets: { ...secrets, get: () => evaluate(() => "private-key\nsecond-line") },
    recheck: () => {},
  });
  try {
    const status = await Effect.runPromise(provider.checkStatus(settings));
    expect(status.status).toBe("error");
    expect(status.message).not.toContain("private-key");
  } finally {
    provider.shutdown();
  }
});

it("offers the models Hermes is signed in to, the current one as default", async () => {
  serve({
    "GET /v1/models": () => Response.json({ data: [{ id: "hermes-agent" }] }),
    "GET /api/model/options": () =>
      Response.json({
        provider: "nous",
        model: "big",
        capabilities: { shared: { fast: true } },
        providers: [
          { slug: "off", authenticated: false, models: ["x"] },
          { models: ["nameless"] },
          { slug: "empty" },
          {
            slug: "nous",
            name: "Nous",
            models: [
              "default",
              "big",
              { id: "a", name: "Model A" },
              { slug: "shared" },
              { name: "?" },
            ],
            capabilities: { a: { reasoning: true, can_disable_reasoning: true } },
          },
          { slug: "bare", models: ["default"] },
        ],
      }),
  });
  const { models } = await Effect.runPromise(hermes.checkStatus(settings));
  expect(
    models!.map(({ options, ...model }) => ({ ...model, options: options!.map(({ id }) => id) })),
  ).toEqual([
    { slug: "nous::default", name: "Nous", subProvider: "Nous", options: [] },
    { slug: "nous::big", name: "big", subProvider: "Nous", isDefault: true, options: [] },
    { slug: "nous::a", name: "Model A", subProvider: "Nous", options: ["reasoningEffort"] },
    { slug: "nous::shared", name: "shared", subProvider: "Nous", options: ["serviceTier"] },
    { slug: "bare::default", name: "bare", subProvider: "bare", options: [] },
  ]);
});

describe("Attachments Hermes can't take", () => {
  const attachment = (name: string, mime: string): ChatAttachment => ({
    id: name,
    name,
    mime,
    size: 10,
    path: `assistant-attachments/0000-${name}`,
    kind: mime.startsWith("image/") ? "image" : "file",
  });
  const refusal = (attachments: ChatAttachment[]) =>
    Effect.runPromise(
      hermes.sendTurn({ requestId: "req-1", input: "Read it", attachments }, settings, () => {}),
    ).then(
      () => null,
      (error: unknown) => {
        expect(error).toBeInstanceOf(TurnRefused);
        return (error as TurnRefused).error;
      },
    );

  it("are refused by name for the user, before anything is sent", async () => {
    serve(started);
    const error = await refusal([attachment("Synthetic-Tax-Return-2026.pdf", "application/pdf")]);
    expect(error).toBeInstanceOf(UserError);
    expect(error?.message).toBe(
      "Hermes can't read Synthetic-Tax-Return-2026.pdf: its API takes images and text files only. Try Codex or Claude for PDFs and Office documents.",
    );
    expect(error?.reported).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("says which one is no longer attached", async () => {
    serve(started);
    const error = await refusal([attachment("Confidential-Board-Notes.txt", "text/plain")]);
    expect(error).toBeInstanceOf(UserError);
    expect(error?.message).toBe("'Confidential-Board-Notes.txt' is no longer attached.");
    expect(calls).toEqual([]);
  });
});

describe("A run picked up again", () => {
  async function resume(requestId: string, resumeFrom?: { runId: string; after?: number }) {
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      hermes.resume!({ requestId, sessionId: "session-1", resumeFrom }, settings, (event) =>
        events.push(event),
      ),
    );
    return events;
  }

  it("waits for a run being saved before deciding how to resume it", async () => {
    const { keepRun, keptRun } = await import("./saved-runs.ts");
    const writing = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    setPlatform({
      ...platform,
      files: {
        ...platform.files,
        write: async () => {
          Deferred.doneUnsafe(writing, Effect.void);
          await Effect.runPromise(Deferred.await(release));
        },
      },
    });
    const run = { runId: "run-7", sessionId: "session-1", at: Date.now() };
    const saving = Effect.runPromise(keepRun("hermes-1", "req-7", run));
    await Effect.runPromise(Deferred.await(writing));
    const reading = Effect.runPromise(keptRun("hermes-1", "req-7"));
    Deferred.doneUnsafe(release, Effect.void);
    await saving;
    expect(await reading).toEqual(run);
  });

  it("replays the run this device started, from its first event", async () => {
    files.set(
      "hermes-runs.json",
      JSON.stringify({
        "hermes-1": { "req-7": { runId: "run-7", sessionId: "session-1", at: Date.now() } },
      }),
    );
    serve({
      "GET /v1/runs/run-7/events": () =>
        sse([
          { event: "tool.started", tool: "terminal", preview: "make" },
          { event: "message.delta", delta: "Built." },
          { event: "run.completed", output: "Built." },
        ]),
    });
    const events = await resume("req-7");
    expect(calls[0].url.search).toBe("?last_seq=-1");
    expect(events[0]).toEqual({ requestId: "req-7", type: "transcript", messages: [] });
    expect(replies(events)).toEqual(["Built."]);
    expect(events.at(-1)?.type).toBe("done");
    expect(JSON.parse(files.get("hermes-runs.json")!)).toEqual({});
  });

  it("preserves unfamiliar fields on other saved runs when a run ends", async () => {
    const other = { runId: "run-8", sessionId: "session-2", at: Date.now(), cursor: { seq: 42 } };
    files.set(
      "hermes-runs.json",
      JSON.stringify({
        "hermes-1": {
          "req-7": { runId: "run-7", sessionId: "session-1", at: Date.now() },
          malformed: null,
          "req-8": other,
        },
      }),
    );
    serve({
      "GET /v1/runs/run-7/events": () => sse([{ event: "run.completed", output: "Done." }]),
    });
    expect((await resume("req-7")).at(-1)?.type).toBe("done");
    expect(JSON.parse(files.get("hermes-runs.json")!)).toEqual({ "hermes-1": { "req-8": other } });
  });

  for (const device of ["local", "remote"]) {
    for (const skew of [-5, 5]) {
      it.each(["completed", "unknown", "404", "missing", "404 missing", "no boundary"])(
        `recovers %s on ${device} with Hermes ${skew} minutes off`,
        async (state) => {
          const timestamp = Date.now() / 1000 + skew * 60;
          const previous = [
            { id: 1, role: "user", content: "Check", timestamp },
            { id: 2, role: "assistant", content: "Old", timestamp },
          ];
          const resumeFrom = {
            runId: "run-7",
            after: state === "completed" || state === "no boundary" ? undefined : 2,
          };
          if (device === "local")
            files.set(
              "hermes-runs.json",
              JSON.stringify({
                "hermes-1": { "req-7": { ...resumeFrom, sessionId: "session-1", at: Date.now() } },
              }),
            );
          serve({
            "GET /v1/runs/run-7": () =>
              Response.json(
                { status: state === "completed" ? "completed" : "unknown" },
                { status: state.startsWith("404") ? 404 : 200 },
              ),
            "GET /api/sessions/session-1/messages": () =>
              Response.json({
                data:
                  state.endsWith("missing") || state === "no boundary"
                    ? previous
                    : [
                        ...previous,
                        { id: 3, role: "user", content: "Check", timestamp },
                        { id: 4, role: "assistant", content: "New", timestamp },
                      ],
              }),
          });
          const events = await resume("req-7", device === "remote" ? resumeFrom : undefined);
          expect(JSON.stringify(events)).not.toContain("Old");
          if (state.endsWith("missing") || state === "no boundary")
            expect(events.at(-1)).toMatchObject({
              type: "error",
              message: expect.stringContaining("restarted"),
            });
          else {
            expect(JSON.stringify(events)).toContain("New");
            expect(events.at(-1)?.type).toBe("done");
          }
          expect(calls.every((c) => !c.init.method || c.init.method === "GET")).toBe(true);
        },
      );
    }
  }

  it("records the last row before sending the same prompt again", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1": () => Response.json({ status: "unknown" }),
      "GET /api/sessions/session-1/messages": () =>
        Response.json({
          data: [
            { id: 1, role: "user", content: "Check" },
            { id: 2, role: "assistant", content: "Old" },
          ],
        }),
    });
    const events = await send();
    expect(events[0]).toMatchObject({
      type: "resumePoint",
      resumeFrom: { runId: "run-1", after: 2 },
    });
    expect(events.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("restarted"),
    });
    expect(JSON.stringify(events)).not.toContain("Old");
  });

  it("reports an interrupted run when only tool work survived", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1": () => Response.json({ status: "unknown" }),
      "GET /api/sessions/session-1/messages": (url) =>
        url.searchParams.get("limit") === "1"
          ? Response.json({ data: [{ id: 2 }] })
          : Response.json({
              data: [
                { id: 2, role: "assistant", content: "Previous answer" },
                { id: 3, role: "user", content: "Check" },
                {
                  role: "assistant",
                  content: "Checking now",
                  tool_calls: [{ function: { name: "terminal" } }],
                },
              ],
            }),
    });
    expect((await send()).at(-1)).toMatchObject({
      type: "error",
      message: expect.stringContaining("restarted"),
    });
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
  });

  it.each([404, 200])("reads the session for a forgotten run (%i)", async (status) => {
    files.set(
      "hermes-runs.json",
      JSON.stringify({
        "hermes-1": {
          "req-7": { runId: "run-7", after: 0, sessionId: "session-1", at: Date.now() },
        },
      }),
    );
    serve({
      "GET /v1/runs/run-7": () => Response.json({ status: "unknown" }, { status }),
      "GET /api/sessions/session-1/messages": () =>
        Response.json({
          data: [
            { role: "user", id: 1, content: "Build it" },
            { role: "assistant", content: "", tool_calls: [{ function: { name: "terminal" } }] },
            { role: "tool", content: "ok", tool_name: "terminal" },
            { role: "assistant", content: "Built." },
          ],
        }),
    });
    const events = await resume("req-7");
    expect(
      calls.find((c) => c.url.pathname.endsWith("/messages"))?.url.searchParams.get("order"),
    ).toBe("latest");
    expect(events[1]).toMatchObject({ type: "transcript" });
    const transcript = events[1] as Extract<ChatEvent, { type: "transcript" }>;
    expect(transcript.messages.map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("is another agent's run to pick up, not this one's", async () => {
    files.set(
      "hermes-runs.json",
      JSON.stringify({
        "hermes-1": {
          "req-7": { runId: "run-7", after: 0, sessionId: "session-1", at: Date.now() },
        },
      }),
    );
    serve({
      "GET /api/sessions/session-1/messages": () =>
        Response.json({
          data: [{ role: "user", id: 1, content: "Build it" }],
        }),
    });
    const other = create("hermes-2");
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      other.resume!({ requestId: "req-7", sessionId: "session-1" }, settings, (event) =>
        events.push(event),
      ),
    );
    expect(calls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ message: "detached" });
  });

  it("shows what another device's run wrote, or waits for it", async () => {
    serve({
      "GET /v1/runs/run-2": () => Response.json({ status: "running" }),
      "GET /api/sessions/session-1/messages": () =>
        Response.json({
          data: [{ role: "user", id: 1, content: "Build it" }],
        }),
    });
    expect((await resume("req-elsewhere", { runId: "run-2", after: 0 })).at(-1)).toMatchObject({
      message: "detached",
    });
    serve({
      "GET /v1/runs/run-2": () => Response.json({ status: "completed" }),
      "GET /api/sessions/session-1/messages": () =>
        Response.json({
          data: [
            { role: "user", id: 1, content: "Build it" },
            { role: "assistant", content: "Built." },
          ],
        }),
    });
    expect(
      (await resume("req-elsewhere", { runId: "run-2", after: 0 })).map((e) => e.type),
    ).toEqual(["transcript", "done"]);
  });

  it("reconnects after 1, 3 and 8 seconds without resubmitting the turn", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const attempts: number[] = [];
      serve({
        ...started,
        "GET /v1/runs/run-1/events": () => {
          attempts.push(Date.now() - start);
          throw new Error("offline");
        },
      });
      const sending = send();
      await vi.advanceTimersByTimeAsync(12_001);
      expect(attempts).toEqual([0, 1000, 4000, 12000]);
      expect((await sending).at(-1)).toMatchObject({ type: "error", message: "detached" });
      expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
      expect(JSON.parse(files.get("hermes-runs.json")!)).toHaveProperty(["hermes-1", "req-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("interrupts reconnect backoff on shutdown and leaves the run resumable", async () => {
    vi.useFakeTimers();
    try {
      serve({
        ...started,
        "GET /v1/runs/run-1/events": () => {
          throw new Error("offline");
        },
      });
      const sending = send();
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.filter((c) => c.url.pathname.endsWith("/events"))).toHaveLength(1);
      hermes.shutdown();
      await vi.advanceTimersByTimeAsync(1);
      expect((await sending).at(-1)).toMatchObject({ type: "error", message: "detached" });
      expect(vi.getTimerCount()).toBe(0);
      expect(JSON.parse(files.get("hermes-runs.json")!)).toHaveProperty(["hermes-1", "req-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets a run the user cancelled while waiting to reconnect", async () => {
    vi.useFakeTimers();
    try {
      serve({
        ...started,
        "GET /v1/runs/run-1/events": () => {
          throw new Error("offline");
        },
      });
      const sending = send();
      await vi.advanceTimersByTimeAsync(1);
      hermes.cancel("req-1");
      await vi.advanceTimersByTimeAsync(1);
      expect((await sending).at(-1)).toMatchObject({ type: "error", message: "cancelled" });
      expect(calls.filter((c) => c.url.pathname.endsWith("/stop"))).toHaveLength(1);
      expect(JSON.parse(files.get("hermes-runs.json")!)).toEqual({});
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a run go on when the app closes", async () => {
    serve({
      ...started,
      "GET /v1/runs/run-1/events": (_url, init) =>
        new Response(
          new ReadableStream({
            start: (stream) =>
              init.signal?.addEventListener("abort", () => stream.error(new Error("aborted"))),
          }),
        ),
    });
    const sending = send();
    await vi.waitFor(() => expect(calls.at(-1)?.url.pathname).toBe("/v1/runs/run-1/events"));
    hermes.shutdown();
    const events = await sending;
    expect(events.at(-1)).toMatchObject({ type: "error", message: "detached" });
    expect(calls.some((c) => c.url.pathname.endsWith("/stop"))).toBe(false);
    expect(JSON.parse(files.get("hermes-runs.json")!)).toMatchObject({
      "hermes-1": { "req-1": { runId: "run-1" } },
    });
  });
});

describe("Scheduled runs that come to Otter", () => {
  const now = Date.now() / 1000;
  const jobs = [
    { id: "a1b2c3", name: "Morning brief", deliver: "local", schedule_display: "0 9 * * *" },
    { id: "d4e5f6", name: "Alerts", deliver: "telegram" },
  ];
  const run = (id: string, title: string, ended: number | null = now - 60) => ({
    id,
    source: "cron",
    title,
    started_at: now - 120,
    ended_at: ended,
    end_reason: ended ? "cron_complete" : null,
  });
  const replyTo = (id: string) => (id === "local-quiet" ? "[SILENT]" : `Report ${id}`);
  const commentary = (id: string) =>
    id === "local-quiet" ? [{ role: "assistant", content: "Checking your inbox." }] : [];

  function watch(
    sessions: ReturnType<typeof run>[],
    watched: string[] = [],
    options: Partial<HermesSettings> = {},
  ) {
    serve({
      "GET /api/sessions": (url) =>
        Response.json({ data: url.searchParams.get("source") === "cron" ? sessions : [] }),
      "GET /api/jobs": () => Response.json({ jobs }),
      ...Object.fromEntries(
        sessions.map((s) => [
          `GET /api/sessions/${s.id}/messages`,
          () =>
            Response.json({
              data: [
                { role: "user", content: "[IMPORTANT: You are running as a scheduled cron job.]" },
                ...commentary(s.id),
                { role: "assistant", content: replyTo(s.id) },
              ],
            }),
        ]),
      ),
    });
    const runs: AgentRun[] = [];
    current.settings = { ...settings, ...options };
    hermes.watch!(
      { ...settings, ...options },
      watched.map((id) => ({ id, since: 0 })),
      (r) => runs.push(r),
    );
    return runs;
  }

  it("coalesces relay hints and stops in-flight reads when the provider closes", async () => {
    vi.useFakeTimers();
    try {
      current.settings = settings;
      const signals: AbortSignal[] = [];
      const pending: Route = (_url, init) =>
        new Promise((_, reject) => {
          signals.push(init.signal!);
          init.signal!.addEventListener("abort", () => reject(new Error("stopped")));
        });
      serve({ "GET /api/sessions": pending, "GET /api/jobs": pending });
      const started = vi.fn();
      hermes.watch!(settings, [], started);
      await vi.advanceTimersByTimeAsync(1);
      for (let i = 0; i < 20; i++) hermes.delivered!(settings);
      expect(signals).toHaveLength(4);
      hermes.shutdown();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(signals).toHaveLength(4);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(started).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a chat for each finished run of a job that keeps its results", async () => {
    const runs = watch(
      [
        run("cron_a1b2c3_20261109_090000", "Morning brief · Nov 09 09:00"),
        run("local-abc", "Morning brief · Nov 08 09:00"),
        run("local-running", "Morning brief · Nov 09 10:00", null),
        run("local-quiet", "Morning brief · Nov 07 09:00"),
        run("local-telegram", "Alerts · Nov 09 09:00"),
        run("local-old", "Morning brief · Nov 01 09:00", now - 9 * 86_400),
        run("local-shown", "Morning brief · Nov 06 09:00"),
      ],
      ["local-shown"],
    );
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs.map((r) => r.sessionId)).toEqual(["cron_a1b2c3_20261109_090000", "local-abc"]);
    expect(runs[0]).toMatchObject({
      requestId: "delivered:cron_a1b2c3_20261109_090000",
      chat: { title: expect.stringMatching(/^Morning brief · /) },
      delivery: {
        kind: "automation",
        jobId: "a1b2c3",
        name: "Morning brief",
        schedule: "0 9 * * *",
      },
    });
  });

  it("leaves a job's results on Hermes when Otter was told to", async () => {
    const runs = watch([run("local-muted", "Morning brief · Nov 09 09:00")], [], {
      mutedJobs: "a1b2c3",
    });
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runs).toEqual([]);
  });

  it("is that run's reply in its chat, without the prompt Hermes sent it", async () => {
    serve({
      "GET /api/sessions/local-abc/messages": () =>
        Response.json({
          data: [
            { role: "user", content: "[IMPORTANT: scheduled]" },
            { role: "assistant", content: "Good morning." },
          ],
        }),
    });
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      hermes.resume!({ requestId: "delivered:local-abc", sessionId: "local-abc" }, settings, (e) =>
        events.push(e),
      ),
    );
    expect(events).toEqual([
      {
        requestId: "delivered:local-abc",
        type: "transcript",
        messages: [{ role: "assistant", text: "Good morning." }],
      },
      { requestId: "delivered:local-abc", type: "done", responseId: null },
    ]);
  });
});

describe("What Hermes sends to Otter", () => {
  const now = Date.now() / 1000;
  const jobs = [
    { id: "a1b2c3", name: "Morning brief", deliver: "otter", schedule_display: "0 9 * * *" },
  ];

  it("starts a chat for what its plugin delivered", async () => {
    serve({
      "GET /api/sessions": (url) =>
        Response.json({
          data:
            url.searchParams.get("source") === "otter"
              ? [
                  { id: "otter-1", source: "otter", title: "Morning brief #3", last_active: now },
                  { id: "otter-2", source: "otter", title: "Hermes #2", last_active: now },
                ]
              : [],
        }),
      "GET /api/jobs": () => Response.json({ jobs }),
      "GET /api/sessions/otter-1/messages": () =>
        Response.json({ data: [{ id: 1, role: "assistant", content: "Three new threads." }] }),
      "GET /api/sessions/otter-2/messages": () =>
        Response.json({ data: [{ id: 1, role: "assistant", content: "The build finished." }] }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    hermes.watch!(settings, [], (r) => runs.push(r));
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[0]).toMatchObject({
      sessionId: "otter-1",
      requestId: "delivered:otter-1",
      chat: { title: expect.stringMatching(/^Morning brief · /) },
      delivery: { kind: "automation", jobId: "a1b2c3", name: "Morning brief" },
    });
    expect(runs[1]).toMatchObject({
      chat: { title: expect.stringMatching(/^Hermes · /) },
      delivery: { kind: "message", from: "Hermes" },
    });
  });

  it("shows what it wrote into a chat on its own, not the replies to your messages", async () => {
    let rows = [
      { id: 7, role: "user", content: "Watch the build" },
      { id: 8, role: "assistant", content: "Watching." },
    ];
    let active = now;
    serve({
      "GET /api/sessions": (url) =>
        Response.json({
          data: url.searchParams.get("source") ? [] : [{ id: "chat-1", last_active: active }],
        }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
      "GET /api/sessions/chat-1/messages": () => Response.json({ data: rows }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    const reads: string[] = [];
    const order: string[] = [];
    const watch = (cursor?: string) =>
      hermes.watch!(
        settings,
        [{ id: "chat-1", since: 0, ...(cursor && { cursor }) }],
        (r) => {
          order.push("started");
          runs.push(r);
        },
        (_id, at) => {
          order.push("read");
          reads.push(at);
        },
      );
    watch();
    await vi.waitFor(() => expect(reads).toEqual(["8"]));
    expect(runs).toEqual([]);

    rows = [...rows, { id: 9, role: "assistant", content: "The build passed." }];
    active += 60;
    hermes.delivered!(settings);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]).toMatchObject({
      sessionId: "chat-1",
      requestId: "delivered:chat-1@8",
      delivery: { kind: "message", from: "Hermes" },
    });
    expect(reads).toEqual(["8", "9"]);
    expect(order).toEqual(["read", "started", "read"]);

    rows = [
      ...rows,
      { id: 10, role: "user", content: "Thanks" },
      { id: 11, role: "assistant", content: "Any time." },
    ];
    active += 60;
    hermes.delivered!(settings);
    await vi.waitFor(() => expect(reads).toEqual(["8", "9", "11"]));
    expect(runs).toHaveLength(1);

    const events: ChatEvent[] = [];
    await Effect.runPromise(
      hermes.resume!({ requestId: "delivered:chat-1@8", sessionId: "chat-1" }, settings, (e) =>
        events.push(e),
      ),
    );
    expect(events[0]).toMatchObject({
      type: "transcript",
      messages: [{ role: "assistant", text: "The build passed." }],
    });
  });

  it("follows a chat read up to message 0 from there", async () => {
    serve({
      "GET /api/sessions": (url) =>
        Response.json({
          data: url.searchParams.get("source") ? [] : [{ id: "chat-1", last_active: now }],
        }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
      "GET /api/sessions/chat-1/messages": () =>
        Response.json({ data: [{ id: 1, role: "assistant", content: "The build passed." }] }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    hermes.watch!(settings, [{ id: "chat-1", since: 0, cursor: "0" }], (r) => runs.push(r));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]).toMatchObject({ requestId: "delivered:chat-1@0" });
  });

  it("tells a delivery right after your turn from the turn itself", async () => {
    // The delivery is in before the turn has said it's done.
    const rows = [
      { id: 10, role: "user", content: "Check" },
      { id: 11, role: "assistant", content: "Done." },
      { id: 12, role: "assistant", content: "Also: the deploy finished." },
    ];
    let active = now;
    serve({
      ...started,
      "GET /v1/runs/run-1/events": () => sse([{ event: "run.completed", output: "Done." }]),
      "GET /api/sessions": (url) =>
        Response.json({
          data: url.searchParams.get("source") ? [] : [{ id: "session-1", last_active: active }],
        }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
      "GET /api/sessions/session-1/messages": (url) =>
        Response.json({ data: url.searchParams.get("limit") === "1" ? rows.slice(-1) : rows }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    const reads: string[] = [];
    hermes.watch!(
      settings,
      [{ id: "session-1", since: Number.MAX_SAFE_INTEGER }],
      (r) => runs.push(r),
      (_id, at) => reads.push(at),
    );
    await send();
    active += 60;
    hermes.watch!(
      settings,
      [{ id: "session-1", since: Date.now(), cursor: "9" }],
      (r) => runs.push(r),
      (_id, at) => reads.push(at),
    );
    hermes.delivered!(settings);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].requestId).toBe("delivered:session-1@11");
  });

  it("catches a chat it hasn't read yet up on what came after its last turn", async () => {
    const since = Date.now() - 60_000;
    serve({
      "GET /api/sessions": (url) =>
        Response.json({
          data: url.searchParams.get("source") ? [] : [{ id: "chat-2", last_active: now }],
        }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
      "GET /api/sessions/chat-2/messages": () =>
        Response.json({
          data: [
            { id: 3, role: "user", content: "Hi", timestamp: since / 1000 - 30 },
            { id: 4, role: "assistant", content: "Hello.", timestamp: since / 1000 - 20 },
            { id: 5, role: "assistant", content: "Your report is ready.", timestamp: now },
          ],
        }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    hermes.watch!(settings, [{ id: "chat-2", since }], (r) => runs.push(r));
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0].requestId).toBe("delivered:chat-2@4");
  });

  it("takes a newer message of yours from another of Hermes's apps for a turn", async () => {
    const since = Date.now() - 60_000;
    serve({
      "GET /api/sessions": (url) =>
        Response.json({
          data: url.searchParams.get("source") ? [] : [{ id: "chat-3", last_active: now }],
        }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
      "GET /api/sessions/chat-3/messages": () =>
        Response.json({
          data: [
            { id: 3, role: "user", content: "From the CLI", timestamp: now - 5 },
            { id: 4, role: "assistant", content: "Answered there.", timestamp: now },
          ],
        }),
    });
    current.settings = settings;
    const runs: AgentRun[] = [];
    const reads: string[] = [];
    hermes.watch!(
      settings,
      [{ id: "chat-3", since }],
      (r) => runs.push(r),
      (_id, at) => reads.push(at),
    );
    await vi.waitFor(() => expect(reads).toEqual(["4"]));
    expect(runs).toEqual([]);
  });
});

describe("The sessions listed", () => {
  const row = (id: string, source: string, lastActive: number) => ({
    id,
    source,
    title: id,
    last_active: lastActive,
  });
  const sessions = [
    row("chat-old", "api_server", 100),
    row("slack-dm", "slack", 400),
    row("delivered", "otter", 300),
    row("chat-new", "api_server", 500),
    row("cron-run", "cron", 600),
  ];
  beforeEach(() =>
    serve({
      "GET /api/sessions": (url) => {
        const source = url.searchParams.get("source");
        return Response.json({
          data: sessions
            .filter((s) => !source || s.source === source)
            .sort((a, b) => b.last_active - a.last_active)
            .slice(0, Number(url.searchParams.get("limit"))),
        });
      },
    }),
  );

  it("are Otter's own, newest first: the chats started here and what Hermes sent", async () => {
    expect(hermes.otherSessions).toBe(true);
    expect((await Effect.runPromise(hermes.listSessions(settings, 2))).map((s) => s.id)).toEqual([
      "chat-new",
      "delivered",
    ]);
    expect(calls.map((c) => c.url.search).sort()).toEqual([
      "?source=api_server&limit=2",
      "?source=otter&limit=2",
    ]);
    expect((await Effect.runPromise(hermes.listSessions(settings, 10))).map((s) => s.id)).toEqual([
      "chat-new",
      "delivered",
      "chat-old",
    ]);
  });

  it("are every one when asked for those from elsewhere", async () => {
    expect(
      (await Effect.runPromise(hermes.listSessions(settings, 10, true))).map((s) => s.id),
    ).toEqual(["cron-run", "chat-new", "slack-dm", "delivered", "chat-old"]);
    expect(calls.map((c) => c.url.search)).toEqual(["?limit=10"]);
  });
});

it("explains a blocked browser edit without retrying the write", async () => {
  setPlatform({ ...platform, kind: "web" });
  const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetch);
  await expect(
    Effect.runPromise(hermes.retitle!(settings, "session-1", { title: "Trip" })),
  ).rejects.toThrow("PATCH");
  expect(fetch).toHaveBeenCalledTimes(1);
});
