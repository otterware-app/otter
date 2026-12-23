import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";

import { agentTokenHash } from "@otter/contracts/agent-tokens";
import { setTestHost, testClock } from "@otter/core/testing";
import {
  addAgent,
  agentCaller,
  closeAgentCallers,
  listAgents,
  removeAgent,
  setAgentAccess,
} from "./connected-agents.ts";

function host(data: string | null = null) {
  const files = {
    read: vi.fn(async () => (data === null ? null : new TextEncoder().encode(data))),
    write: vi.fn(async (_name: string, value: string) => {
      data = value;
    }),
  };
  setTestHost({ files });
  return { files, data: () => data };
}

it("lists only committed credentials and never includes the token or hash", async () => {
  const { files, data } = host();
  files.write.mockRejectedValueOnce(new Error("disk full"));
  await expect(Effect.runPromise(addAgent("Missing", "safe"))).rejects.toThrow("disk full");
  expect(await Effect.runPromise(listAgents)).toEqual([]);
  const token = await Effect.runPromise(addAgent("Editor", "safe"));
  const [agent] = await Effect.runPromise(listAgents);
  expect(token).toMatch(/^otter_mac_/);
  expect(data()).not.toContain(token);
  expect(agent).not.toHaveProperty("hash");
  expect(files.write).toHaveBeenLastCalledWith("connected-agents.json", expect.any(String));
  host(data());
  expect(await Effect.runPromise(listAgents)).toEqual([agent]);
  expect((await Effect.runPromise(agentCaller(token)))?.access?.()).toBe("safe");
});

it("keeps the previous permissions during a write and rolls back a failed revoke", async () => {
  const { files } = host();
  const token = await Effect.runPromise(addAgent("Reader", "read-only"));
  const [{ id }] = await Effect.runPromise(listAgents);
  const caller = await Effect.runPromise(agentCaller(token));
  const permission = caller?.signal;
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(2));
  let finish!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  files.write.mockImplementationOnce(() => saving);
  const grant = Effect.runPromise(setAgentAccess(id, "safe"));
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(3));
  try {
    expect(caller?.access?.()).toBe("read-only");
    expect((await Effect.runPromise(listAgents))[0]?.access).toBe("read-only");
    expect(permission?.aborted).toBe(false);
  } finally {
    finish();
    await grant;
  }
  expect(caller?.access?.()).toBe("safe");
  expect(permission?.aborted).toBe(true);
  expect(caller?.signal.aborted).toBe(false);
  files.write.mockRejectedValueOnce(new Error("read only"));
  await expect(Effect.runPromise(removeAgent(id))).rejects.toThrow("read only");
  expect(await Effect.runPromise(agentCaller(token))).toBe(caller);
  expect(caller?.access?.()).toBe("safe");
  expect(caller?.signal.aborted).toBe(false);
});

it("invalidates old callers on revoke and on a change of backend", async () => {
  host();
  const first = await Effect.runPromise(addAgent("Reader", "read-only"));
  const [{ id }] = await Effect.runPromise(listAgents);
  const revoked = await Effect.runPromise(agentCaller(first));
  await Effect.runPromise(removeAgent(id));
  expect(await Effect.runPromise(agentCaller(first))).toBeNull();
  expect(() => revoked?.access?.()).toThrow(/revoked/i);
  const other = await Effect.runPromise(addAgent("Other", "safe"));
  const caller = await Effect.runPromise(agentCaller(other));
  host();
  expect(await Effect.runPromise(listAgents)).toEqual([]);
  expect(await Effect.runPromise(agentCaller(other))).toBeNull();
  expect(() => caller?.access?.()).toThrow(/revoked/i);
});

it("drains last-used writes before shutdown without losing a concurrent revocation", async () => {
  const { files, data } = host();
  const token = await Effect.runPromise(addAgent("Editor", "safe"));
  const [{ id }] = await Effect.runPromise(listAgents);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const persist = files.write.getMockImplementation()!;
  files.write.mockImplementationOnce(async (name, value) => {
    await pending;
    await persist(name, value);
  });
  const callers = await Promise.all([
    Effect.runPromise(agentCaller(token)),
    Effect.runPromise(agentCaller(token)),
  ]);
  expect(callers[0]).toBe(callers[1]);
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(2));
  const revoked = Effect.runPromise(removeAgent(id));
  let stopped = false;
  const closing = Effect.runPromise(closeAgentCallers).then(() => {
    stopped = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
    expect(callers[0]?.signal.aborted).toBe(true);
  } finally {
    release();
    await Promise.all([revoked, closing]);
  }
  expect(files.write).toHaveBeenCalledTimes(3);
  host(data());
  expect(await Effect.runPromise(agentCaller(token))).toBeNull();
});

it("doesn't create a credential in a replacement backend if hashing completes late", async () => {
  const old = host();
  const pending = Effect.runPromise(addAgent("Previous profile", "safe"));
  const next = host();
  await expect(pending).rejects.toThrow(/closed/);
  expect(old.files.write).not.toHaveBeenCalled();
  expect(next.files.write).not.toHaveBeenCalled();
  expect(await Effect.runPromise(listAgents)).toEqual([]);
});

it("retains unfamiliar fields on disk without exposing them or granting unknown access", async () => {
  const agent = {
    id: "1",
    name: "Editor",
    access: "safe",
    createdAt: 1,
    lastUsedAt: null,
    hash: "hash",
  };
  const newer = { ...agent, access: "newer", id: "2", hash: await agentTokenHash("newer") };
  const { data } = host(JSON.stringify([newer, { ...agent, privateField: "local" }]));
  expect(await Effect.runPromise(agentCaller("newer"))).toBeNull();
  expect(await Effect.runPromise(listAgents)).toEqual([
    { id: "1", name: "Editor", access: "safe", createdAt: 1, lastUsedAt: null },
  ]);
  await Effect.runPromise(setAgentAccess("1", "read-only"));
  expect(JSON.parse(data()!)).toContainEqual(newer);
  expect(JSON.parse(data()!)).toContainEqual({
    ...agent,
    access: "read-only",
    privateField: "local",
  });
});

it("records first use and waits more than a minute before recording the same token again", async ({
  onTestFinished,
}) => {
  const { files } = host();
  const time = await testClock();
  onTestFinished(time.close);
  const token = await time.run(addAgent("Editor", "safe"));
  await time.run(agentCaller(token));
  await time.run(closeAgentCallers);
  expect(await time.run(listAgents)).toMatchObject([{ createdAt: 0, lastUsedAt: 0 }]);
  await time.adjust(60_000);
  await time.run(agentCaller(token));
  await time.run(closeAgentCallers);
  expect(files.write).toHaveBeenCalledTimes(2);
  await time.adjust(1);
  await time.run(agentCaller(token));
  await time.run(closeAgentCallers);
  expect(await time.run(listAgents)).toMatchObject([{ createdAt: 0, lastUsedAt: 60_001 }]);
  expect(files.write).toHaveBeenCalledTimes(3);
});
