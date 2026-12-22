import type { GatewayEvent } from "./rows.ts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { AgentActivity, ChatProvider } from "@otter/core/extension-kit";
import type { createConnection } from "./connection.ts";
import type { Gateway } from "./gateway.ts";
import type { OpenClawSettings } from "./settings.ts";
import type { Turn } from "./run-state.ts";

export type Session = {
  activity: AgentActivity;
  connection: ReturnType<typeof createConnection>;
  turns: Map<string, Turn>;
  listeners: Set<(event: GatewayEvent) => void>;
  closeListeners: Set<(client: Gateway["client"]) => void>;
};

export type Methods<K extends keyof ChatProvider<OpenClawSettings>> = Required<
  Pick<ChatProvider<OpenClawSettings>, K>
>;

export const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000];

const reconnectDelay = (attempt: number): number =>
  RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];

export const reconnectSchedule = (offset = 0) =>
  Schedule.forever.pipe(
    Schedule.addDelay(({ attempt }) => Effect.succeed(reconnectDelay(attempt - 1 + offset))),
  );
