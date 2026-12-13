import { expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/core/testing";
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
  setPlatform({ files } as unknown as Platform);
  return { files, data: () => data };
}

it("lists only committed credentials and never includes the token or hash", async () => {
  const { files, data } = host();
  files.write.mockRejectedValueOnce(new Error("disk full"));
  await expect(addAgent("Missing", "safe")).rejects.toThrow("disk full");
  expect(await listAgents()).toEqual([]);
  const token = await addAgent("Editor", "safe");
  const [agent] = await listAgents();
  expect(token).toMatch(/^otter_mac_/);
  expect(data()).not.toContain(token);
  expect(agent).not.toHaveProperty("hash");
  expect(files.write).toHaveBeenLastCalledWith("connected-agents.json", expect.any(String));
  host(data());
  expect(await listAgents()).toEqual([agent]);
  expect((await agentCaller(token))?.access?.()).toBe("safe");
});

it("keeps the previous permissions during a write and rolls back a failed revoke", async () => {
  const { files } = host();
  const token = await addAgent("Reader", "read-only");
  const [{ id }] = await listAgents();
  const caller = await agentCaller(token);
  const permission = caller?.signal;
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(2));
  let finish!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  files.write.mockImplementationOnce(() => saving);
  const grant = setAgentAccess(id, "safe");
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(3));
  try {
    expect(caller?.access?.()).toBe("read-only");
    expect((await listAgents())[0]?.access).toBe("read-only");
    expect(permission?.aborted).toBe(false);
  } finally {
    finish();
    await grant;
  }
  expect(caller?.access?.()).toBe("safe");
  expect(permission?.aborted).toBe(true);
  expect(caller?.signal.aborted).toBe(false);
  files.write.mockRejectedValueOnce(new Error("read only"));
  await expect(removeAgent(id)).rejects.toThrow("read only");
  expect(await agentCaller(token)).toBe(caller);
  expect(caller?.access?.()).toBe("safe");
  expect(caller?.signal.aborted).toBe(false);
});

it("invalidates old callers on revoke and on a change of backend", async () => {
  host();
  const first = await addAgent("Reader", "read-only");
  const [{ id }] = await listAgents();
  const revoked = await agentCaller(first);
  await removeAgent(id);
  expect(await agentCaller(first)).toBeNull();
  expect(() => revoked?.access?.()).toThrow(/revoked/i);
  const other = await addAgent("Other", "safe");
  const caller = await agentCaller(other);
  host();
  expect(await listAgents()).toEqual([]);
  expect(await agentCaller(other)).toBeNull();
  expect(() => caller?.access?.()).toThrow(/revoked/i);
});

it("drains last-used writes before shutdown without losing a concurrent revocation", async () => {
  const { files, data } = host();
  const token = await addAgent("Editor", "safe");
  const [{ id }] = await listAgents();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const persist = files.write.getMockImplementation()!;
  files.write.mockImplementationOnce(async (name, value) => {
    await pending;
    await persist(name, value);
  });
  const callers = await Promise.all([agentCaller(token), agentCaller(token)]);
  expect(callers[0]).toBe(callers[1]);
  await vi.waitFor(() => expect(files.write).toHaveBeenCalledTimes(2));
  const revoked = removeAgent(id);
  let stopped = false;
  const closing = closeAgentCallers().then(() => {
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
  expect(await agentCaller(token)).toBeNull();
});

it("doesn't create a credential in a replacement backend if hashing completes late", async () => {
  const old = host();
  const pending = addAgent("Previous profile", "safe");
  const next = host();
  await expect(pending).rejects.toThrow(/closed/);
  expect(old.files.write).not.toHaveBeenCalled();
  expect(next.files.write).not.toHaveBeenCalled();
  expect(await listAgents()).toEqual([]);
});
