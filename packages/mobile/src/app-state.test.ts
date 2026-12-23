import { backendState, Resources, RuntimeResources } from "@otter/runtime/scope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { onPresence, onResume } from "./app-state.ts";

const listeners = vi.hoisted(() => new Set<(status: string) => void>());
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener(_type: string, listener: (status: string) => void) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  },
}));

it("restores the originating backend for phone presence and resume callbacks", () => {
  const context = Context.make(RuntimeResources, { current: new Resources() });
  const run = Effect.runSyncWith(context);
  const identity = backendState(() => ({}));
  const owner = run(identity);
  const resume = vi.fn(() => identity.current());
  const present = vi.fn((active: boolean) => ({ active, owner: identity.current() }));
  const removePresence = run(Effect.sync(() => onPresence(present)));
  const removeResume = run(Effect.sync(() => onResume(resume)));
  for (const state of ["background", "active", "active"])
    for (const listener of listeners) listener(state);
  removePresence();
  removeResume();
  expect(listeners.size).toBe(0);
  expect(present.mock.calls.flat()).toEqual([true, false, true, true]);
  expect(owner).not.toBe(identity.current());
  for (const result of present.mock.results) expect(result.value.owner).toBe(owner);
  expect(resume).toHaveBeenCalledOnce();
  expect(resume.mock.results[0]!.value).toBe(owner);
});
