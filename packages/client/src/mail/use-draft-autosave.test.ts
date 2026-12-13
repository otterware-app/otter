import { describe, expect, it } from "vite-plus/test";

import type { MessageDetail } from "./types.ts";
import { adoptDraftVersion, draftSaveQueue, draftStatus } from "./use-draft-autosave.ts";

describe("Applying a draft from another device", () => {
  const detail: MessageDetail = {
    id: "next",
    threadId: "thread",
    fromName: "Sender",
    fromEmail: "sender@example.test",
    to: "other@example.test",
    subject: "Draft",
    snippet: "Remote",
    date: 1,
    starred: false,
    unread: false,
    labelIds: ["DRAFT"],
    hasAttachments: true,
    bodyText: "Remote text",
    bodyHtml: null,
    attachments: [{ id: "attachment", filename: "note.txt", size: 5, mimeType: "text/plain" }],
  };

  it("keeps the previous draft and offers retry if loading an attachment fails", async () => {
    let editor = { body: "My text", files: ["local"] };
    let available = false;
    const prepare: Parameters<typeof adoptDraftVersion>[1] = async (version) => {
      const files = await (available
        ? Promise.resolve(version.attachments.map(({ id }) => id))
        : Promise.reject(new Error("offline")));
      return () => {
        editor = { body: version.bodyText!, files };
      };
    };
    const conflict = await adoptDraftVersion(detail, prepare, () => true);
    expect(editor).toEqual({ body: "My text", files: ["local"] });
    expect(conflict).toMatchObject({ kind: "conflict", detail, failed: true });
    expect(draftStatus({ remote: conflict, saveState: "idle", remoteNotice: false })).toMatch(
      /Try again/,
    );
    available = true;
    if (conflict?.kind !== "conflict") throw new Error("Expected a retryable draft");
    expect(await adoptDraftVersion(conflict.detail, prepare, () => true)).toBeNull();
    expect(editor).toEqual({ body: "Remote text", files: ["attachment"] });
  });

  it("only commits a fully prepared draft owned by this editor", async () => {
    const steps: string[] = [];
    const prepare: Parameters<typeof adoptDraftVersion>[1] = async () => {
      steps.push("prepare");
      return () => {
        steps.push("commit");
      };
    };
    const pending = adoptDraftVersion(detail, prepare, () => false);
    expect(await pending).toEqual({ kind: "conflict", detail });
    expect(steps).toEqual(["prepare"]);
    await adoptDraftVersion(detail, prepare, () => true);
    expect(steps).toEqual(["prepare", "prepare", "commit"]);
  });

  it("does not apply prepared changes over an intervening local edit", async () => {
    let body = "Original";
    const result = adoptDraftVersion(
      detail,
      async () => () => {
        body = "Remote";
      },
      () => body === "Original",
    );
    body = "Edited while loading";
    expect(await result).toEqual({ kind: "conflict", detail });
    expect(body).toBe("Edited while loading");
  });
});

function fakeDraft() {
  const draft = { content: "", saved: "", saves: [] as string[], finish: [] as (() => void)[] };
  const save = async () => {
    if (draft.content === draft.saved) return;
    const snapshot = draft.content;
    draft.saves.push(snapshot);
    await new Promise<void>((resolve) => draft.finish.push(resolve));
    draft.saved = snapshot;
  };
  return { draft, queue: draftSaveQueue(save) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Saving a draft", () => {
  it("saves again what was typed while a save was in flight", async () => {
    const { draft, queue } = fakeDraft();
    draft.content = "Hello";
    void queue.trigger();
    draft.content = "Hello there";
    void queue.trigger();
    expect(draft.saves).toEqual(["Hello"]);

    draft.finish[0]!();
    await settle();
    expect(draft.saves).toEqual(["Hello", "Hello there"]);
    draft.finish[1]!();
    await settle();
    expect(draft.saved).toBe("Hello there");
  });

  it("closes only once the latest text is saved", async () => {
    const { draft, queue } = fakeDraft();
    draft.content = "Hello";
    void queue.trigger();
    draft.content = "Hello there";
    let closed = false;
    const closing = queue.trigger().then(() => {
      closed = true;
    });

    draft.finish[0]!();
    await settle();
    expect(closed).toBe(false);
    draft.finish[1]!();
    await closing;
    expect(draft.saved).toBe("Hello there");
    expect(queue.pending()).toBeNull();
  });

  it("keeps one save in flight at a time", async () => {
    const { draft, queue } = fakeDraft();
    draft.content = "a";
    void queue.trigger();
    draft.content = "ab";
    void queue.trigger();
    draft.content = "abc";
    void queue.trigger();
    expect(draft.saves).toEqual(["a"]);

    draft.finish[0]!();
    await settle();
    expect(draft.saves).toEqual(["a", "abc"]);
    draft.finish[1]!();
    await settle();
    expect(draft.saves).toEqual(["a", "abc"]);
    expect(draft.saved).toBe("abc");
  });
});
