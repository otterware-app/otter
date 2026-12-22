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

async function launchAgents() {
  const [, state] = await Promise.all([ensureShellPath(), invokeBackend("agent:providers")]);
  const agents = await Promise.all(
    (["claude", "codex"] as const).map(async (id) => {
      // The first one added, else the CLI on PATH as it comes.
      const settings = (state.providers.find((p) => p.kind === id)?.settings ?? {}) as {
        binaryPath?: string;
        homePath?: string;
        model?: string;
      };
      const binary = await supportBinary(settings.binaryPath ?? "", id);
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
  );
  return agents.filter((agent) => agent !== null);
}

export function registerSupportHandlers(): void {
  handleShell("support:terminals", () =>
    getSupportTerminals(app.getPath("userData"), hostOS.terminals),
  );
  handleShell("support:setTerminal", (_event, params: unknown) =>
    setSupportTerminal(
      app.getPath("userData"),
      hostOS.terminals,
      (params as { id?: unknown } | undefined)?.id,
    ),
  );
  handleShell("support:resumeSession", () => resumeSupportSession(app.getPath("userData")));
  handleShell("support:readDraft", (_event, params: unknown) =>
    readSupportDraft(app.getPath("userData"), (params as { id?: unknown } | undefined)?.id),
  );
  handleShell("support:forgetSession", (_event, params: unknown) =>
    forgetSupportSession(app.getPath("userData"), (params as { id?: unknown } | undefined)?.id),
  );
  handleShell("support:showFiles", async (_event, params: unknown) => {
    const id = (params as { id?: unknown } | undefined)?.id;
    const session = await resumeSupportSession(app.getPath("userData"));
    if (!session || session.id !== id) throw new Error("Invalid support session.");
    shell.showItemInFolder(path.join(supportDirectory(app.getPath("userData"), id), "report.md"));
  });
  handleShell("support:takeRequested", async () => {
    const requested = reportRequested;
    reportRequested = false;
    return requested;
  });
  handleShell("support:agents", async (): Promise<SupportAgent[]> =>
    (await launchAgents()).map(({ id, label }) => ({ id, label })),
  );

  handleShell("support:launchAgent", (_event, params: unknown) => launchSupportAgent(params));
}

async function launchSupportAgent(params: unknown): Promise<SupportSession> {
  const request = parseSupportRequest(params);
  const agent = (await launchAgents()).find((item) => item.id === request.agent);
  if (!agent)
    throw new Error(
      "This agent is no longer available. Download the report or check its path in Settings → Agents.",
    );
  const screenshot = request.screenshot ? screenshotEvidence(request.screenshot) : null;
  const diagnostics = request.diagnostics ? diagnosticsEvidence(request.diagnostics) : null;
  const id = randomUUID();
  const directory = supportDirectory(app.getPath("userData"), id);
  await writeSupportFiles(
    directory,
    request,
    [diagnostics, screenshot].filter((item) => item !== null),
  );
  const launcher = path.join(directory, hostOS.terminals.launcher.fileName);
  await fs.writeFile(
    launcher,
    buildSupportLauncher({
      ...agent,
      agent: agent.id,
      directory,
      searchPath: process.env.PATH ?? "/usr/bin:/bin",
      shebang: hostOS.terminals.launcher.shebang,
    }),
    { mode: 0o700 },
  );
  await openSupportTerminal(app.getPath("userData"), hostOS.terminals, launcher).catch(() => {
    throw new Error(
      "Couldn't open your terminal. Choose another terminal in the report actions menu, or download the report.",
    );
  });
  const session: SupportSession = {
    id,
    agent: request.agent,
    report: request.report,
    body: request.body,
    diagnostics: request.diagnostics ?? null,
    hasScreenshot: screenshot !== null,
  };
  await rememberSupportSession(app.getPath("userData"), session);
  return session;
}

async function writeSupportFiles(
  directory: string,
  { report, body }: SupportRequest,
  evidence: SupportEvidence[],
) {
  const write = (filename: string, contents: string | Uint8Array) =>
    fs.writeFile(path.join(directory, filename), contents, { mode: 0o600 });
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const { filename, contents } of evidence) await write(filename, contents);
  const prompt = buildSupportPrompt(`# ${report.title}\n\n${body}`, true, report);
  await write("prompt.md", prompt + evidence.map((item) => item.instruction).join(""));
  await write("report.md", body);
}
