// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vite-plus/test";
import { SenderAvatar } from "./sender-avatar";

afterEach(cleanup);

const photo = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

it("handles a burst of cached sender photos while a list update is pending", () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  const rows = Array.from({ length: 30 }, (_, i) => {
    const email = `sender${i}@example.org`;
    client.setQueryData(["gmail:senderAvatar", "a", email], { dataUrl: photo });
    return <SenderAvatar key={email} accountId="a" email={email} />;
  });
  const list = (count: number) => (
    <QueryClientProvider client={client}>{rows.slice(0, count)}</QueryClientProvider>
  );
  try {
    act(() => {
      root.render(list(0));
      for (let n = 1; n <= rows.length; n++) flushSync(() => root.render(list(n)));
    });
    expect(container.querySelectorAll("img")).toHaveLength(rows.length);
  } finally {
    act(() => root.unmount());
  }
});

it("shows the current sender's initial until their own photo loads", () => {
  const client = new QueryClient();
  client.setQueryData(["gmail:senderAvatar", "a", "alice@example.org"], { dataUrl: photo });
  client.setQueryData(["gmail:senderAvatar", "a", "bob@example.org"], {
    dataUrl: "data:image/png;base64,AA==",
  });
  const avatar = (email: string) => (
    <QueryClientProvider client={client}>
      <SenderAvatar email={email} accountId="a" />
    </QueryClientProvider>
  );
  const view = render(avatar("alice@example.org"));
  const first = view.getByAltText("");
  expect(view.container.textContent).toBe("A");
  fireEvent.load(first);
  expect(first.hidden).toBe(false);
  expect(view.container.textContent).toBe("");
  view.rerender(avatar("bob@example.org"));
  const next = view.getByAltText("");
  expect(next.hidden).toBe(true);
  expect(view.container.textContent).toBe("B");
  fireEvent.error(next);
  expect(next.hidden).toBe(true);
  expect(view.container.textContent).toBe("B");
});
