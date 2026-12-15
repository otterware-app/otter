// @vitest-environment jsdom
import { StrictMode, useContext, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ComposeWorkspace, ComposeSlot, Presentation } from "./workspace";

vi.mock("../../client/hooks.ts", () => ({ useAccounts: () => ({ data: [{ id: "me" }] }) }));
vi.mock("../../client/identity.ts", () => ({
  mailIdentity: { read: () => null },
  useMailIdentity: () => ({ userId: "owner" }),
}));
vi.mock("./undo-send", () => ({ openSavedDraft: vi.fn() }));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function Editor({ id }: { id: string }) {
  const view = useContext(Presentation)!;
  const describe = view.describe;
  useEffect(
    () => describe("Subject " + id, { accountId: "me", messageId: id, draftId: id }),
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
