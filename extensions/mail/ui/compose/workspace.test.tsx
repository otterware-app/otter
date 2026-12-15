// @vitest-environment jsdom
import { StrictMode, useContext, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mailApi } from "../../client/api.ts";
import { openSavedDraft } from "./undo-send";
import { ComposeWorkspace, ComposeSlot, Presentation } from "./workspace";

vi.mock("../../client/hooks.ts", () => ({ useAccounts: () => ({ data: [{ id: "me" }] }) }));
vi.mock("../../client/identity.ts", () => ({
  mailIdentity: { read: () => null },
  useMailIdentity: () => ({ userId: "owner" }),
}));
vi.mock("./undo-send", () => ({ openSavedDraft: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

function Editor({ id }: { id: string }) {
  const view = useContext(Presentation)!;
  const describe = view.describe;
  useEffect(
    () =>
      describe(
        "Subject " + id,
        id === "pending"
          ? { accountId: "me", sessionKey: "unique-key" }
          : { accountId: "me", messageId: id, draftId: id },
      ),
    [describe, id],
  );
  return (
    <div>
      <input aria-label={"Body " + id} />
      <button onClick={() => view.show("minimized")}>Minimize {id}</button>
      <button onClick={view.close}>Close editor {id}</button>
    </div>
  );
}
function Example() {
  const [active, setActive] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => setActive("1")}>Reopen</button>
      {["1", "2", "3"].map((id) => (
        <button key={id} onClick={() => setActive(id)}>
          Open {id}
        </button>
      ))}
      {active && (
        <ComposeSlot
          key={active}
          sourceId={JSON.stringify(["me", active])}
          onClose={() => setActive(null)}
        >
          {() => <Editor id={active} />}
        </ComposeSlot>
      )}
    </>
  );
}
it("keeps one live editor per draft, caps the visible dock, and closes without a shortcut", () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StrictMode>
        <ComposeWorkspace>
          <Example />
        </ComposeWorkspace>
      </StrictMode>
    </QueryClientProvider>,
  );
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Open 1");
  const body = screen.getByLabelText("Body 1");
  fireEvent.change(body, { target: { value: "Private body" } });
  click("Minimize 1");
  for (const id of ["2", "3"]) {
    click("Open " + id);
    click("Minimize " + id);
  }
  expect(screen.getAllByRole("button", { name: /^Subject/ })).toHaveLength(2);
  expect(screen.getByRole("button", { name: "More minimized drafts" }).textContent).toBe("+1");
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain("Private body");
  click("Reopen");
  expect(screen.getByLabelText("Body 1")).toBe(body);
  expect(screen.getByDisplayValue("Private body")).toBe(body);
  click("Close editor 1");
  expect(screen.queryByLabelText("Body 1")).toBeNull();
  expect(screen.queryByRole("button", { name: "More minimized drafts" })).toBeNull();
});

it("persists only a reference while minimizing before the first save returns", async () => {
  const mount = (editor: boolean) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ComposeWorkspace>
          {editor && <ComposeSlot onClose={() => {}}>{() => <Editor id="pending" />}</ComposeSlot>}
        </ComposeWorkspace>
      </QueryClientProvider>,
    );
  const first = mount(true);
  fireEvent.click(screen.getByText("Minimize pending"));
  const key = localStorage.key(0)!;
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([
    { accountId: "me", sessionKey: "unique-key" },
  ]);
  first.unmount();
  const saved = { draftId: "d", messageId: "m" };
  const lookup = vi.spyOn(mailApi, "getDraftForSession").mockResolvedValue(saved);
  vi.spyOn(mailApi, "getMessage").mockResolvedValue({ subject: "Monday plans" } as Awaited<
    ReturnType<typeof mailApi.getMessage>
  >);
  vi.spyOn(mailApi, "getDraftVersion").mockResolvedValue({ messageId: "m" });
  mount(false);
  const shortcut = await screen.findByRole("button", { name: "Monday plans" });
  expect(lookup).toHaveBeenCalledWith("me", "unique-key");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([{ accountId: "me", ...saved }]);
  fireEvent.click(shortcut);
  await vi.waitFor(() =>
    expect(openSavedDraft).toHaveBeenCalledWith({ accountId: "me", messageId: "m" }),
  );
  expect(localStorage.getItem(key)).toBeNull();
});

it("drops missing saves and never looks up a pending editor for a different mailbox", async () => {
  const key = 'otter:minimized-drafts:{"userId":"owner"}';
  localStorage.setItem(
    key,
    JSON.stringify([
      { accountId: "me", sessionKey: "missing" },
      { accountId: "me", principal: "changed", sessionKey: "unrelated" },
      { accountId: "other", sessionKey: "other" },
    ]),
  );
  const lookup = vi.spyOn(mailApi, "getDraftForSession").mockResolvedValue(null);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ComposeWorkspace>{null}</ComposeWorkspace>
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect(lookup).toHaveBeenCalledExactlyOnceWith("me", "missing");
  expect(openSavedDraft).not.toHaveBeenCalled();
});
