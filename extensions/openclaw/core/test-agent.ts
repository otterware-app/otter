import { evaluate } from "@otter/core/extension-kit";
import type { AgentContext } from "@otter/core/extension-kit";
import { type Mock, vi } from "vite-plus/test";

/** An OpenClaw agent for tests: its secrets in `stored`. */
export function testAgent(
  secrets: Record<string, string> = { token: "test-token" },
  id = "openclaw-1",
): AgentContext & {
  stored: Map<string, string>;
  deleted: Set<string>;
  recheck: Mock<() => void>;
} {
  const stored = new Map(Object.entries(secrets));
  const deleted = new Set<string>();
  return {
    id,
    stored,
    deleted,
    chatDeleted: (sessionId) => evaluate(() => deleted.has(sessionId)),
    recheck: vi.fn<() => void>(),
    secrets: {
      get: (name) => evaluate(() => stored.get(name) ?? ""),
      set: (name, value) => evaluate(() => void stored.set(name, value)),
      delete: (name) => evaluate(() => void stored.delete(name)),
    },
  };
}
