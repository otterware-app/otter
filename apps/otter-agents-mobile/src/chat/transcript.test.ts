import { layoutReplies } from "@otter/client/agents/chat-runs";
import type { ChatTurn } from "@otter/contracts/chats";
import { describe, expect, it } from "vite-plus/test";

import { transcriptItems } from "./transcript-items.ts";
import { adjacentMatch, selectedMatch, turnOffset } from "./transcript-position.ts";

const now = new Date(2026, 1, 13, 12).getTime();
const yesterday = new Date(2026, 1, 12, 12).getTime();
function items(turns: ChatTurn[], streaming = false) {
  const layouts = layoutReplies(turns, { streaming, asking: false, waiting: false });
  return transcriptItems(
    turns,
    layouts,
    { streaming, detached: true, retryable: true, expanded: new Set() },
    now,
  );
}

describe("phone transcript rows", () => {
  it("shows delivery ticks for each group of messages, including a steer and a pending reply", () => {
    const rows = items([
      { id: "1", role: "user", text: "First" },
      { id: "2", role: "user", text: "Also" },
      { id: "3", role: "assistant", text: "Done", finishedAt: yesterday },
      { id: "4", role: "user", text: "And", intent: "steer" },
      { id: "5", role: "assistant", text: "" },
      { id: "6", role: "user", text: "Queued" },
    ]);
    expect(rows.map((row) => row.answered)).toEqual([2, 2, 0, 1, 0, 0]);
    expect(rows[0]).toMatchObject({ gap: 4, joinsAbove: false, joinsBelow: true });
    expect(rows[1]).toMatchObject({ gap: 12, joinsAbove: true, joinsBelow: false });
    expect(rows[4].continued).toBe(true);
  });

  it("dates messages across an undated turn and leaves retry on the disconnected reply", () => {
    const turns: ChatTurn[] = [
      { id: "1", role: "user", text: "First", startedAt: yesterday },
      { id: "2", role: "assistant", text: "" },
      { id: "3", role: "user", text: "Yesterday", startedAt: yesterday },
      { id: "4", role: "assistant", text: "", startedAt: now },
    ];
    const rows = items(turns);
    expect(rows.map((r) => r.day)).toEqual(["Yesterday", null, null, "Today"]);
    expect(rows[1].row).toMatchObject({ detached: false, retry: false });
    expect(rows[3].row).toMatchObject({ detached: true, retry: true });
    expect(items(turns, true)[3].row).toMatchObject({ detached: false, retry: false });
  });
});

describe("finding a message", () => {
  it("keeps the active turn as matches stream and recovers when the turn vanishes", () => {
    expect(selectedMatch(["new", "1", "2"], "2")).toEqual({ at: 2, turnId: "2" });
    expect(selectedMatch(["new", "1"], "2")).toEqual({ at: 0, turnId: "new" });
    expect(selectedMatch([], "2").turnId).toBeUndefined();
    expect(adjacentMatch(["1", "2"], 0, -1)).toBe("2");
    expect(adjacentMatch(["1", "2"], 1, 1)).toBe("1");
    expect(adjacentMatch([], 0, 1)).toBeNull();
  });

  it("reveals just enough between the Find bar and keyboard and clamps the first message", () => {
    const viewport = { above: 110, bottom: 390, offset: 200 };
    expect(turnOffset({ ...viewport, top: 330, height: 120 })).toBe(200);
    expect(turnOffset({ ...viewport, top: 270, height: 100 })).toBe(160);
    expect(turnOffset({ ...viewport, top: 520, height: 100 })).toBe(230);
    expect(turnOffset({ ...viewport, top: 520, height: 500 })).toBe(410);
    expect(turnOffset({ ...viewport, top: 30, height: 40 })).toBe(0);
  });
});
