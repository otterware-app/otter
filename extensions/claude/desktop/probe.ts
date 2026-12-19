import * as Effect from "effect/Effect";
import { promisify } from "node:util";
import { execFile, type ExecFileException } from "node:child_process";
import { agentWorkspace } from "@otter/otter-desktop/extension-kit";
import { attempt, evaluate } from "@otter/core/extension-kit";
import type {
  AgentActivity,
  ProviderModel,
  ProviderModelOption,
  Skill,
} from "@otter/core/extension-kit";
import { type ClaudeSettings } from "./settings.ts";
import { claudeBinary, claudeEnv, loadClaudeSdk, promptQueue } from "./sdk.ts";

const VERSION_TIMEOUT_MS = 10_000;

const runFile = promisify(execFile);

export async function claudeVersion(settings: ClaudeSettings, activity: AgentActivity) {
  const check = () =>
    runFile(claudeBinary(settings), ["--version"], {
      timeout: VERSION_TIMEOUT_MS,
      env: claudeEnv(settings),
      signal: activity.signal,
    });
  const { stdout, stderr } = await check().catch(async (error: ExecFileException) => {
    const interrupted =
      error.signal === "SIGTERM" || error.signal === "SIGKILL" || error.signal === "SIGHUP";
    const busy = error.code === "EAGAIN" || error.code === "ETXTBSY";
    if ((!interrupted && !busy) || !(await activity.wait(250))) throw error;
    activity.signal.throwIfAborted();
    return check();
  });
  return `${stdout}${stderr}`.match(/\d+\.\d+\.\d+/)?.[0] ?? "";
}

function authLabel(account: {
  subscriptionType?: string;
  tokenSource?: string;
  apiProvider?: string;
}): string | undefined {
  const token = account.tokenSource?.toLowerCase().replace(/[\s_-]+/g, "");
  if (token === "apikey" || token === "anthropicapikey" || token === "anthropicauthtoken")
    return "Claude API Key";
  if (account.apiProvider === "bedrock") return "Amazon Bedrock";
  if (account.apiProvider === "vertex") return "Google Vertex";
  const plan = account.subscriptionType?.trim();
  if (!plan) return undefined;
  return /^claude/i.test(plan) ? plan : `Claude ${plan}`;
}

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

type ModelInfo = {
  value: string;
  displayName: string;
  supportedEffortLevels?: string[];
  supportsFastMode?: boolean;
};

function modelOptions(m: ModelInfo): ProviderModelOption[] {
  const options: ProviderModelOption[] = [];
  const efforts = m.supportedEffortLevels ?? [];
  if (efforts.length > 0) {
    options.push({
      id: "reasoningEffort",
      label: "Reasoning",
      choices: [
        {
          id: "",
          label: "Default",
          description: "Claude Code's effort for this model",
          isDefault: true,
        },
        ...efforts.map((e) => ({ id: e, label: EFFORT_LABELS[e] ?? e })),
      ],
    });
  }
  if (m.supportsFastMode) {
    options.push({
      id: "serviceTier",
      label: "Fast Mode",
      choices: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "fast",
          label: "Fast",
          description: "Faster output, increased usage",
        },
      ],
    });
  }
  return options;
}

type ProbeResult = {
  models: ProviderModel[];
  skills: Skill[];
  auth: ReturnType<typeof authLabel>;
  email?: string;
};

export const probe = Effect.fn("Claude.probe")(function* (settings: ClaudeSettings) {
  const { query } = yield* attempt(loadClaudeSdk);
  const cwd = yield* attempt(agentWorkspace);
  const abort = new AbortController();
  const prompts = promptQueue();
  const q = yield* Effect.acquireRelease(
    evaluate(() =>
      query({
        prompt: prompts.messages,
        options: {
          persistSession: false,
          pathToClaudeCodeExecutable: claudeBinary(settings),
          abortController: abort,
          settingSources: ["user", "project", "local"],
          settings: { disableAllHooks: true },
          allowedTools: [],
          mcpServers: {},
          strictMcpConfig: true,
          env: {
            ...claudeEnv(settings),
            ENABLE_CLAUDEAI_MCP_SERVERS: "false",
            CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
            CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
          },
          cwd,
          stderr: () => {},
        },
      }),
    ),
    (query) =>
      Effect.sync(() => {
        prompts.close();
        abort.abort();
        query.close();
      }),
  );
  const init = yield* attempt(() => q.initializationResult());
  const models = (init.models as ModelInfo[]).map((m) => ({
    slug: m.value,
    name: m.displayName,
    ...(m.value === "default" ? { isDefault: true } : {}),
    options: modelOptions(m),
  }));
  const skills = (init.commands ?? []).map((c: { name: string; description?: string }) => ({
    name: c.name,
    description: c.description ?? "",
    category: null,
  }));
  return {
    models,
    skills,
    auth: authLabel(init.account ?? {}),
    email: init.account?.email,
  } satisfies ProbeResult;
});
