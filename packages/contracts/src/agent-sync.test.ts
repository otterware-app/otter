import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import {
  applyMutation,
  type AgentMutation,
  type AgentStore,
  type MailboxRecord,
} from "./agent-sync.ts";
import type { ChatTurn } from "./chats.ts";

type Write = [key: string, json: string] | [removedTurnsOf: string];

function recorded(entries: Record<string, unknown> = {}) {
  const kept = new Map(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]));
  const under = (prefix: string) => [...kept.keys()].filter((key) => key.startsWith(prefix));
  const writes: Write[] = [];
  const store: AgentStore = {
    get: (key) => Effect.sync(() => (kept.has(key) ? JSON.parse(kept.get(key)!) : undefined)),
    set: (key, value) =>
      Effect.sync(() => {
        kept.set(key, JSON.stringify(value));
        writes.push([key, JSON.stringify(value)]);
      }),
    turns: (chat) =>
      Effect.sync(() => under(`turn/${chat}/`).map((key) => JSON.parse(kept.get(key)!))),
    removeTurns: (chat) =>
      Effect.sync(() => {
        for (const key of under(`turn/${chat}/`)) kept.delete(key);
        writes.push([chat]);
      }),
    deviceKeys: (agent) => Effect.sync(() => under(`agent-device/${agent}/`)),
    secretKeys: (agent) => Effect.sync(() => under(`secret/${agent}/`)),
  };
  return { store, writes };
}

function writesOf(entries: Record<string, unknown>, mutation: AgentMutation): Write[] {
  const { store, writes } = recorded(entries);
  Effect.runSync(applyMutation(store, mutation));
  return writes;
}

const agent = { id: "h", kind: "hermes", name: "brokk", settings: { a: 1 }, addedAt: 3 };
const chat = { id: "c", title: "Offsite", provider: "h", createdAt: 1, updatedAt: 10 };
const turn = (id: string, text = ""): ChatTurn => ({ id, role: "user", text });
const at = (position: number, id: string) => ({ position, turn: turn(id) });
const mailbox: MailboxRecord = { email: "You@Example.com", provider: "imap", addedAt: 5 };

describe("the entries a mutation writes, in order and byte for byte", () => {
  it("makes an agent with fields in one order and its picture last", () => {
    expect(
      writesOf(
        {},
        {
          op: "agent.set",
          avatar: "pic",
          addedAt: 3,
          settings: { b: 2 },
          name: "brokk",
          kind: "hermes",
          id: "h",
        },
      ),
    ).toEqual([
      [
        "agent/h",
        '{"id":"h","kind":"hermes","name":"brokk","settings":{"b":2},"addedAt":3,"avatar":"pic"}',
      ],
    ]);
  });

  it("keeps an agent's kind, place and picture when it changes", () => {
    expect(
      writesOf(
        { "agent/h": { ...agent, avatar: "pic" } },
        { op: "agent.set", id: "h", kind: "other", settings: { b: 2 }, addedAt: 9 },
      ),
    ).toEqual([
      [
        "agent/h",
        '{"id":"h","kind":"hermes","name":"brokk","settings":{"a":1,"b":2},"addedAt":3,"avatar":"pic"}',
      ],
    ]);
  });

  it("keeps what a newer Otter saved with an agent", () => {
    expect(
      writesOf(
        { "agent/h": { ...agent, pinned: true, avatar: "pic" } },
        { op: "agent.set", id: "h", kind: "hermes", name: "Brokk", avatar: null },
      ),
    ).toEqual([
      [
        "agent/h",
        '{"id":"h","kind":"hermes","name":"Brokk","settings":{"a":1},"addedAt":3,"pinned":true}',
      ],
    ]);
  });

  it("fills in what a stored agent holds as null", () => {
    expect(
      writesOf(
        { "agent/h": { id: "h", kind: null, name: null, addedAt: null } },
        { op: "agent.set", id: "h", kind: "codex", settings: {}, addedAt: 101 },
      ),
    ).toEqual([["agent/h", '{"id":"h","kind":"codex","name":"","settings":{},"addedAt":101}']]);
  });

  it("removes an agent with its devices, secrets and selection", () => {
    const entries = {
      "agent/h": agent,
      "agent-device/h/phone": {},
      "secret/h/key": "sealed",
      selected: "h",
    };
    expect(writesOf(entries, { op: "agent.remove", id: "h" })).toEqual([
      ["agent/h", "null"],
      ["agent-device/h/phone", "null"],
      ["secret/h/key", "null"],
      ["selected", "null"],
    ]);
    expect(writesOf({ selected: "other" }, { op: "agent.remove", id: "h" })).toEqual([
      ["agent/h", "null"],
    ]);
  });

  it.each<AgentMutation>([
    { op: "agent.device", id: "h", device: "phone", settings: { path: "/a" } },
    { op: "secret.set", agent: "h", name: "key", value: "sealed" },
    { op: "select", id: "h" },
  ])("needs the agent for $op", (mutation) => {
    expect(writesOf({}, mutation)).toEqual([]);
    expect(writesOf({ "agent/h": null }, mutation)).toEqual([]);
    expect(writesOf({ "agent/h": agent }, mutation)).toHaveLength(1);
  });

  it("clears a secret only when there is one, and the selection always", () => {
    const clear: AgentMutation = { op: "secret.set", agent: "h", name: "key", value: null };
    expect(writesOf({ "agent/h": agent }, clear)).toEqual([]);
    expect(writesOf({ "agent/h": agent, "secret/h/key": null }, clear)).toEqual([]);
    expect(writesOf({ "agent/h": agent, "secret/h/key": "sealed" }, clear)).toEqual([
      ["secret/h/key", "null"],
    ]);
    expect(writesOf({}, { op: "select", id: null })).toEqual([["selected", "null"]]);
  });

  it("takes a first upload of a chat only over an older one", () => {
    const upload = (updatedAt: number): AgentMutation => ({
      op: "chat.set",
      chat: { id: "c", updatedAt },
      ifNewer: true,
    });
    expect(writesOf({ "chat/c": chat }, upload(10))).toEqual([]);
    expect(writesOf({ "chat/c": chat }, upload(11))).toEqual([
      ["chat/c", '{"id":"c","title":"Offsite","provider":"h","createdAt":1,"updatedAt":11}'],
    ]);
  });

  it("moves only the turns the mover hadn't heard of, after the other chat's", () => {
    const entries = {
      "chat/c": chat,
      "chat/d": { ...chat, id: "d" },
      "turn/c/late": at(2, "late"),
      "turn/c/known": at(0, "known"),
      "turn/c/shared": at(3, "shared"),
      "turn/c/early": at(1, "early"),
      "turn/d/shared": at(4, "shared"),
    };
    expect(
      writesOf(entries, { op: "chat.delete", id: "c", into: { chat: "d", known: ["known"] } }),
    ).toEqual([
      ["turn/d/early", '{"position":5,"turn":{"id":"early","role":"user","text":""}}'],
      ["turn/d/late", '{"position":6,"turn":{"id":"late","role":"user","text":""}}'],
      ["chat/c", "null"],
      ["c"],
    ]);
  });

  it("leaves turns where they are when the other chat is gone, and deletes a chat once", () => {
    const mutation: AgentMutation = {
      op: "chat.delete",
      id: "c",
      into: { chat: "d", known: [] },
    };
    expect(writesOf({ "chat/c": chat, "chat/d": null, "turn/c/a": at(0, "a") }, mutation)).toEqual([
      ["chat/c", "null"],
      ["c"],
    ]);
    expect(writesOf({ "chat/c": null }, mutation)).toEqual([]);
  });

  it("writes removals first, then only the turns that changed or moved", () => {
    const entries = {
      "chat/c": chat,
      "turn/c/a": at(0, "a"),
      "turn/c/b": at(1, "b"),
      "turn/c/other": at(2, "other"),
      "turn/c/d": at(3, "d"),
    };
    expect(
      writesOf(entries, {
        op: "turns",
        chat: "c",
        put: [turn("new", "hi"), turn("unlisted")],
        order: ["a", "b", "new", "d", "never-sent"],
        removed: ["b", "never-stored"],
      }),
    ).toEqual([
      ["turn/c/b", "null"],
      ["turn/c/other", '{"position":1,"turn":{"id":"other","role":"user","text":""}}'],
      ["turn/c/new", '{"position":2,"turn":{"id":"new","role":"user","text":"hi"}}'],
    ]);
  });

  it("keeps a removed turn removed on an import, but not otherwise", () => {
    const entries = { "chat/c": chat, "turn/c/a": null };
    const put = { op: "turns", chat: "c", put: [turn("a")], order: ["a"] } as const;
    const again = { ...put, put: [...put.put], order: [...put.order] };
    expect(writesOf(entries, { ...again, imported: true })).toEqual([]);
    expect(writesOf(entries, again)).toHaveLength(1);
  });

  it("needs the chat to write turns", () => {
    const mutation: AgentMutation = { op: "turns", chat: "c", put: [turn("a")], order: ["a"] };
    expect(writesOf({}, mutation)).toEqual([]);
    expect(writesOf({ "chat/c": null }, mutation)).toEqual([]);
  });

  it("sets a missing preference once, even one that was cleared", () => {
    const missing: AgentMutation = { op: "pref.set", name: "p", value: 1, missing: true };
    expect(writesOf({}, missing)).toEqual([["pref/p", "1"]]);
    expect(writesOf({ "pref/p": null }, missing)).toEqual([]);
    expect(writesOf({}, { op: "pref.set", name: "p", value: null })).toEqual([]);
    expect(writesOf({ "pref/p": 0 }, { op: "pref.set", name: "p", value: null })).toEqual([
      ["pref/p", "null"],
    ]);
  });

  it("adds a mailbox over what's kept of it, where it was", () => {
    const kept = { color: "red", email: "old", provider: "gmail", addedAt: 2 };
    expect(writesOf({ "mailbox/you@example.com": kept }, { op: "mailbox.add", mailbox })).toEqual([
      [
        "mailbox/you@example.com",
        '{"color":"red","email":"You@Example.com","provider":"imap","addedAt":2}',
      ],
    ]);
    expect(writesOf({ "mailbox/you@example.com": null }, { op: "mailbox.add", mailbox })).toEqual([
      ["mailbox/you@example.com", '{"email":"You@Example.com","provider":"imap","addedAt":5}'],
    ]);
  });

  it("changes a mailbox's fields, never its address or place", () => {
    const entries = { "mailbox/you@example.com": { ...mailbox, name: "You", color: "red" } };
    const fields = { email: "x", addedAt: 9, name: null, color: "blue", picture: undefined };
    const change = { op: "mailbox.set", email: "YOU@example.com", fields } as const;
    expect(writesOf(entries, change)).toEqual([
      [
        "mailbox/you@example.com",
        '{"email":"You@Example.com","provider":"imap","addedAt":5,"color":"blue"}',
      ],
    ]);
    expect(
      writesOf(entries, { ...change, fields: { color: "blue", signature: "-" }, missing: true }),
    ).toEqual([
      [
        "mailbox/you@example.com",
        '{"email":"You@Example.com","provider":"imap","addedAt":5,"name":"You","color":"red","signature":"-"}',
      ],
    ]);
    expect(writesOf({}, change)).toEqual([]);
  });

  it("removes a mailbox once, even one the account never had", () => {
    const remove: AgentMutation = { op: "mailbox.remove", email: "You@Example.com" };
    expect(writesOf({}, remove)).toEqual([["mailbox/you@example.com", "null"]]);
    expect(writesOf({ "mailbox/you@example.com": null }, remove)).toEqual([]);
  });

  it.each(["from.a.newer.device", "toString", "__proto__"])("ignores the unknown op %s", (op) => {
    expect(writesOf({}, { op } as unknown as AgentMutation)).toEqual([]);
  });
});
