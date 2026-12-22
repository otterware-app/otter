import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { agentTools } from "@otter/core/extension-kit";
import { workspaceToolNames } from "@otter/core/testing";
import { installedCommands } from "./installed-tools.ts";
import manifest from "../gateway/openclaw.plugin.json" with { type: "json" };

describe("Otter's tools on an OpenClaw gateway", () => {
  it("are declared by the plugin, every one of them, and the agent's own", async () => {
    expect(manifest.contracts.tools.toSorted()).toEqual(
      [
        ...Effect.runSync(agentTools({ mode: () => "full-access", turn: () => null })).map(
          (tool) => tool.name,
        ),
        ...(await workspaceToolNames()),
        ...installedCommands.map((tool) => tool.name),
        "update_scheduled_task",
      ].toSorted(),
    );
  });
});
