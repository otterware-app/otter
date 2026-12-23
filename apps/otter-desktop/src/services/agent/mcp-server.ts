import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import { randomBytes } from "node:crypto";
import type http from "node:http";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
  OTTER_TOOLS_SERVER,
  agentTools,
  backendState,
  BackendScope,
  bindCallback,
  cancelToolApprovals,
  readJson,
  runAgentTool,
  writeJson,
  type ToolCaller,
} from "@otter/core";
import { asError, attempt, evaluate } from "@otter/shared/effects";

import { appInfo } from "../../backend-protocol.ts";
import { logger } from "../../logger.ts";
import { close, listen } from "../loopback-server.ts";
import { agentCaller, closeAgentCallers } from "./connected-agents.ts";
import { connectedAgentInstructions } from "./instructions.ts";
import { deviceFiles } from "./local.ts";

export const MCP_SERVER_NAME = OTTER_TOOLS_SERVER;

export type ToolAccess = {
  url: string;
  headers: { Authorization: string };
  cancelApprovals(): void;
  revoke(): void;
};

const portFile = S.StructWithRest(
  S.Struct({
    port: S.Finite.pipe(
      S.withDecodingDefault(Effect.succeed(0)),
      S.catchDecoding(() => Effect.succeed(Option.some(0))),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readConfiguration = S.decodeUnknownOption(portFile);
const PORT_FILE = "mcp-server.json";
const CLOSED = "The MCP server has closed.";
type Chat = { caller: ToolCaller; controller: AbortController };
type Host = {
  listener?: Effect.Success<ReturnType<typeof start>>;
  closing?: Deferred.Deferred<void>;
};
const host = backendState<Host>(() => ({}));

async function loadMcpSdk() {
  const [
    { Server },
    { StreamableHTTPServerTransport },
    { CallToolRequestSchema, ListToolsRequestSchema },
  ] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);
  return { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema };
}

function mcpServer(
  sdk: Awaited<ReturnType<typeof loadMcpSdk>>,
  caller: ToolCaller,
  instructions: string | undefined,
  lifetime: AbortSignal,
  run: <A>(work: Effect.Effect<A, Error>) => Promise<A>,
) {
  const { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema } =
    sdk;
  const server = new Server(
    { name: "Otter", version: appInfo().version },
    { capabilities: { tools: {} }, instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    lifetime.throwIfAborted();
    const tools = (await run(Effect.suspend(() => agentTools(caller)))).map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      annotations: {
        readOnlyHint: Boolean(tool.readOnly),
        destructiveHint: Boolean(tool.permanent),
        openWorldHint: false,
      },
    }));
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const active = AbortSignal.any([lifetime, signal]);
    active.throwIfAborted();
    const { text, image, isError } = await run(
      Effect.suspend(() =>
        runAgentTool(caller, request.params.name, request.params.arguments ?? {}, active),
      ),
    );
    return {
      content: image
        ? [{ type: "image", data: image.image, mimeType: image.mimeType }]
        : [{ type: "text", text }],
      isError,
    };
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  return { server, transport };
}

const serve = Effect.fn("Mcp.request")(function* (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  chats: Map<string, Chat>,
  request: AbortController,
) {
  // Only this Mac's agents: a web page reaching the port through DNS rebinding names its own host.
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? "")) {
    res.writeHead(403).end();
    return;
  }
  if (URL.parse(req.url ?? "/", "http://localhost")?.pathname !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const chat = token ? chats.get(token) : undefined;
  const agent = token && !chat ? yield* agentCaller(token) : null;
  const caller = chat?.caller ?? agent;
  const permission = chat?.controller.signal ?? agent?.signal;
  if (!caller || !permission || permission.aborted) {
    res.writeHead(401).end();
    return;
  }
  const stop = () => request.abort();
  permission.addEventListener("abort", stop, { once: true });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => permission.removeEventListener("abort", stop)),
  );
  const sdk = yield* attempt(loadMcpSdk);
  const pending = yield* FiberSet.make();
  const run = yield* FiberSet.runtimePromise(pending)();
  const { server, transport } = yield* Effect.acquireRelease(
    evaluate(() =>
      mcpServer(
        sdk,
        caller,
        chat ? undefined : connectedAgentInstructions(caller.access?.() ?? "full-access"),
        request.signal,
        run,
      ),
    ),
    ({ server, transport }) =>
      // The SDK cancels handlers on close, but accepted writes can outlive it.
      attempt(() => server.close()).pipe(
        Effect.catch((error) => {
          logger.info("agent", "mcp server cleanup failed", { error: String(error) });
          return server.transport ? Effect.promise(() => transport.close()) : Effect.void;
        }),
        Effect.ensuring(FiberSet.awaitEmpty(pending)),
      ),
  );
  yield* attempt(() => server.connect(transport));
  yield* attempt(() => transport.handleRequest(req, res));
  if (!res.writableEnded && !res.destroyed) yield* Effect.never;
});

function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  chats: Map<string, Chat>,
  request: AbortController,
) {
  const stop = () => request.abort();
  res.once("close", stop);
  return serve(req, res, chats, request).pipe(
    Effect.scoped,
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        if (Cause.hasInterruptsOnly(cause)) return;
        logger.info("agent", "mcp request failed", { error: String(Cause.squash(cause)) });
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        res.off("close", stop);
        if (!res.writableEnded) res.destroy();
      }),
    ),
  );
}

const start = Effect.fnUntraced(function* (state: Host) {
  const controller = new AbortController();
  const ready = Deferred.makeUnsafe<string, Error>();
  const chats = new Map<string, Chat>();
  controller.signal.addEventListener(
    "abort",
    bindCallback(() => {
      for (const chat of chats.values()) revoke(chat);
      chats.clear();
    }),
    { once: true },
  );
  const lifetime = Effect.gen(function* () {
    const configuration = Option.getOrUndefined(
      readConfiguration(yield* readJson<unknown>(PORT_FILE)),
    );
    const saved = configuration?.port ?? 0;
    if (state !== (yield* host)) return yield* Effect.fail(new Error(CLOSED));
    const run = yield* FiberSet.makeRuntime();
    const preferred = Number.isInteger(saved) && saved > 0 && saved <= 65535 ? saved : 0;
    const moving = () => logger.info("agent", "mcp port taken, moving", { port: preferred });
    const server = yield* Effect.acquireRelease(listen(preferred, moving), close);
    const address = server.address();
    if (!address || typeof address === "string" || state !== (yield* host))
      return yield* Effect.fail(new Error(CLOSED));
    const { port } = address;
    let active = false;
    server.on("error", (error) => {
      logger.info("agent", "mcp listener failed", { error: String(error) });
      controller.abort();
    });
    server.on(
      "request",
      bindCallback((req: http.IncomingMessage, res: http.ServerResponse) => {
        if (!active || controller.signal.aborted || state !== host.current()) {
          res.writeHead(503).end();
          return;
        }
        const request = new AbortController();
        run(handle(req, res, chats, request), { signal: request.signal });
      }),
    );
    if (port !== saved)
      yield* Effect.uninterruptible(writeJson(PORT_FILE, { ...configuration, port }));
    if (state !== (yield* host) || controller.signal.aborted)
      return yield* Effect.fail(new Error(CLOSED));
    active = true;
    logger.info("agent", "mcp server listening", { port });
    Deferred.doneUnsafe(ready, Effect.succeed(`http://127.0.0.1:${port}/mcp`));
    yield* Effect.never;
  });
  const listening = lifetime.pipe(
    Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
    Effect.scoped,
    Effect.onExit((exit) =>
      Effect.sync(() => {
        if (state.listener?.controller === controller) state.listener = undefined;
        const failure =
          !controller.signal.aborted && Exit.isFailure(exit)
            ? asError(Cause.squash(exit.cause))
            : new Error(CLOSED);
        Deferred.doneUnsafe(ready, Effect.fail(failure));
      }),
    ),
    Effect.interruptible,
  );
  const scope = yield* BackendScope;
  const stopped = yield* scope ? Effect.forkIn(listening, scope) : Effect.forkDetach(listening);
  controller.signal.addEventListener("abort", () => stopped.interruptUnsafe(), { once: true });
  return { chats, controller, stopped, url: Deferred.await(ready) };
});

const listener = Effect.gen(function* () {
  const state = yield* host;
  if (state.closing || state.listener?.controller.signal.aborted)
    return yield* Effect.fail(new Error(CLOSED));
  return (state.listener ??= yield* start(state));
}).pipe(Effect.uninterruptible);

export const serverUrl = Effect.flatMap(listener, (current) => current.url);

function revoke(chat: Chat) {
  if (chat.controller.signal.aborted) return;
  chat.controller.abort();
  cancelToolApprovals(chat.caller);
}

export const closeMcpServer = Effect.gen(function* () {
  const state = yield* host;
  if (state.closing) return yield* Deferred.await(state.closing);
  const closing = (state.closing = Deferred.makeUnsafe<void>());
  const current = state.listener;
  current?.controller.abort();
  yield* Effect.all([current ? Fiber.await(current.stopped) : Effect.void, closeAgentCallers], {
    concurrency: "unbounded",
    discard: true,
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        state.closing = undefined;
        Deferred.doneUnsafe(closing, Effect.void);
      }),
    ),
  );
}).pipe(Effect.uninterruptible);

export function toolAccess(caller: Omit<ToolCaller, "files">): Effect.Effect<ToolAccess, Error> {
  return Effect.gen(function* () {
    const current = yield* listener;
    const url = yield* current.url;
    if ((yield* host).listener !== current || current.controller.signal.aborted)
      return yield* Effect.fail(new Error(CLOSED));
    const token = randomBytes(32).toString("base64url");
    const chat = { caller: { ...caller, files: deviceFiles }, controller: new AbortController() };
    current.chats.set(token, chat);
    return {
      url,
      headers: { Authorization: `Bearer ${token}` },
      cancelApprovals: bindCallback(() => {
        if (!chat.controller.signal.aborted) cancelToolApprovals(chat.caller);
      }),
      revoke: bindCallback(() => {
        current.chats.delete(token);
        revoke(chat);
      }),
    };
  });
}
