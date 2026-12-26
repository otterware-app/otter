// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vite-plus/test";
import { AccountPicture } from "./account-picture";
import { SenderAvatar } from "./sender-avatar";

afterEach(cleanup);

const photo = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

it.each(["sender", "mailbox"])(
  "handles a burst of cached %s photos during a list update",
  (kind) => {
    const client = new QueryClient();
    const container = document.createElement("div");
    const root = createRoot(container);
    const rows = Array.from({ length: 30 }, (_, i) => {
      const email = `sender${i}@example.org`;
      if (kind === "mailbox")
        return (
          <AccountPicture key={email} account={{ id: email, email, name: email, picture: photo }} />
        );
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
  },
);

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

it("keeps the mailbox initial visible until its current picture loads without a referrer", () => {
  const account = { id: "a", email: "work@example.org", name: "Work", picture: photo };
  const view = render(<AccountPicture account={account} />);
  const first = view.getByAltText("");
  expect(first.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(view.container.textContent).toBe("W");
  fireEvent.load(first);
  expect(view.container.textContent).toBe("");
  view.rerender(
    <AccountPicture account={{ ...account, customPicture: "data:image/png;base64,AA==" }} />,
  );
  const next = view.getByAltText("");
  fireEvent.error(next);
  expect(next.hidden).toBe(true);
  expect(view.container.textContent).toBe("W");
});
