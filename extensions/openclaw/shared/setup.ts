import type { TaskModel } from "@otter/contracts/scheduled";

export type FastMode = boolean | "auto" | "ultrafast";

/** How the gateway's agents run, by default or for one agent; null: not set (an agent follows the default). */
export type OpenClawSetup = {
  model: string | null;
  /** Tried in order when the model is unavailable. */
  fallbacks: string[] | null;
  thinking: string | null;
  fast: FastMode | null;
  /** For small jobs (titles, progress notes); "": none. */
  utilityModel: string | null;
};

export type OpenClawAgent = OpenClawSetup & {
  id: string;
  name: string;
  avatar: string | null;
  emoji: string | null;
};

export type OpenClawModel = TaskModel & {
  thinkingLevels: { id: string; label: string }[];
  thinkingDefault: string | null;
  /** False when fast mode does nothing for it. */
  fast: boolean;
};

/** The gateway's agents as Settings shows them: its defaults, and each agent's own. */
export type OpenClawModels = {
  defaults: OpenClawSetup;
  agents: OpenClawAgent[];
  models: OpenClawModel[];
};

/** What a change names is set (null: back to not set); the rest stays. */
export type OpenClawChange = Partial<OpenClawSetup> & { name?: string; avatar?: string | null };
