import { z } from "zod";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import { randomBytes } from "node:crypto";
import http from "node:http";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
  OTTER_TOOLS_SERVER,
  agentTools,
  backendCache,
  cancelToolApprovals,
  readJson,
  runAgentTool,
  writeJson,
  type ToolCaller,
} from "@otter/core";
import { asError, attempt, evaluate } from "@otter/shared/effects";

import { appInfo } from "../../backend-protocol.ts";
import { logger } from "../../logger.ts";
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

const PORT_FILE = "mcp-server.json";
const CLOSED = "The MCP server has closed.";
type Chat = { caller: ToolCaller; controller: AbortController };
type Host = {
  listener?: ReturnType<typeof start>;
  closing?: Promise<void>;
};
const host = backendCache<Host>(() => ({}));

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
) {
  const { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema } =
    sdk;
  const pending = new Set<Fiber.Fiber<unknown, Error>>();
  const server = new Server(
    { name: "Otter", version: appInfo().version },
    { capabilities: { tools: {} }, instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    lifetime.throwIfAborted();
    const tools = agentTools(caller).map((tool) => ({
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
    const running = Effect.runFork(
      attempt(() =>
        runAgentTool(caller, request.params.name, request.params.arguments ?? {}, active),
      ),
    );
    pending.add(running);
    running.addObserver(() => pending.delete(running));
    const { text, image, isError } = await Effect.runPromise(Fiber.join(running));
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
  return { server, transport, pending };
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
  const { server, transport } = yield* Effect.acquireRelease(
    evaluate(() =>
      mcpServer(
        sdk,
        caller,
        chat ? undefined : connectedAgentInstructions(caller.access?.() ?? "full-access"),
        request.signal,
      ),
    ),
    ({ server, transport, pending }) =>
      // The SDK cancels handlers on close, but accepted writes can outlive it.
      attempt(() => server.close()).pipe(
        Effect.catch((error) => {
          logger.info("agent", "mcp server cleanup failed", { error: String(error) });
          return server.transport ? Effect.promise(() => transport.close()) : Effect.void;
        }),
        Effect.ensuring(Effect.suspend(() => Fiber.awaitAll([...pending]))),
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

function listen(port: number) {
  return Effect.callback<http.Server, Error>((resume) => {
    const server = http.createServer();
    const onError = (error: NodeJS.ErrnoException) => {
      if (!port || (error.code !== "EADDRINUSE" && error.code !== "EACCES")) {
        resume(Effect.fail(error));
        return;
      }
      logger.info("agent", "mcp port taken, moving", { port });
      port = 0;
      server.listen(port, "127.0.0.1");
    };
    server.on("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      resume(Effect.succeed(server));
    });
    server.listen(port, "127.0.0.1");
  });
}

function close(server: http.Server) {
  return Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
    server.closeAllConnections();
  });
}

function start(state: Host) {
  const controller = new AbortController();
  const ready = Deferred.makeUnsafe<string, Error>();
  const chats = new Map<string, Chat>();
  controller.signal.addEventListener(
    "abort",
    () => {
      for (const chat of chats.values()) revoke(chat);
      chats.clear();
    },
    { once: true },
  );
  const lifetime = Effect.gen(function* () {
    const configuration = z
      .looseObject({ port: z.number().catch(0) })
      .safeParse(yield* attempt(() => readJson<unknown>(PORT_FILE))).data;
    const saved = configuration?.port ?? 0;
    if (state !== host()) return yield* Effect.fail(new Error(CLOSED));
    const run = yield* FiberSet.makeRuntime();
    const preferred = Number.isInteger(saved) && saved > 0 && saved <= 65535 ? saved : 0;
    const server = yield* Effect.acquireRelease(listen(preferred), close);
    const address = server.address();
    if (!address || typeof address === "string" || state !== host())
      return yield* Effect.fail(new Error(CLOSED));
    const { port } = address;
    let active = false;
    server.on("error", (error) => {
      logger.info("agent", "mcp listener failed", { error: String(error) });
      controller.abort();
    });
    server.on("request", (req, res) => {
      if (!active || controller.signal.aborted || state !== host()) {
        res.writeHead(503).end();
        return;
      }
      const request = new AbortController();
      run(handle(req, res, chats, request), { signal: request.signal });
    });
    if (port !== saved)
      yield* Effect.uninterruptible(
        attempt(() => writeJson(PORT_FILE, { ...configuration, port })),
      );
    if (state !== host() || controller.signal.aborted) return yield* Effect.fail(new Error(CLOSED));
    active = true;
    logger.info("agent", "mcp server listening", { port });
    Deferred.doneUnsafe(ready, Effect.succeed(`http://127.0.0.1:${port}/mcp`));
    yield* Effect.never;
  });
  const stopped = Effect.runFork(
    Effect.scoped(lifetime).pipe(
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
    ),
    { signal: controller.signal },
  );
  return { chats, controller, stopped, url: Deferred.await(ready) };
}

function listener() {
  const state = host();
  if (state.closing || state.listener?.controller.signal.aborted) throw new Error(CLOSED);
  return (state.listener ??= start(state));
}

export const serverUrl = evaluate(listener).pipe(Effect.flatMap((current) => current.url));

function revoke(chat: Chat) {
  if (chat.controller.signal.aborted) return;
  chat.controller.abort();
  cancelToolApprovals(chat.caller);
}

export function closeMcpServer(): Promise<void> {
  const state = host();
  if (state.closing) return state.closing;
  const current = state.listener;
  state.closing = Effect.runPromise(
    Effect.all([current ? Fiber.await(current.stopped) : Effect.void, closeAgentCallers], {
      concurrency: "unbounded",
      discard: true,
    }),
  ).finally(() => {
    state.closing = undefined;
  });
  current?.controller.abort();
  return state.closing;
}

export function toolAccess(caller: Omit<ToolCaller, "files">): Promise<ToolAccess> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const current = yield* evaluate(listener);
      const url = yield* current.url;
      if (host().listener !== current || current.controller.signal.aborted)
        return yield* Effect.fail(new Error(CLOSED));
      const token = randomBytes(32).toString("base64url");
      const chat = { caller: { ...caller, files: deviceFiles }, controller: new AbortController() };
      current.chats.set(token, chat);
      return {
        url,
        headers: { Authorization: `Bearer ${token}` },
        cancelApprovals: () => {
          if (!chat.controller.signal.aborted) cancelToolApprovals(chat.caller);
        },
        revoke() {
          current.chats.delete(token);
          revoke(chat);
        },
      };
    }),
  );
}
