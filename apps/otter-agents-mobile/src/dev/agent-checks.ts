import { agentApi, type ProviderSnapshot } from "@otter/extension-agents/client/api";
import {
  deleteConversation,
  isBlank,
  newChat,
  sendMessage,
  useChats,
} from "@otter/extension-agents/client/chat-store";
import { longTasks } from "@otter/mobile/long-tasks";
import { assertCheck, type Check } from "@otter/mobile/self-test";
import { startup } from "@otter/mobile/start";

function until<T>(read: () => T | undefined, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const value = read();
      if (value === undefined) return false;
      off();
      clearTimeout(timer);
      resolve(value);
      return true;
    };
    const off = useChats.subscribe(() => void check());
    const timer = setTimeout(() => {
      off();
      reject(new Error(`No ${what} within ${ms / 1000} s.`));
    }, ms);
    check();
  });
}

const usable = (p: ProviderSnapshot) => p.enabled && p.status !== "error" && p.installed;

/** Through the bridge and @otter/client, as a screen would: over core's fake. */
export const roundTripChecks: Check[] = [
  {
    name: "Startup",
    async run() {
      // React Native's own mark, on the clock `performance.now()` reads.
      const entry = (
        performance as { rnStartupTiming?: { executeJavaScriptBundleEntryPointStart?: number } }
      ).rnStartupTiming?.executeJavaScriptBundleEntryPointStart;
      const js = entry
        ? Math.round(Date.now() - performance.now() + entry - startup.launchedAt)
        : null;
      const ready = startup.coreReadyAt - startup.launchedAt;
      const list = startup.listShownAt ? startup.listShownAt - startup.launchedAt : null;
      const blocks = longTasks(0, startup.listShownAt || Date.now());
      return `after launch: ${js ? `JavaScript at ${js} ms, ` : ""}core ready at ${ready} ms${list ? `, chats listed at ${list} ms` : ""}; longest JS block ${blocks.longest} ms`;
    },
  },
  {
    name: "The agents (agentApi.providers)",
    async run() {
      const { providers } = await agentApi.providers();
      assertCheck(providers.some(usable), "No agent to chat with.");
      return providers.map((p) => `${p.name} (${p.kind})`).join(", ");
    },
  },
  {
    name: "The chats (the chat store)",
    async run() {
      const chats = await until(
        () => (useChats.getState().ready ? useChats.getState().conversations : undefined),
        10_000,
        "chats",
      );
      const listed = chats.filter((c) => !isBlank(c));
      assertCheck(listed.length > 0, "No chats.");
      return `${listed.length} chats`;
    },
  },
  {
    name: "A message and its reply (sendMessage)",
    async run() {
      const { providers } = await agentApi.providers();
      const agent = providers.find(usable)!;
      const convoId = newChat(agent.id);
      // Nothing the scripted agent stops at (it asks on "plan", wants approval on "send"…).
      const question = "Where do things stand with Q4?";
      const sentAt = Date.now();
      sendMessage(
        {
          id: crypto.randomUUID(),
          convoId,
          provider: agent.id,
          question,
          input: question,
          title: "Self-test",
        },
        "queue",
      );
      await until(() => (useChats.getState().runs[convoId] ? true : undefined), 5_000, "run");
      const reply = await until(
        () => {
          const { runs, conversations } = useChats.getState();
          const turn = conversations.find((c) => c.id === convoId)?.turns.at(-1);
          return !runs[convoId] && turn?.role === "assistant" && turn.finishedAt ? turn : undefined;
        },
        60_000,
        "finished reply",
      );
      const blocks = longTasks(sentAt);
      deleteConversation(convoId, agent.id);
      const items = reply.items ?? [];
      const text = items.map((item) => (item.kind === "text" ? item.text : "")).join("");
      const steps = items.filter((item) => item.kind === "step").length;
      assertCheck(
        !reply.error && text.length > 100,
        reply.error ?? `Only ${text.length} characters.`,
      );
      return `${agent.name}: ${text.length} characters and ${steps} steps in ${((Date.now() - sentAt) / 1000).toFixed(1)} s; longest JS block while streaming ${blocks.longest} ms (p95 ${blocks.p95} ms)`;
    },
  },
];
