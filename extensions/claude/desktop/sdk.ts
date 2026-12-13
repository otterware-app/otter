import type { Done } from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import os from "node:os";
import path from "node:path";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type ClaudeSettings } from "./settings.ts";

export const loadClaudeSdk = () => import("@anthropic-ai/claude-agent-sdk");

function expandHome(p: string): string {
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

export function claudeBinary(settings: ClaudeSettings): string {
  return expandHome(settings.binaryPath.trim()) || "claude";
}

/** CLAUDE_CONFIG_DIR isolates config without touching HOME (OAuth keeps working). */
export function claudeEnv(settings: ClaudeSettings): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  // When the app itself was started from a Claude Code session, its session
  // variables would make our `claude` act as that session's child (and ignore
  // the user's own login). Start from a clean slate.
  for (const key of Object.keys(env)) {
    if (
      /^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK|CLAUDE_EFFORT$|CLAUDE_PID$|ELECTRON_RUN_AS_NODE$)/.test(
        key,
      )
    )
      delete env[key];
  }
  // Claude finds its login in the Keychain by account name; the app's backend
  // runs without USER/LOGNAME, which reads as "Not logged in".
  const username = os.userInfo().username;
  env.USER ??= username;
  env.LOGNAME ??= username;
  env.HOME ??= os.homedir();
  if (settings.homePath.trim()) env.CLAUDE_CONFIG_DIR = expandHome(settings.homePath.trim());
  return env;
}

export function promptQueue() {
  const queue = Effect.runSync(Queue.unbounded<SDKUserMessage, Done>());
  return {
    messages: Stream.toAsyncIterable(Stream.fromQueue(queue)),
    push: (message: SDKUserMessage) => Queue.offerUnsafe(queue, message),
    close: () => Queue.endUnsafe(queue),
  };
}
