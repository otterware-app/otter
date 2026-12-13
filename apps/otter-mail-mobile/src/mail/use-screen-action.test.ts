import { expect, it, vi } from "vite-plus/test";
import { screenActions } from "./use-screen-action.ts";

vi.mock("expo-router", () => ({ useFocusEffect: vi.fn() }));

it("claims an action before the first await and cannot navigate after a different visit", async () => {
  const actions = screenActions();
  const blur = actions.focus();
  const second = vi.fn();
  const navigate = vi.fn();
  const pending = actions.run(async (stillHere) => {
    await Promise.resolve();
    if (stillHere()) navigate();
  });
  const blocked = actions.run(second);
  blur();
  const leave = actions.focus();
  await Promise.all([pending, blocked]);
  expect(navigate).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  await actions.run(second);
  expect(second).toHaveBeenCalledOnce();
  leave();
  await actions.run(second);
  expect(second).toHaveBeenCalledOnce();
});

it("releases a failed action and invalidates a delayed sheet selection after leaving", async () => {
  const actions = screenActions();
  const blur = actions.focus();
  const chosen = actions.capture();
  await expect(
    actions.run(async () => {
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
  const next = vi.fn();
  await actions.run(next);
  expect(next).toHaveBeenCalledOnce();
  blur();
  actions.focus();
  expect(chosen()).toBe(false);
});
