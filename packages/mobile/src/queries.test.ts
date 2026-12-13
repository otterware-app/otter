import { focusManager, QueryObserver } from "@tanstack/react-query";
import { AppState, type AppStateStatus } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import { phoneQueryClient } from "./queries.ts";

vi.mock("react-native", () => ({
  AppState: { currentState: "background", addEventListener: vi.fn() },
}));

it("starts unfocused on a background launch and refreshes stale data once per return", async () => {
  let change: (state: AppStateStatus) => void = () => {};
  const remove = vi.fn();
  vi.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
    change = listener as typeof change;
    return { remove };
  });
  const client = phoneQueryClient();
  client.mount();
  const read = vi.fn(async () => "fresh");
  const key = ["schedule"];
  client.setQueryData(key, "cached");
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: read,
    refetchOnMount: false,
  });
  const stop = observer.subscribe(() => {});
  try {
    expect(focusManager.isFocused()).toBe(false);
    expect(read).not.toHaveBeenCalled();
    change("active");
    await vi.waitFor(() => expect(client.getQueryData(key)).toBe("fresh"));
    change("active");
    change("inactive");
    change("background");
    expect(focusManager.isFocused()).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    change("active");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  } finally {
    stop();
    client.unmount();
    client.clear();
    focusManager.setFocused(undefined);
  }
  expect(remove).toHaveBeenCalledOnce();
});
