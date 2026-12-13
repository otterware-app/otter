import { AppState, type AppStateStatus } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import { longTasks, watchLongTasks } from "./long-tasks.ts";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: vi.fn() },
}));

it("samples only in the foreground and resets both clocks on resume", () => {
  vi.useFakeTimers();
  let change: (state: AppStateStatus) => void = () => {};
  const remove = vi.fn();
  vi.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
    change = listener as typeof change;
    return { remove };
  });
  const cpu = vi.fn(() => Date.now());
  try {
    const stop = watchLongTasks(cpu);
    vi.advanceTimersByTime(20);
    expect(cpu).toHaveBeenCalledTimes(3);
    change("inactive");
    change("background");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(cpu).toHaveBeenCalledTimes(3);
    change("active");
    change("active");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(20);
    expect(cpu).toHaveBeenCalledTimes(6);
    expect(longTasks(0)).toMatchObject({ longest: 0, longestCpu: 10 });
    stop();
    expect(remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
