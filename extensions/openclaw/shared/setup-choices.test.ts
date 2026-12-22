import { describe, expect, it } from "vite-plus/test";
import type { OpenClawModel, OpenClawSetup } from "./setup.ts";
import { setupChoices } from "./setup-choices.ts";

const models = [
  {
    id: "big",
    name: "Big",
    thinkingLevels: [{ id: "low", label: "low" }],
    thinkingDefault: "low",
    fast: true,
  },
  { id: "small", name: "Small", thinkingLevels: [], fast: false },
] as unknown as OpenClawModel[];

const setup = (own: Partial<OpenClawSetup> = {}): OpenClawSetup => ({
  model: null,
  fallbacks: null,
  thinking: null,
  fast: null,
  utilityModel: null,
  ...own,
});

describe("the setup an agent runs with", () => {
  it("offers an agent the defaults by name, and clears its own value to follow them", () => {
    const defaults = setup({ model: "big", thinking: "high", utilityModel: "" });
    const { model, thinking, fast, utilityModel } = setupChoices({
      setup: setup(),
      defaults,
      models,
    });
    const followed = [model, thinking, fast, utilityModel].map((choice) => choice?.options[0]);
    expect(followed).toEqual([
      { id: "default", name: "Default (Big)" },
      { id: "default", name: "Default (High)" },
      { id: "default", name: "Default (Standard)" },
      { id: "default", name: "Default (None)" },
    ]);
    expect(model?.pick("default")).toEqual({ model: null });
    expect(utilityModel?.pick("none")).toEqual({ utilityModel: "" });
  });

  it("keeps a value the gateway no longer lists among the options", () => {
    const choices = setupChoices({ setup: setup({ model: "gone", thinking: "odd" }), models });
    expect(choices.model?.options[0]).toEqual({ id: "gone", name: "gone" });
    expect(choices.thinking?.options).toContainEqual({ id: "odd", name: "odd" });
  });

  it("hides what the model can't do unless it's set", () => {
    const unset = setupChoices({ setup: setup({ model: "small" }), models });
    expect([unset.thinking, unset.fast]).toEqual([null, null]);
    const set = setupChoices({ setup: setup({ model: "small", fast: "ultrafast" }), models });
    expect(set.fast?.value).toBe("ultrafast");
  });

  it("shows a lone agent only what it has of its own", () => {
    const choices = setupChoices({
      setup: setup({ fallbacks: ["small"] }),
      defaults: setup({ model: "big" }),
      models,
      lone: true,
    });
    expect(choices.fallbacks?.chain).toEqual(["small"]);
    expect([choices.model, choices.thinking, choices.fast, choices.utilityModel]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("says where fallbacks come from", () => {
    const described = (own: Partial<OpenClawSetup>, defaults?: Partial<OpenClawSetup>) =>
      setupChoices({ setup: setup(own), defaults: defaults && setup(defaults), models }).fallbacks
        ?.description;
    expect(described({})).toBe("Tried in order when the model is unavailable.");
    expect(described({ fallbacks: [] }, {})).toBe("None.");
    expect(described({ model: "big" }, { fallbacks: ["small"] })).toMatch(/only to its own/);
    expect(described({}, { fallbacks: ["small"] })).toBe("The default's: Small.");
    expect(described({}, {})).toBe("None, like the default.");
  });
});
