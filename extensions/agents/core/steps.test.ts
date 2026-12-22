import { describe, expect, it } from "vite-plus/test";

import { claudeStep, codexStep, hermesStep, openClawStep } from "./steps.ts";

describe("tool steps", () => {
  it("names Otter's tools by their titles, whichever agent calls them", () => {
    const expected = {
      kind: "tool",
      title: "Search mail",
      source: "Otter",
      detail: '{"query":"from:unid.be"}',
    };
    expect(claudeStep("mcp__otter__search_mail", { query: "from:unid.be" })).toEqual(expected);
    expect(claudeStep("mcp__otter-mail__search_mail", { query: "from:unid.be" })).toEqual(expected);
    expect(
      codexStep({
        type: "mcpToolCall",
        server: "otter-mail",
        tool: "search_mail",
        arguments: { query: "from:unid.be" },
      }),
    ).toEqual(expected);
  });

  it("groups other integrations under their own name", () => {
    expect(claudeStep("mcp__linear__create_issue", {})).toEqual({
      kind: "tool",
      title: "Create issue",
      source: "Linear",
    });
  });

  it("reads reading a skill's instructions as reading the skill", () => {
    const skill = "Read Chris Google Accounts skill";
    expect(
      claudeStep("Read", { file_path: "/Users/c/.claude/skills/chris-google-accounts/SKILL.md" })
        ?.title,
    ).toBe(skill);
    expect(
      codexStep({
        type: "commandExecution",
        command: "/bin/zsh -lc 'cat /Users/c/.codex/skills/chris-google-accounts/SKILL.md'",
        commandActions: [
          { type: "unknown", command: "cat /Users/c/.codex/skills/chris-google-accounts/SKILL.md" },
        ],
      })?.title,
    ).toBe(skill);
    expect(hermesStep("skill_view", "chris-google-accounts").title).toBe(skill);
  });

  it("shows commands without Codex's shell wrapper", () => {
    expect(codexStep({ type: "commandExecution", command: "/bin/zsh -lc 'git status'" })).toEqual({
      kind: "command",
      title: "Ran git status",
      detail: "git status",
    });
    expect(claudeStep("Bash", { command: "git status" })?.title).toBe("Ran git status");
    expect(hermesStep("terminal", '{"command":"git status"}').title).toBe("Ran git status");
  });

  it("leaves out Claude's own bookkeeping and messages that aren't steps", () => {
    expect(claudeStep("ToolSearch", { query: "select:mcp__otter-mail__search_mail" })).toBeNull();
    expect(codexStep({ type: "agentMessage", text: "Hi" })).toBeNull();
  });
});

describe("openClawStep", () => {
  it("names OpenClaw's own tools like the others", () => {
    expect(openClawStep("exec", { command: "gh pr checks 268 --watch" }).title).toBe(
      "Ran gh pr checks 268 --watch",
    );
    expect(openClawStep("read", { path: "/srv/notes/plan.md" }).title).toBe("Read plan.md");
    expect(openClawStep("edit", { path: "src/app.ts" }).title).toBe("Edited app.ts");
    expect(openClawStep("web_search", { query: "otter facts" })).toEqual({
      kind: "web",
      title: "Searched the web",
      detail: "otter facts",
    });
    expect(openClawStep("web_fetch", { url: "https://docs.openclaw.ai/x" }).title).toBe(
      "Read docs.openclaw.ai",
    );
    expect(openClawStep("sessions_spawn", { label: "Checker", task: "Watch CI" })).toEqual({
      kind: "tool",
      title: "Started Checker",
      detail: "Watch CI",
    });
    expect(openClawStep("sessions_spawn", { task: "Watch CI" }).title).toBe("Started a subagent");
    const code = "const [t]=await catalog.search('list_accounts'); return await t({});";
    expect(openClawStep("exec", { code, title: "Locate Zentio mailbox" })).toEqual({
      kind: "command",
      title: "Locate Zentio mailbox",
      detail: code,
    });
    expect(openClawStep("exec", { code }).title).toBe("Ran JavaScript");
    expect(openClawStep("browser", { action: "open" }).title).toBe("Browser");
    expect(openClawStep("mcp__openclaw__browser", { action: "open" }).title).toBe("Browser");
    expect(openClawStep("mcp__openclaw-browser__browser", { action: "open" }).title).toBe(
      "Browser",
    );
    expect(openClawStep("openclaw_browser", { action: "open" }).title).toBe("Browser");
    expect(openClawStep("browser_open", { url: "https://otterware.app" }).title).toBe(
      "Browser open",
    );
  });
});

describe("hermesStep", () => {
  it("reads JSON, an object, or a preview of the input", () => {
    expect(hermesStep("terminal", { command: "ls" }).title).toBe("Ran ls");
    expect(hermesStep("terminal", "ls -la").title).toBe("Ran ls -la");
    expect(hermesStep("web_search", "null")).toEqual({ kind: "web", title: "Searched the web" });
    for (const name of ["patch", "write_file", "ask_oracle"])
      expect(hermesStep(name, "null")).toEqual(hermesStep(name, "{}"));
    expect(hermesStep("read_file", "/srv/plan.md").title).toBe("Read plan.md");
    expect(hermesStep("read_file", '{"path":"/srv/a.md"}').title).toBe("Read a.md");
    expect(hermesStep("patch", { path: "src/app.ts" })).toEqual({
      kind: "edit",
      title: "Edited app.ts",
      detail: "src/app.ts",
    });
    expect(hermesStep("search_files", { query: "otters" }).title).toBe("Searched for otters");
    expect(hermesStep("web_search", "otters")).toEqual({ kind: "web", title: "Searched the web" });
    expect(hermesStep("skill_view", { name: "deep-dive" })).toEqual({
      kind: "skill",
      title: "Read Deep Dive skill",
    });
  });

  it("names a tool it can't say more of", () => {
    expect(hermesStep("terminal", {})).toEqual({ kind: "tool", title: "Terminal" });
    expect(hermesStep("write_file", "a preview")).toEqual({
      kind: "tool",
      title: "Write file",
      detail: "a preview",
    });
    expect(hermesStep("skill_view", undefined)).toEqual({ kind: "tool", title: "Skill view" });
    expect(hermesStep("toString", { a: 1 })).toEqual({
      kind: "tool",
      title: "To string",
      detail: '{"a":1}',
    });
  });
});

describe("an OpenClaw call", () => {
  it("is what it wraps, without the shell around a command", () => {
    const wrapped = { id: "mcp__openclaw__bash", args: { command: "/bin/bash -lc 'git log'" } };
    expect(openClawStep("tool_call", wrapped).title).toBe("Ran git log");
    expect(openClawStep("openclaw.browser", { action: "open" })).toEqual({
      kind: "tool",
      title: "Browser",
      detail: '{"action":"open"}',
    });
    expect(openClawStep("tool_call", { id: 3 })).toMatchObject({ title: "Tool call" });
  });

  it("is named generically without what its step shows", () => {
    expect(openClawStep("bash", { code: "1" })).toMatchObject({ kind: "tool", title: "Bash" });
    expect(openClawStep("read", null)).toEqual({ kind: "tool", title: "Read" });
    expect(openClawStep("write", { file_path: "/a/b.ts" }).title).toBe("Edited b.ts");
    expect(openClawStep("web_fetch", {})).toEqual({ kind: "tool", title: "Web fetch" });
    expect(openClawStep("constructor", {})).toEqual({ kind: "tool", title: "Constructor" });
  });
});
