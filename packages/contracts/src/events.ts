import type { events } from "./rpc/events.ts";
export type Events = { [K in keyof typeof events]: (typeof events)[K]["Type"] };
export type DeliveryOutcome = Events["gmail:delivery"];
export type AgentInAppNotice = Events["agent:inAppNotice"];
export type StartedRun = Events["agent:runStarted"];
export type NotificationAction = Events["notification:action"];
