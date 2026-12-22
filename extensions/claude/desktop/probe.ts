import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import { z } from "zod";
import * as Effect from "effect/Effect";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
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

const transient = z.union([
  z.object({ signal: z.enum(["SIGTERM", "SIGKILL", "SIGHUP"]) }),
  z.object({ code: z.enum(["EAGAIN", "ETXTBSY"]) }),
]);
export const claudeVersion = Effect.fnUntraced(function* (
  settings: ClaudeSettings,
  activity: AgentActivity,
) {
  const check = Effect.tryPromise({
    try: (signal) =>
      runFile(claudeBinary(settings), ["--version"], { env: claudeEnv(settings), signal }),
    catch: (error) => error,
  }).pipe(
    Effect.timeoutOrElse({
      duration: VERSION_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          Object.assign(new Error("Claude version check timed out."), { signal: "SIGTERM" }),
        ),
    }),
  );
  const output = yield* check.pipe(
    Effect.retry({
      times: 1,
      while: (error) => {
        if (!transient.safeParse(error).success || activity.closed) return false;
        return Fiber.await(activity.run(Effect.sleep(250))).pipe(
          Effect.map((exit) => Exit.isSuccess(exit) && !activity.closed),
        );
      },
    }),
  );
  return `${output.stdout}${output.stderr}`.match(/\d+\.\d+\.\d+/)?.[0] ?? "";
});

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

const text = z.string().optional().catch(undefined);
const model = z.object({
  value: z.string(),
  displayName: z.string(),
  supportedEffortLevels: z.array(z.string()).catch([]),
  supportsFastMode: z.boolean().catch(false),
});
type ModelInfo = z.infer<typeof model>;
const initialization = z.object({
  models: z.array(model),
  commands: z.array(z.object({ name: z.string(), description: text })).catch([]),
  account: z
    .object({ subscriptionType: text, tokenSource: text, apiProvider: text, email: text })
    .nullish(),
});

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

  const prompts = yield* Effect.acquireRelease(Effect.sync(promptQueue), (q) =>
    Effect.sync(() => q.close()),
  );
  const q = yield* Effect.acquireRelease(
    evaluate(() =>
      query({
        prompt: prompts.messages,
        options: {
          persistSession: false,
          pathToClaudeCodeExecutable: claudeBinary(settings),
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
    (query) => evaluate(() => query.close()).pipe(Effect.ignore),
  );
  const value = yield* attempt(() => q.initializationResult());
  const init = yield* evaluate(() => initialization.parse(value));
  const models = init.models.map((m) => ({
    slug: m.value,
    name: m.displayName,
    ...(m.value === "default" ? { isDefault: true } : {}),
    options: modelOptions(m),
  }));
  const skills = init.commands.map((c) => ({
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
