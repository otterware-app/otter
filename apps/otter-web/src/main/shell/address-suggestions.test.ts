// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("@otter/extension-browser/ui/bridge", () => ({
  browserCall: async (_channel: string, typed: string) => [{ url: `https://${typed}.test` }],
}));
const { useSuggestions } = await import("@otter/extension-browser/ui/page-tools");

afterEach(cleanup);

const typing = (typed: string | null) =>
  renderHook((props: { typed: string | null }) => useSuggestions(props.typed), {
    initialProps: { typed },
  });

it("keeps what it suggests while more is typed, until the next suggestions are in", async () => {
  const { result, rerender } = typing("ot");
  expect(result.current).toEqual([]);
  await waitFor(() => expect(result.current).toEqual([{ url: "https://ot.test" }]));
  const first = result.current;
  rerender({ typed: "ott" });
  expect(result.current).toBe(first);
  await waitFor(() => expect(result.current).toEqual([{ url: "https://ott.test" }]));
});

it("suggests nothing once the address is cleared or left, nor what it suggested before", async () => {
  const { result, rerender } = typing("ot");
  await waitFor(() => expect(result.current).toHaveLength(1));
  for (const typed of [" ", null, "new"]) {
    rerender({ typed });
    expect(result.current).toEqual([]);
  }
});
