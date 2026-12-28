import { describe, expect, it } from "vite-plus/test";
import { workspaceToolNames } from "@otter/core/testing";
import { installedCommands } from "./installed-tools.ts";
import { lentToolInstructions } from "./instructions.ts";

const named = (...names: string[]) => names.map((name) => ({ name }));

describe("what OpenClaw's agents are told of Otter's tools", () => {
  it("says nothing without tools", () => {
    expect(lentToolInstructions([])).toBeUndefined();
  });

  it("covers only the tools the device has", () => {
    const mail = lentToolInstructions(named("search_mail"));
    expect(mail).toContain("send_email");
    expect(mail).not.toMatch(/browser_|create_event|save_theme|list_connections/);
    expect(lentToolInstructions(named("save_theme"))).not.toMatch(/send_email|browser_/);
  });

  it("names only tools that exist", async () => {
    const themes = ["list_themes", "get_theme", "save_theme", "use_theme"];
    const tools = [
      ...(await workspaceToolNames()),
      ...installedCommands.map((tool) => tool.name),
      ...themes,
      "list_connections",
    ];
    const mentioned = lentToolInstructions(named(...tools))?.match(/\b[a-z]+_[a-z]+\b/g) ?? [];
    expect(mentioned.filter((name) => !tools.includes(name))).toEqual([]);
  });
});
