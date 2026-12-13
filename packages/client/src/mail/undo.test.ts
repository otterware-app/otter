import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { summarizeLabelChange } from "./action-summary.ts";
import {
  beginUndoGroup,
  clearUndo,
  forgetMailboxActions,
  forgetUndo,
  onUndoableAction,
  registerUndo,
  registerRedo,
  takeRedo,
  takeUndo,
  type UndoAction,
} from "./undo.ts";

const archive = summarizeLabelChange([], ["INBOX"], "conversation", () => undefined);
const row = (threadId: string, accountId = "personal"): UndoAction => ({
  kind: "modifyThread",
  params: { accountId, threadId, addLabelIds: ["INBOX"] },
});

afterEach(clearUndo);

describe("undoing mailbox changes", () => {
  it("only keeps rows still owned when a pending bulk Undo finishes", () => {
    registerRedo(
      { kind: "batch", actions: [row("same"), row("same", "other")] },
      (id) => id === "other",
    );
    const redo = takeRedo();
    expect(redo).toMatchObject({ kind: "batch", actions: [{ params: { accountId: "other" } }] });
  });

  it("removes a reconfigured mailbox from undo, redo and unfinished groups", () => {
    const changed = row("same");
    const other = row("same", "other");
    beginUndoGroup(2);
    registerUndo(changed, archive);
    registerUndo(other, archive);
    registerRedo(changed);
    beginUndoGroup(2);
    registerUndo(changed, archive);
    forgetMailboxActions(new Set(["personal"]));
    const latest = row("other", "other");
    registerUndo(latest, archive);
    expect(takeUndo()).toBe(latest);
    expect(takeUndo()).toEqual({ kind: "batch", actions: [other] });
    expect(takeUndo()).toBeNull();
    expect(takeRedo()).toBeNull();
  });
  it("announces the kind of an action without requiring the phone to parse English", () => {
    const listener = vi.fn();
    const off = onUndoableAction(listener);
    try {
      beginUndoGroup(2);
      registerUndo(row("1"), archive);
      registerUndo(row("2"), archive);
      expect(listener).toHaveBeenCalledExactlyOnceWith(
        "Archived 2 conversations",
        expect.objectContaining({ kind: "batch" }),
        "archive",
      );
    } finally {
      off();
    }
  });

  it("keeps successful rows when a grouped change rolls back, even with repeated ids", () => {
    const failed = row("same");
    const kept = row("same", "other");
    beginUndoGroup(2);
    registerUndo(failed, archive);
    registerUndo(kept, archive);
    expect(forgetUndo(failed)).toBe(true);
    expect(forgetUndo(failed)).toBe(false);
    expect(takeUndo()).toEqual({ kind: "batch", actions: [kept] });
    expect(takeUndo()).toBeNull();
  });

  it("drops the last failed row and never registers an empty undo", () => {
    const one = row("1");
    const two = row("2");
    beginUndoGroup(2);
    registerUndo(one, archive);
    registerUndo(two, archive);
    expect(forgetUndo(two)).toBe(true);
    expect(forgetUndo(one)).toBe(true);
    expect(takeUndo()).toBeNull();
  });

  it("forgets a rolled-back change before a group closes", () => {
    const failed = row("1");
    const kept = row("2");
    beginUndoGroup(2);
    registerUndo(failed, archive);
    expect(forgetUndo(failed)).toBe(true);
    registerUndo(kept, archive);
    expect(takeUndo()).toBe(kept);
  });

  it("does not announce partial work after a mailbox is cleared", () => {
    const listener = vi.fn();
    const off = onUndoableAction(listener);
    try {
      beginUndoGroup(2);
      registerUndo(row("1"), archive);
      clearUndo();
      expect(listener).not.toHaveBeenCalled();
      expect(takeUndo()).toBeNull();
    } finally {
      off();
    }
  });
});
