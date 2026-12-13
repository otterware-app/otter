import { mobileExtensions } from "./extensions";
import { flushChats } from "@otter/client/agents/chat-store";
import { agentApi } from "@otter/client/agents/api";
import { useTalk } from "@otter/client/agents/talk";
import { otterApi } from "@otter/client/otter-account";
import { startHeartbeat, startUsage, type UsageEvents } from "@otter/client/usage";
import { watchLongTasks } from "@otter/mobile/long-tasks";
import { native } from "@otter/mobile/native";
import { startMobileCore } from "@otter/mobile/start";
import {
  beforeUpdateRestart,
  holdUpdateRestart,
  installAppUpdateChecks,
} from "@otter/mobile/updates";
import { phoneUsage } from "@otter/mobile/usage";

import { startPhoneReports, followPhoneReports } from "@otter/mobile/error-reports";

/** `pnpm dev:mobile:agents:fake`: core's made-up account, agents and chats, no network. */
export const FAKE = process.env.EXPO_PUBLIC_OTTER_DATA === "fake";

/** `pnpm agents-server json`: the account's agents connect to this Mac's gateways, and are real. */
const AGENTS = __DEV__ ? process.env.EXPO_PUBLIC_OTTER_AGENTS : undefined;

/** The self-test and the long-task watch: in development builds and builds over the fake, never in a release. */
export const DEV_TOOLS = __DEV__ || FAKE;

const reports = startPhoneReports("agents", { fake: FAKE });
export const errorReportsAvailable = Boolean(reports);

const usage = phoneUsage("agents", { fake: FAKE });
/** Whether this build sends anonymous usage: the choice is offered only then. */
export const usageAvailable = usage !== undefined;

if (DEV_TOOLS) watchLongTasks();

const existing = FAKE ? undefined : native.existingAgentSettings();

/** Otter Agents has no mail: the Otter account, its agents and chats, Otter Drive, preferences and realtime. */
export const coreStarted = startMobileCore({
  secretsService: "dev.otterware.agents",
  modules: [],
  extensions: mobileExtensions,
  existingDeviceId: existing?.deviceId,
  existingAgentOutbox: existing?.deviceId ? (user) => native.existingAgentOutbox(user) : undefined,
  initialStorage: existing?.notifications === "off" ? { "otter:notifications": "off" } : undefined,
  fake: FAKE,
  agents: AGENTS,
  relayUrl: process.env.EXPO_PUBLIC_OTTER_RELAY_URL,
  errorReports: errorReportsAvailable,
  usage,
});

void coreStarted.then(() => {
  if (reports) followPhoneReports(reports);
  startUsage();
  startHeartbeat(usageSnapshot);
});

beforeUpdateRestart(flushChats);
// A call goes on in the background: an update waits for it to end.
holdUpdateRestart(() => useTalk.getState().call !== null);
installAppUpdateChecks();

/** What the day's heartbeat says of this phone: the kinds of agents, never which. */
async function usageSnapshot(): Promise<UsageEvents["app_opened"]> {
  const [agents, otter] = await Promise.all([
    agentApi.providers().catch(() => null),
    otterApi.getState().catch(() => null),
  ]);
  return {
    agent_kinds: agents?.providers.map((p) => p.kind) ?? [],
    otter_account: Boolean(otter?.user),
  };
}
