import * as Effect from "effect/Effect";
import { ProviderNotFound } from "@otter/contracts/failures";
import { describe, expect, it } from "vite-plus/test";
import type { Gateway } from "./gateway.ts";
import { sessionMethods } from "./sessions.ts";
import type { OpenClawSettings } from "./settings.ts";

const settings = { url: "wss://gateway.test" } as OpenClawSettings;
const HERE = "agent:main:otter-mail:here";
const PARENT = "agent:pine:dashboard:parent";

function related(
  answers: Record<string, (params: { key?: string; spawnedBy?: string }) => object | undefined>,
) {
  const calls: { method: string; params: object }[] = [];
  const client = {
    request: (method: string, params: { key?: string; spawnedBy?: string }) => {
      calls.push({ method, params });
      const answer = answers[method]?.(params);
      return answer
        ? Effect.succeed(answer)
        : Effect.fail(new ProviderNotFound({ code: "NOT_FOUND", message: "no such session" }));
    },
  };
  const methods = sessionMethods(() => Effect.succeed({ client } as unknown as Gateway));
  return Effect.runPromise(methods.relatedSessions(settings, HERE)).then((sessions) => ({
    sessions: sessions.map(({ id, title, relation, state }) => [id, title, relation, state]),
    calls,
  }));
}

describe("a chat's related sessions", () => {
  it("are the one that started it and the ones it started, with what each is doing", async () => {
    const { sessions, calls } = await related({
      "sessions.describe": ({ key }) => ({ session: { key, parentSessionKey: PARENT } }),
      "sessions.list": ({ spawnedBy }) => ({
        sessions: !spawnedBy
          ? [
              { key: "agent:pine:other" },
              { key: PARENT, label: "Release prep", hasActiveRun: true },
            ]
          : [
              { key: "agent:main:dashboard:1", label: "Links", status: "done" },
              { key: "agent:main:dashboard:2", label: "Notes", status: "failed" },
              { key: "agent:main:dashboard:3", status: "done", subagentRunState: "paused" },
              { key: "agent:main:dashboard:4", label: "Audit", status: "killed" },
              {
                key: "agent:main:dashboard:5",
                label: "Again",
                status: "failed",
                hasActiveRun: true,
              },
            ],
      }),
    });
    expect(sessions).toEqual([
      [PARENT, "Release prep", "parent", "working"],
      ["agent:main:dashboard:1", "Links", "child", undefined],
      ["agent:main:dashboard:2", "Notes", "child", "failed"],
      ["agent:main:dashboard:3", null, "child", "waiting"],
      ["agent:main:dashboard:4", "Audit", "child", "stopped"],
      ["agent:main:dashboard:5", "Again", "child", "working"],
    ]);
    expect(calls.find((call) => "spawnedBy" in call.params)?.params).toMatchObject({
      spawnedBy: HERE,
      excludeSubagents: true,
      excludeCron: true,
      excludeSystem: true,
    });
  });

  it("leave out a parent the gateway doesn't list: a helper, a scheduled run, one that's gone", async () => {
    const { sessions } = await related({
      "sessions.describe": ({ key }) => ({ session: { key, parentSessionKey: PARENT } }),
      "sessions.list": () => ({ sessions: [] }),
    });
    expect(sessions).toEqual([]);
  });
});
