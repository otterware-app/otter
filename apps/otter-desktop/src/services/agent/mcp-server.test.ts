import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Effect from "effect/Effect";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  agentTools,
  backendState,
  hostLayer,
  cancelToolApprovals,
  runAgentTool,
  type ToolCaller,
} from "@otter/core";
import { setTestHost, type Platform } from "@otter/core/testing";
import { addAgent, listAgents, removeAgent, setAgentAccess } from "./connected-agents.ts";
import { closeMcpServer, serverUrl, toolAccess } from "./mcp-server.ts";

vi.mock("@otter/core", async (original) => ({
  ...(await original<typeof import("@otter/core")>()),
  agentTools: vi.fn(() => Effect.succeed([])),
  cancelToolApprovals: vi.fn(),
  runAgentTool: vi.fn(),
}));
vi.mock("../../backend-protocol.ts", () => ({ appInfo: () => ({ version: "1.0.0" }) }));
vi.mock("../../logger.ts", () => ({ logger: { info: vi.fn() } }));

const caller: ToolCaller = { mode: () => "full-access", turn: () => null };
const portFile = "mcp-server.json";

function fixture(data = new Map<string, string>()) {
  const files = {
    read: vi.fn(async (name: string) => {
      const text = data.get(name);
      return text ? new TextEncoder().encode(text) : null;
    }),
    write: vi.fn(async (name: string, value: string) => {
      data.set(name, value);
    }),
  };
  setTestHost({ files } as unknown as Platform);
  return { files, data };
}

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

function invoke(
  url: string,
  headers: { Authorization: string },
  method = "tools/list",
  signal?: AbortSignal,
) {
  return fetch(url, {
    method: "POST",
    headers: {
      ...headers,
      Connection: "close",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: method === "tools/call" ? { name: "test" } : {},
    }),
    signal,
  });
}

afterEach(async () => {
  await Effect.runPromise(closeMcpServer);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("shares one listener, revokes old chat tokens and keeps installed credentials on restart", async () => {
  const { files, data } = fixture();
  const [url, chat] = await Promise.all([
    Effect.runPromise(serverUrl),
    Effect.runPromise(toolAccess(caller)),
  ]);
  expect(files.write).toHaveBeenCalledTimes(1);
  expect(chat.url).toBe(url);
  expect(new URL(url).hostname).toBe("127.0.0.1");
  expect(await (await invoke(url, chat.headers)).json()).toMatchObject({ result: { tools: [] } });
  const token = { Authorization: `Bearer ${await Effect.runPromise(addAgent("Editor", "safe"))}` };
  expect((await invoke(url, token)).status).toBe(200);
  await Effect.runPromise(closeMcpServer);
  chat.revoke();
  expect(cancelToolApprovals).toHaveBeenCalledTimes(1);
  const reopened = await Effect.runPromise(serverUrl);
  expect(reopened).toBe(url);
  expect((await invoke(reopened, chat.headers)).status).toBe(401);
  expect((await invoke(reopened, token)).status).toBe(200);
  await Effect.runPromise(closeMcpServer);
  fixture(data);
  expect((await invoke(await Effect.runPromise(serverUrl), token)).status).toBe(200);
  await Effect.runPromise(closeMcpServer);
  fixture();
  expect((await invoke(await Effect.runPromise(serverUrl), token)).status).toBe(401);
});

it("stops a pending startup before a delayed port read can bind a new listener", async () => {
  const { files } = fixture();
  const read = gate();
  files.read.mockImplementationOnce(async () => {
    await read.wait;
    return null;
  });
  const opening = expect(Effect.runPromise(toolAccess(caller))).rejects.toThrow(/closed/);
  await vi.waitFor(() => expect(files.read).toHaveBeenCalledWith(portFile));
  const stopping = Effect.runPromise(closeMcpServer);
  await Promise.all([stopping, opening]);
  read.release();
  await Effect.runPromise(serverUrl);
  expect(files.read).toHaveBeenCalledTimes(2);
  expect(files.write).toHaveBeenCalledTimes(1);
});

it("releases a bound port if saving it fails, then recovers on retry", async () => {
  const { files, data } = fixture();
  let port = 0;
  files.write.mockImplementationOnce(async (_name, text) => {
    port = JSON.parse(text).port;
    throw new Error("disk full");
  });
  await expect(Effect.runPromise(serverUrl)).rejects.toThrow("disk full");
  expect(port).toBeGreaterThan(0);
  data.set(portFile, JSON.stringify({ port }));
  expect(new URL(await Effect.runPromise(serverUrl)).port).toBe(String(port));
  expect(files.write).toHaveBeenCalledTimes(1);
});

it("finishes an accepted port write without publishing a listener after shutdown", async () => {
  const { files, data } = fixture();
  const started = gate();
  const writing = gate();
  files.write.mockImplementationOnce(async (name, value) => {
    started.release();
    await writing.wait;
    data.set(name, value);
  });
  const opening = expect(Effect.runPromise(serverUrl)).rejects.toThrow(/closed/);
  await started.wait;
  let stopped = false;
  const closing = Effect.runPromise(closeMcpServer).then(() => {
    stopped = true;
  });
  const concurrent = Effect.runPromise(closeMcpServer);
  try {
    await expect(Effect.runPromise(serverUrl)).rejects.toThrow(/closed/);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
  } finally {
    writing.release();
    await Promise.all([closing, concurrent, opening]);
  }
  expect(new URL(await Effect.runPromise(serverUrl)).port).toBe(
    String(JSON.parse(data.get(portFile)!).port),
  );
  expect(files.write).toHaveBeenCalledTimes(1);
});

it("moves to a free port when another process holds the saved one and closes incomplete requests", async () => {
  const other = createServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  try {
    const address = other.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback");
    const { data } = fixture();
    data.set(portFile, JSON.stringify({ port: address.port }));
    const port = Number(new URL(await Effect.runPromise(serverUrl)).port);
    expect(port).not.toBe(address.port);
    expect(JSON.parse(data.get(portFile)!)).toEqual({ port });
    const socket = createConnection(port, "127.0.0.1");
    await once(socket, "connect");
    socket.write("POST /mcp HTTP/1.1\r\n");
    const closed = once(socket, "close").catch((error: NodeJS.ErrnoException) => {
      expect(error.code).toBe("ECONNRESET");
    });
    await Effect.runPromise(closeMcpServer);
    await closed;
    expect(socket.destroyed).toBe(true);
  } finally {
    other.close();
  }
});

it("cancels a request when the persisted permission changes or the token is revoked", async () => {
  fixture();
  const url = await Effect.runPromise(serverUrl);
  const token = { Authorization: `Bearer ${await Effect.runPromise(addAgent("Editor", "safe"))}` };
  const [{ id }] = await Effect.runPromise(listAgents);
  for (const change of [
    () => Effect.runPromise(setAgentAccess(id, "read-only")),
    () => Effect.runPromise(removeAgent(id)),
  ]) {
    const started = gate();
    const cancelled = gate();
    vi.mocked(runAgentTool).mockImplementationOnce((_caller, _name, _args, signal) =>
      Effect.promise(async () => {
        signal!.addEventListener("abort", cancelled.release, { once: true });
        started.release();
        await cancelled.wait;
        return { text: "stopped", isError: true };
      }),
    );
    const response = invoke(url, token, "tools/call").catch(() => null);
    await started.wait;
    await change();
    await cancelled.wait;
    expect(await response).toBeNull();
  }
  expect((await invoke(url, token)).status).toBe(401);
  expect(runAgentTool).toHaveBeenCalledTimes(2);
});

it("cancels running tools and waits for committed work and transport cleanup before returning", async () => {
  fixture();
  const chat = await Effect.runPromise(toolAccess(caller));
  const started = gate();
  const writing = gate();
  const cancelled = gate();
  const closing = gate();
  const release = gate();
  const original = Server.prototype.close;
  const close = vi.spyOn(Server.prototype, "close").mockImplementationOnce(async function (
    this: Server,
  ) {
    await original.call(this);
    closing.release();
    await release.wait;
  });
  const transport = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
  vi.mocked(runAgentTool).mockImplementationOnce((_caller, _name, _args, signal) =>
    Effect.promise(async () => {
      signal!.addEventListener("abort", cancelled.release, { once: true });
      started.release();
      await writing.wait;
      return { text: "saved", isError: false };
    }),
  );
  const response = invoke(chat.url, chat.headers, "tools/call").catch(() => null);
  await started.wait;
  let drained = false;
  const done = Effect.runPromise(closeMcpServer).then(() => {
    drained = true;
  });
  try {
    await Promise.all([cancelled.wait, closing.wait]);
    expect(drained).toBe(false);
    release.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
  } finally {
    release.release();
    writing.release();
    await done;
  }
  expect(drained).toBe(true);
  expect(await response).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("never dispatches the request if its chat is revoked while the SDK is connecting", async () => {
  fixture();
  const chat = await Effect.runPromise(toolAccess(caller));
  const connected = gate();
  const paused = gate();
  const connect = Server.prototype.connect;
  vi.spyOn(Server.prototype, "connect").mockImplementationOnce(async function (
    this: Server,
    transport,
  ) {
    await connect.call(this, transport);
    connected.release();
    await paused.wait;
  });
  const response = invoke(chat.url, chat.headers).catch(() => null);
  await connected.wait;
  chat.revoke();
  chat.revoke();
  try {
    expect(await response).toBeNull();
  } finally {
    paused.release();
  }
  expect((await invoke(chat.url, chat.headers)).status).toBe(401);
  expect(agentTools).not.toHaveBeenCalled();
  expect(cancelToolApprovals).toHaveBeenCalledTimes(1);
});

it("cancels the disconnected request without invalidating the rest of the chat", async () => {
  fixture();
  const chat = await Effect.runPromise(toolAccess(caller));
  const started = gate();
  const cancelled = gate();
  vi.mocked(runAgentTool).mockImplementationOnce((_caller, _name, _args, signal) =>
    Effect.promise(async () => {
      signal!.addEventListener("abort", cancelled.release, { once: true });
      started.release();
      await cancelled.wait;
      return { text: "stopped", isError: true };
    }),
  );
  const request = new AbortController();
  const response = invoke(chat.url, chat.headers, "tools/call", request.signal).catch(() => null);
  await started.wait;
  request.abort();
  await cancelled.wait;
  expect(await response).toBeNull();
  expect((await invoke(chat.url, chat.headers)).status).toBe(200);
});

it("releases the transport on a failed SDK handshake and serves the next request", async () => {
  fixture();
  const chat = await Effect.runPromise(toolAccess(caller));
  vi.spyOn(StreamableHTTPServerTransport.prototype, "start").mockRejectedValueOnce(
    new Error("broken"),
  );
  const close = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
  expect((await invoke(chat.url, chat.headers)).status).toBe(500);
  expect(close).toHaveBeenCalledTimes(1);
  expect((await invoke(chat.url, chat.headers)).status).toBe(200);
});

it("closes the transport directly if the SDK fails before releasing it", async () => {
  fixture();
  const chat = await Effect.runPromise(toolAccess(caller));
  vi.spyOn(Server.prototype, "close").mockRejectedValueOnce(new Error("broken"));
  const close = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
  expect((await invoke(chat.url, chat.headers)).status).toBe(200);
  await Effect.runPromise(closeMcpServer);
  expect(close).toHaveBeenCalledTimes(1);
});

it("publishes the supplied tool input JSON Schema unchanged", async () => {
  fixture();
  const input = {
    type: "object" as const,
    properties: {
      size: { type: "integer", minimum: 1, maximum: 10, description: "Page size" },
      mode: { enum: ["one", "all"] },
    },
    required: ["size"],
    additionalProperties: false,
  };
  vi.mocked(agentTools).mockReturnValueOnce(
    Effect.succeed([
      { name: "sample", title: "Sample", description: "Sample", input, run: () => Effect.void },
    ]),
  );
  const chat = await Effect.runPromise(toolAccess(caller));
  const answer = await (await invoke(chat.url, chat.headers)).json();
  expect(answer.result.tools[0].inputSchema).toEqual(input);
});

it("keeps loopback requests and SDK tool callbacks in the backend that opened each listener", async () => {
  const identity = backendState(() => ({ name: "" }));
  const backend = () =>
    ManagedRuntime.make(
      hostLayer(
        {
          files: { read: async () => null, write: async () => {} },
        } as unknown as Platform,
        [],
      ),
    );
  const first = backend();
  const second = backend();
  vi.mocked(runAgentTool).mockImplementation(() => {
    const owner = identity.current();
    return Effect.map(identity, (active) => ({ text: owner.name, isError: owner !== active }));
  });
  try {
    (await first.runPromise(identity)).name = "first";
    (await second.runPromise(identity)).name = "second";
    const a = await first.runPromise(toolAccess(caller));
    const b = await second.runPromise(toolAccess(caller));
    expect(a.url).not.toBe(b.url);
    expect((await invoke(a.url, b.headers)).status).toBe(401);
    expect(await (await invoke(a.url, a.headers, "tools/call")).json()).toMatchObject({
      result: { content: [{ text: "first" }], isError: false },
    });
    await first.dispose();
    await expect(invoke(a.url, a.headers)).rejects.toThrow();
    expect(await (await invoke(b.url, b.headers, "tools/call")).json()).toMatchObject({
      result: { content: [{ text: "second" }], isError: false },
    });
  } finally {
    await Promise.all([first.dispose(), second.dispose()]);
  }
});
