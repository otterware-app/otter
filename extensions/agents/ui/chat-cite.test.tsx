// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CitationCommentEditor } from "./chat-cite";

vi.mock("../client/chat-store.ts", () => ({ useChats: vi.fn() }));

afterEach(cleanup);

it("focuses the comment while its popover is visible, as browsers require", () => {
  const visibility: string[] = [];
  const record = (event: FocusEvent) =>
    visibility.push(getComputedStyle(event.target as Element).visibility);
  document.addEventListener("focusin", record);
  render(
    <CitationCommentEditor
      citation={{ id: "cite", text: "Cited" }}
      anchor={new DOMRect(20, 20, 40, 10)}
      side="below"
      onSave={() => {}}
      onCancel={() => {}}
    />,
  );
  document.removeEventListener("focusin", record);
  expect(document.activeElement).toBe(screen.getByLabelText("Comment on the cited text"));
  expect(visibility).toEqual(["visible"]);
});
