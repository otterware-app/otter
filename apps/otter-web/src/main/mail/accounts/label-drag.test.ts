import type { MailLabel } from "@otter/client/mail/types";
import { describe, expect, it } from "vite-plus/test";
import { GMAIL_CAPABILITIES, IMAP_CAPABILITIES, OUTLOOK_CAPABILITIES } from "@otter/contracts";
import { THREAD_DRAG_MIME, writeThreadDrag } from "../thread-drag";
import { canNest, dropEffect, labelMove, startLabelDrag, threadChanges } from "./label-drag";

function transfer(): DataTransfer {
  const values = new Map<string, string>();
  const data: Partial<DataTransfer> = {
    get types() {
      return [...values.keys()];
    },
    setData(type: string, value: string) {
      values.set(type, value);
    },
    getData(type: string) {
      return values.get(type) ?? "";
    },
  };
  return data as DataTransfer;
}

const label = (id: string, name: string): MailLabel => ({ id, name, type: "user" });
const work = label("1", "Work");
const nested = label("2", "Work/Customers");
const folder = label("folder:3", "Clients");
const category = label("category:4", "A/B");
const pending = label("pending:5", "Saving");
const labels = [work, nested, folder, category, pending];

describe("moving labels between branches", () => {
  it("nests just the leaf and lets the section header return it to the root", () => {
    const data = transfer();
    startLabelDrag(data, "one", nested);
    expect(data.effectAllowed).toBe("move");
    expect(labelMove(data, "one", labels, folder)).toEqual({
      source: nested,
      name: "Clients/Customers",
    });
    expect(labelMove(data, "one", labels, null)).toEqual({ source: nested, name: "Customers" });
    expect(labelMove(data, "one", labels, work)).toBeNull();
  });

  it("rejects foreign mailboxes, self references, descendants and stale sources", () => {
    const data = transfer();
    startLabelDrag(data, "one", work);
    expect(labelMove(data, "two", labels, folder)).toHaveProperty("error");
    expect(labelMove(data, "one", labels, work)).toHaveProperty("error");
    expect(labelMove(data, "one", labels, nested)).toHaveProperty("error");
    expect(labelMove(data, "one", labels, label("copy", work.name))).toHaveProperty("error");
    expect(labelMove(data, "one", [folder], folder)).toBeNull();
    expect(labelMove(data, "one", [{ ...work, name: "Renamed" }, folder], folder)).toBeNull();
  });

  it("ignores malformed data, categories and pending labels on either end", () => {
    const data = transfer();
    for (const raw of ["{", "null", "[]", '{"mailboxId":"one","id":"1","name":8}']) {
      data.setData("application/x-gmail-label", raw);
      expect(labelMove(data, "one", labels, folder)).toBeNull();
    }
    for (const restricted of [category, pending]) {
      startLabelDrag(data, "one", restricted);
      expect(canNest(restricted)).toBe(false);
      expect(labelMove(data, "one", labels, folder)).toBeNull();
      startLabelDrag(data, "one", folder);
      expect(dropEffect(data, restricted, OUTLOOK_CAPABILITIES, false)).toBeNull();
      expect(labelMove(data, "one", labels, restricted)).toBeNull();
    }
  });
});

describe("dropping conversations", () => {
  const thread = { accountId: "one", threadId: "a" };

  it("applies one change per local conversation and preserves folder scope for Undo", () => {
    const data = transfer();
    writeThreadDrag(data, {
      fromLabelId: "INBOX",
      threads: [thread, { ...thread, accountId: "two" }, thread],
    });
    expect(threadChanges(data, "one", work, GMAIL_CAPABILITIES, false)).toEqual([
      { ...thread, addLabelIds: [work.id], removeLabelIds: ["INBOX"], from: "INBOX" },
    ]);
    expect(threadChanges(data, "other", work, GMAIL_CAPABILITIES, false)).toEqual([]);
  });

  it("shows the copy cursor only for labels that preserve the source folder", () => {
    const data = transfer();
    writeThreadDrag(data, { fromLabelId: "INBOX", threads: [thread] });
    for (const [target, capabilities, alt, effect] of [
      [work, GMAIL_CAPABILITIES, true, "copy"],
      [work, IMAP_CAPABILITIES, true, "move"],
      [folder, OUTLOOK_CAPABILITIES, true, "move"],
      [category, OUTLOOK_CAPABILITIES, false, "copy"],
    ] as const) {
      expect(dropEffect(data, target, capabilities, alt)).toBe(effect);
      const change = threadChanges(data, "one", target, capabilities, alt)?.[0];
      expect(change?.addLabelIds).toEqual([target.id]);
      expect(change?.removeLabelIds).toEqual(effect === "move" ? ["INBOX"] : undefined);
    }
    expect(dropEffect(data, null, GMAIL_CAPABILITIES, false)).toBeNull();
    expect(dropEffect(data, pending, GMAIL_CAPABILITIES, false)).toBeNull();
  });

  it("keeps the original category or immutable list label and skips same-label drops", () => {
    const data = transfer();
    for (const from of [category.id, "SENT", "DRAFT", "ALL_MAIL", null]) {
      writeThreadDrag(data, { fromLabelId: from, threads: [thread] });
      const changes = threadChanges(data, "one", folder, OUTLOOK_CAPABILITIES, false);
      expect(changes).toHaveLength(1);
      expect(changes?.[0]?.removeLabelIds).toBeUndefined();
    }
    writeThreadDrag(data, { fromLabelId: work.id, threads: [thread] });
    expect(threadChanges(data, "one", work, GMAIL_CAPABILITIES, false)).toBeNull();
  });

  it("discards malformed batches without partial writes", () => {
    const data = transfer();
    for (const malformed of [
      null,
      {},
      { threads: 2 },
      { threads: [thread], fromLabelId: {} },
      { threads: [thread, null], fromLabelId: null },
    ]) {
      data.setData(THREAD_DRAG_MIME, JSON.stringify(malformed));
      expect(threadChanges(data, "one", work, GMAIL_CAPABILITIES, false)).toBeNull();
    }
  });
});
