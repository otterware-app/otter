import { describe, expect, it } from "vite-plus/test";
import { runRequests } from "@otter/client/agents/composer";
import { pendingCard } from "./pending-card";
import { composerShortcut } from "./shortcuts";

const run = { provider: "agent", convoId: "chat", requestId: "turn-1" };
const approval = (requestId: string, id = "shared") => ({
  requestId,
  approval: { id, kind: "tool" as const, title: "Read", choices: [] },
});
const question = (requestId: string) => ({
  requestId,
  question: { id: "shared", questions: [], expiresAt: 100 },
});

describe("composer request cards", () => {
  it("passes the original request to the client and counts only the current run's approvals", () => {
    const first = approval(run.requestId);
    const second = approval(run.requestId, "next");
    const prompts = {
      approvals: [approval("other-turn"), first, second],
      questions: [question(run.requestId)],
    };
    const pending = pendingCard(runRequests(run, prompts));
    expect(pending?.request).toBe(first);
    expect(pending?.count).toBe(2);
    expect(pendingCard(runRequests(null, prompts))).toBeNull();
  });
  it("discards local response state when the type or run changes despite a repeated provider ID", () => {
    const first = pendingCard({ approvals: [approval("a")], questions: [] });
    const second = pendingCard({ approvals: [approval("b")], questions: [] });
    const pending = question("b");
    const third = pendingCard({ approvals: [], questions: [pending] });
    expect(third?.request).toBe(pending);
    expect(new Set([first?.key, second?.key, third?.key]).size).toBe(3);
  });
});

const key = (key: string) => ({
  key,
  defaultPrevented: false,
  isComposing: false,
  shiftKey: false,
});
const editing = { editing: true, pickingSkill: false, canRemoveSkill: false };
const picking = { ...editing, pickingSkill: true };

describe("composer shortcuts", () => {
  it("gives skill selection priority over sending and queued edits", () => {
    expect(composerShortcut(key("ArrowUp"), picking)).toBe("previous-skill");
    expect(composerShortcut(key("ArrowDown"), picking)).toBe("next-skill");
    expect(composerShortcut(key("Enter"), picking)).toBe("pick-skill");
    expect(composerShortcut(key("Tab"), picking)).toBe("pick-skill");
    expect(composerShortcut(key("Escape"), picking)).toBe("dismiss-skills");
    expect(composerShortcut(key("Escape"), editing)).toBe("cancel-edit");
    expect(composerShortcut(key("Enter"), editing)).toBe("send");
  });
  it("leaves composed text, modified Enter, and handled shortcuts alone", () => {
    for (const name of ["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "Backspace"]) {
      expect(composerShortcut({ ...key(name), isComposing: true }, picking)).toBeUndefined();
      expect(composerShortcut({ ...key(name), defaultPrevented: true }, picking)).toBeUndefined();
    }
    expect(composerShortcut({ ...key("Enter"), shiftKey: true }, editing)).toBeUndefined();
    expect(composerShortcut(key("Backspace"), editing)).toBeUndefined();
    expect(composerShortcut(key("Backspace"), { ...editing, canRemoveSkill: true })).toBe(
      "remove-skill",
    );
  });
});
