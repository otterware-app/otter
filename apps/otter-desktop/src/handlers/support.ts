import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { handleShell } from "./ipc.ts";
import { app, shell } from "electron";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { buildSupportPrompt, type SupportAgent, type SupportSession } from "@otter/shared/support";
import { invokeBackend } from "../backend-host.ts";
import { hostOS } from "../os/index.ts";
import { ensureShellPath } from "../services/agent/shell-path.ts";
import { buildSupportLauncher, supportBinary } from "../services/support-launcher.ts";
import {
  getSupportTerminals,
  openSupportTerminal,
  setSupportTerminal,
} from "../services/support-terminal.ts";
import {
  diagnosticsEvidence,
  parseSupportRequest,
  screenshotEvidence,
  type SupportEvidence,
  type SupportRequest,
} from "../services/support-request.ts";
import {
  forgetSupportSession,
  readSupportDraft,
  rememberSupportSession,
  resumeSupportSession,
  supportDirectory,
} from "../services/support-session.ts";

let reportRequested = false;

/** A Help-menu request survives creating a new main window. */
export function requestSupportReport(): void {
  reportRequested = true;
}

const launchAgents = Effect.gen(function* () {
  const [, state] = yield* Effect.all(
    [attempt(ensureShellPath), attempt(() => invokeBackend("agent:providers"))],
    { concurrency: "unbounded" },
  );
  const agents = yield* Effect.forEach(
    ["claude", "codex"] as const,
    Effect.fnUntraced(function* (id) {
      // The first one added, else the CLI on PATH as it comes.
      const settings = (state.providers.find((p) => p.kind === id)?.settings ?? {}) as {
        binaryPath?: string;
        homePath?: string;
        model?: string;
      };
      const binary = yield* supportBinary(settings.binaryPath ?? "", id);
      return binary
        ? {
            id,
            label: id === "claude" ? "Claude Code" : "Codex",
            binary,
            homePath: settings.homePath ?? "",
            model: settings.model ?? "",
          }
        : null;
    }),
    { concurrency: "unbounded" },
  );
  return agents.filter((agent) => agent !== null);
});

export function registerSupportHandlers(): void {
  handleShell("support:terminals", () =>
    Effect.runPromise(getSupportTerminals(app.getPath("userData"), hostOS.terminals)),
  );
  handleShell("support:setTerminal", (_event, params: unknown) =>
    Effect.runPromise(
      setSupportTerminal(
        app.getPath("userData"),
        hostOS.terminals,
        (params as { id?: unknown } | undefined)?.id,
      ),
    ),
  );
  handleShell("support:resumeSession", () =>
    Effect.runPromise(resumeSupportSession(app.getPath("userData"))),
  );
  handleShell("support:readDraft", (_event, params: unknown) =>
    Effect.runPromise(
      readSupportDraft(app.getPath("userData"), (params as { id?: unknown } | undefined)?.id),
    ),
  );
  handleShell("support:forgetSession", (_event, params: unknown) =>
    Effect.runPromise(
      forgetSupportSession(app.getPath("userData"), (params as { id?: unknown } | undefined)?.id),
    ),
  );
  handleShell("support:showFiles", async (_event, params: unknown) => {
    const id = (params as { id?: unknown } | undefined)?.id;
    const session = await Effect.runPromise(resumeSupportSession(app.getPath("userData")));
    if (!session || session.id !== id) throw new Error("Invalid support session.");
    shell.showItemInFolder(path.join(supportDirectory(app.getPath("userData"), id), "report.md"));
  });
  handleShell("support:takeRequested", async () => {
    const requested = reportRequested;
    reportRequested = false;
    return requested;
  });
  handleShell("support:agents", async (): Promise<SupportAgent[]> =>
    (await Effect.runPromise(launchAgents)).map(({ id, label }) => ({ id, label })),
  );

  handleShell("support:launchAgent", (_event, params: unknown) =>
    Effect.runPromise(launchSupportAgent(params)),
  );
}

const launchSupportAgent = Effect.fnUntraced(function* (params: unknown) {
  const request = yield* evaluate(() => parseSupportRequest(params));
  const agent = (yield* launchAgents).find((item) => item.id === request.agent);
  if (!agent)
    return yield* Effect.fail(
      new Error(
        "This agent is no longer available. Download the report or check its path in Settings → Agents.",
      ),
    );
  const screenshot = yield* evaluate(() =>
    request.screenshot ? screenshotEvidence(request.screenshot) : null,
  );
  const diagnostics = yield* evaluate(() =>
    request.diagnostics ? diagnosticsEvidence(request.diagnostics) : null,
  );
  const id = randomUUID();
  const directory = supportDirectory(app.getPath("userData"), id);
  yield* writeSupportFiles(
    directory,
    request,
    [diagnostics, screenshot].filter((item) => item !== null),
  );
  const launcher = path.join(directory, hostOS.terminals.launcher.fileName);
  yield* attempt(() =>
    fs.writeFile(
      launcher,
      buildSupportLauncher({
        ...agent,
        agent: agent.id,
        directory,
        searchPath: process.env.PATH ?? "/usr/bin:/bin",
        shebang: hostOS.terminals.launcher.shebang,
      }),
      { mode: 0o700 },
    ),
  );
  yield* openSupportTerminal(app.getPath("userData"), hostOS.terminals, launcher).pipe(
    Effect.mapError(
      () =>
        new Error(
          "Couldn't open your terminal. Choose another terminal in the report actions menu, or download the report.",
        ),
    ),
  );
  const session: SupportSession = {
    id,
    agent: request.agent,
    report: request.report,
    body: request.body,
    diagnostics: request.diagnostics ?? null,
    hasScreenshot: screenshot !== null,
  };
  yield* rememberSupportSession(app.getPath("userData"), session);
  return session;
});

const writeSupportFiles = Effect.fnUntraced(function* (
  directory: string,
  { report, body }: SupportRequest,
  evidence: SupportEvidence[],
) {
  const write = (filename: string, contents: string | Uint8Array) =>
    attempt(() => fs.writeFile(path.join(directory, filename), contents, { mode: 0o600 }));
  yield* attempt(() => fs.mkdir(directory, { recursive: true, mode: 0o700 }));
  for (const { filename, contents } of evidence) yield* write(filename, contents);
  const prompt = buildSupportPrompt(`# ${report.title}\n\n${body}`, true, report);
  yield* write("prompt.md", prompt + evidence.map((item) => item.instruction).join(""));
  yield* write("report.md", body);
});
