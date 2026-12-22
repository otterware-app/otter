import * as S from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DEMO_ACCOUNTS } from "@otter/shared/demo-mailboxes";
import type { Platform } from "@otter/runtime/platform";
import { installFakeGmail, readMessages } from "./gmail.ts";
import { generatedBody, generatedOpening, largeMailbox } from "./large-mailbox.ts";

const EMAIL = DEMO_ACCOUNTS[0]!.email;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const me = { name: "Me", email: "me@example.com" };

function memoryFiles(): Platform["files"] & { text(path: string): string } {
  const files = new Map<string, Uint8Array>();
  return {
    read: async (path) => files.get(path) ?? null,
    write: async (path, data) => {
      files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
    },
    remove: async (path) => {
      files.delete(path);
    },
    list: async () => [],
    text: (path) => new TextDecoder().decode(files.get(path)),
  };
}

const readMessage = S.decodeUnknownSync(
  S.Struct({
    payload: S.StructWithRest(S.Struct({ mimeType: S.String }), [S.Record(S.String, S.Unknown)]),
    snippet: S.String,
    labelIds: S.Array(S.String),
  }),
);
const readHistory = S.decodeUnknownSync(S.Struct({ history: S.Array(S.Unknown) }));
const readProfile = S.decodeUnknownSync(S.Struct({ historyId: S.String }));
const readError = S.decodeUnknownSync(S.Struct({ error: S.Struct({ code: S.Finite }) }));
const readSent = S.decodeUnknownSync(S.Struct({ id: S.String }));
async function gmail(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${GMAIL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer demo:${EMAIL}` },
  });
  return response.status === 204 ? {} : response.json();
}

afterEach(() => vi.unstubAllGlobals());

describe("largeMailbox", () => {
  const generate = () => [...largeMailbox(5000, "19a", me, ["Label_1"], 1_700_000_000_000)];
  const messages = generate();

  it("is the same every time, its threads whole", () => {
    expect(generate()).toEqual(messages);
    expect(new Set(messages.map((m) => m.id)).size).toBe(5000);
    const ids = new Set(messages.map((m) => m.id));
    expect(messages.every((m) => ids.has(m.threadId))).toBe(true);
    expect(new Set(messages.map((m) => m.threadId)).size).toBeLessThan(4000);
  });

  it("writes a body from its message, starting as its snippet does", () => {
    for (const m of messages.slice(0, 300)) {
      const body = generatedBody(m);
      expect(generatedBody(m)).toEqual(body);
      expect(body.text.startsWith(generatedOpening(m))).toBe(true);
    }
  });
});

describe("the fake Gmail", () => {
  it("saves only a generated message's labels, and keeps them", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const files = memoryFiles();
    await installFakeGmail(files, { messages: 1000 });

    const first = readMessages(await gmail("/messages?maxResults=500"));
    expect(first.messages).toHaveLength(500);
    const second = readMessages(
      await gmail(`/messages?maxResults=500&pageToken=${first.nextPageToken}`),
    );
    expect(second.messages.length).toBeGreaterThan(500 - 50);
    const { id } = first.messages.find((m) => m.id.startsWith("190f"))!;
    const full = readMessage(await gmail(`/messages/${id}?format=full`));
    expect(JSON.stringify(full.payload)).toContain('"mimeType":"text/html"');

    const { historyId } = readProfile(await gmail("/profile"));
    await gmail(`/messages/${id}/modify`, {
      method: "POST",
      body: JSON.stringify({ addLabelIds: ["STARRED"] }),
    });
    await gmail(`/messages/${id}/modify`, {
      method: "POST",
      body: JSON.stringify({ removeLabelIds: ["STARRED"] }),
    });
    const page = readHistory(await gmail(`/history?startHistoryId=${historyId}&maxResults=1`));
    expect(page.history).toHaveLength(1);
    expect(
      readHistory(await gmail(`/history?startHistoryId=${historyId}&pageToken=1`)).history,
    ).toHaveLength(1);
    await gmail(`/messages/${id}/modify`, {
      method: "POST",
      body: JSON.stringify({ addLabelIds: ["STARRED"] }),
    });
    const deleted = first.messages.find(
      (m: { id: string }) => m.id.startsWith("190f") && m.id !== id,
    )!.id;
    await gmail(`/messages/${deleted}`, { method: "DELETE" });
    await new Promise((resolve) => setTimeout(resolve, 250));

    const saved = JSON.parse(files.text("demo-gmail.json"));
    expect(saved.mailboxes[EMAIL].generatedEdits[id]).toEqual({
      generated: expect.any(Number),
      labelIds: expect.arrayContaining(["STARRED"]),
    });
    expect(saved.mailboxes[EMAIL].generatedEdits[deleted]).toBeNull();
    expect(saved.mailboxes[EMAIL].messages[id]).toBeUndefined();
    await installFakeGmail(files, { messages: 1000 });
    expect(readMessage(await gmail(`/messages/${id}?format=full`)).labelIds).toContain("STARRED");
    expect(readError(await gmail(`/messages/${deleted}`)).error.code).toBe(404);
  });

  it("says a message's type in metadata without writing its body", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await installFakeGmail(memoryFiles(), { messages: 1000 });
    const { messages } = readMessages(await gmail("/messages?maxResults=100"));
    const types = new Set<string>();
    for (const { id } of messages) {
      const metadata = readMessage(
        await gmail(`/messages/${id}?format=metadata&metadataHeaders=Subject`),
      );
      const full = readMessage(await gmail(`/messages/${id}?format=full`));
      expect(metadata.payload.mimeType).toBe(full.payload.mimeType);
      expect(metadata.snippet).toBe(full.snippet);
      types.add(metadata.payload.mimeType);
    }
    expect([...types]).toEqual(
      expect.arrayContaining(["multipart/alternative", "multipart/mixed"]),
    );
  }, 30_000);

  it("keeps its listing newest first as mail comes and goes", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await installFakeGmail(memoryFiles(), { messages: 1000 });
    const before = readMessages(await gmail("/messages?maxResults=500")).messages;
    const raw = btoa(`From: a@example.com\r\nTo: ${EMAIL}\r\nSubject: Hi\r\n\r\nHello`);
    const sent = readSent(
      await gmail("/messages/send", { method: "POST", body: JSON.stringify({ raw }) }),
    );
    await gmail(`/messages/${before[1]!.id}`, { method: "DELETE" });

    const after = readMessages(await gmail("/messages?maxResults=500")).messages;
    expect(after[0]!.id).toBe(sent.id);
    expect(after.map((m) => m.id)).not.toContain(before[1]!.id);
    expect(after.slice(1, 3).map((m) => m.id)).toEqual([before[0]!.id, before[2]!.id]);
  });

  it("saves the seed alone as it always has", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const files = memoryFiles();
    await installFakeGmail(files);
    expect(files.text("demo-gmail.json")).not.toContain('"generated"');
  });
});
