// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CHATS_SPACE } from "@otter/client/places";
import { useHomeAgent } from "./use-agent";
import type { RightPanel } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

vi.mock("@otter/extension-agents/client/chat-store", () => ({
  newChat: () => "blank",
  showChat: vi.fn(),
  useChatEvents: vi.fn(),
  useChats: (select: (state: object) => unknown) => select({ activeId: "", conversations: [] }),
}));
vi.mock("@otter/extension-agents/client/agent-providers", () => ({
  useChatProvider: () => ({ selectedId: "agent" }),
}));
vi.mock("@otter/extension-agents/client/chat-actions", () => ({}));
vi.mock("@otter/client/bridge", () => ({ listen: () => () => {} }));
vi.mock("@otter/extension-agents/ui/scheduled/navigation", () => ({
  SCHEDULED_TASKS: "scheduled",
}));
vi.mock("../shell/spaces", () => ({ NEW_CHAT: "new" }));
vi.mock("../keybindings/dispatch", () => ({
  useCommandHandlers: vi.fn(),
  useCommandScope: vi.fn(),
}));
vi.mock("../features", () => ({ features: {} }));

function Agents() {
  const [label, setLabel] = useState("earlier");
  const [composeOpen, setComposeOpen] = useState(false);
  const routes = {
    space: { kind: "chats", id: CHATS_SPACE },
    mailLoc: { label },
    go: (change: { label: string }) => {
      setLabel(change.label);
      setComposeOpen(false);
    },
    compose: { composeOpen },
    settings: { settingsRoute: null, dismissSettings: vi.fn() },
  } as unknown as HomeRoutes;
  const panel = { selected: null, visible: null, select: vi.fn() } as unknown as RightPanel;
  const { startNewChat, chatInputRef } = useHomeAgent(routes, vi.fn(), panel);
  return (
    <>
      <button onClick={startNewChat}>New chat</button>
      <button onClick={() => setLabel("blank")}>Open chat</button>
      <button onClick={() => setComposeOpen(true)}>New message</button>
      {composeOpen ? null : <textarea key={label} ref={chatInputRef} aria-label={label} />}
    </>
  );
}

beforeEach(() => void render(<Agents />));
afterEach(cleanup);

it("puts the cursor in a new chat's message, also when it is already open", () => {
  fireEvent.click(screen.getByText("New chat"));
  const message = screen.getByLabelText("blank");
  expect(document.activeElement).toBe(message);

  message.blur();
  fireEvent.click(screen.getByText("New chat"));
  expect(document.activeElement).toBe(message);
});

it("returns to a new chat covered by a new message", () => {
  fireEvent.click(screen.getByText("New chat"));
  fireEvent.click(screen.getByText("New message"));
  expect(screen.queryByLabelText("blank")).toBeNull();
  fireEvent.click(screen.getByText("New chat"));
  expect(document.activeElement).toBe(screen.getByLabelText("blank"));
});

it("leaves focus alone when a chat is only opened", () => {
  fireEvent.click(screen.getByText("Open chat"));
  screen.getByLabelText("blank");
  expect(document.activeElement).toBe(document.body);
});
