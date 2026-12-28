import { type ChatTurn, type ChatTurnItem } from "@otter/contracts/chats";
import { type ChatSessionMessage } from "./api.ts";

/** Hydrated user turns show the question, not the context block sent with it. */
function stripHandoff(text: string): string {
  const cut = text.indexOf("\n\n— context from Otter Mail —");
  return cut === -1 ? text : text.slice(0, cut);
}

export function turnsFromMessages(messages: ChatSessionMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let open: ChatTurn | null = null;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === "user") {
      open = null;
      turns.push({ id: `h-${i}`, role: "user", text: stripHandoff(m.text) });
    } else if (m.role === "assistant") {
      if (!open) {
        open = { id: `h-${i}`, role: "assistant", text: "", items: [] };
        turns.push(open);
      }
      if (m.text) open.items!.push({ kind: "text", text: m.text });
      // A compaction is in the session once it's done.
      for (const step of m.toolCalls ?? [])
        open.items!.push({ kind: "step", step, ...(step.compaction ? { output: "" } : {}) });
    } else if (m.role === "system" && m.sender) {
      const item: ChatTurnItem = { kind: "text", id: m.id, text: m.text, sender: m.sender };
      if (open && m.steered) open.items!.push(item);
      else {
        // The id its run's turn has when it's followed, so catching up on it adds no other.
        const id = m.run ? `a-run:${m.run}` : `h-${i}`;
        open = { id, role: "assistant", text: "", items: [item] };
        turns.push(open);
      }
    } else if (m.role === "tool" && open) {
      const pending = open.items!.find((t) => t.kind === "step" && t.output === undefined);
      if (pending?.kind === "step") pending.output = m.text || "(done)";
    }
  }
  return turns.filter((t) => t.role === "user" || (t.items?.length ?? 0) > 0);
}

/**
 * The messages you steered a run with, as you sent them, with the replies after them: the record has
 * one reply after two in a row, where the chat has one after each.
 */
function withSteers(recorded: ChatTurn[], local: ChatTurn[]): ChatTurn[] {
  const steers = local.filter((t) => t.role === "user");
  if (steers.length !== recorded.filter((t) => t.role === "user").length) return recorded;
  let steer: ChatTurn | undefined;
  return recorded.map((turn) => {
    if (turn.role === "user") return (steer = steers.shift()!);
    if (!steer) return turn;
    const reply = local.find((t) => t.id === steer!.id.replace(/^u-/, "a-"));
    return { ...turn, ...(reply && { id: reply.id, startedAt: reply.startedAt }) };
  });
}

export function withTranscript(
  turns: ChatTurn[],
  requestId: string,
  messages: ChatSessionMessage[],
): ChatTurn[] {
  // A run the agent started itself has no message of ours: its turn starts the run.
  const own = turns.findIndex((t) => t.id === `a-${requestId}`);
  let at = turns.findIndex((t) => t.id === `u-${requestId}`);
  if (at < 0) at = own >= 0 ? own - 1 : turns.findLastIndex((t) => t.role === "user");
  // What's said in a call meanwhile isn't in the run's record: it stays, after the run.
  const spoken = turns.slice(at + 1).filter((t) => t.spoken);
  const local = turns.slice(at + 1).filter((t) => !t.spoken);
  const recorded = turnsFromMessages(messages);
  const startedAt = local.find((t) => t.role === "assistant")?.startedAt;
  let next: ChatTurn[];
  if (recorded.length === local.length && recorded.every((t, i) => t.role === local[i].role)) {
    next = local.map((t, i) =>
      t.role === "assistant"
        ? { ...t, text: "", items: recorded[i].items, error: undefined, finishedAt: undefined }
        : t,
    );
  } else {
    // The turn keeps its id (a run of the agent's own is known by it).
    next = withSteers(
      recorded.map((t, i) =>
        i === 0 && t.role === "assistant"
          ? { ...t, id: local[0]?.role === "assistant" ? local[0].id : t.id, startedAt }
          : t,
      ),
      local,
    );
  }
  if (next[next.length - 1]?.role !== "assistant")
    next.push({
      id: next.length === 0 ? `a-${requestId}` : `a-${requestId}-rest`,
      role: "assistant",
      text: "",
      items: [],
      startedAt,
    });
  return [...turns.slice(0, at + 1), ...next, ...spoken];
}
