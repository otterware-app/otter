import { expect, it } from "vite-plus/test";
import {
  CHATS_SPACE,
  SEARCH_MAILBOX,
  fromSpace,
  placeHref,
  toLabel,
  toSpace,
  workspaceSpace,
} from "./places.ts";

it("keeps the existing Mail search and Agents links", () => {
  const mailbox = "work@example.test";
  expect(toLabel("search", mailbox)).toBe(SEARCH_MAILBOX);
  expect(placeHref(mailbox, SEARCH_MAILBOX)).toBe("/mail/work@example.test/search");
  expect(toSpace("chats", () => false)).toBe(CHATS_SPACE);
  expect(placeHref(CHATS_SPACE, "scheduled", "task")).toBe("/agents/scheduled/task");
});

it("round-trips workspace locations independently of Mail's labels", () => {
  const space = workspaceSpace("studio-board-2");
  for (const location of ["search", "__search__", "__home__", "note / 1"]) {
    const href = placeHref(space, location, "file/3");
    const [, route, label, item] = href.split("/");
    const mailbox = toSpace(route, (segment) => segment === "studio-board-2");
    expect(mailbox).toBe(space);
    expect(toLabel(decodeURIComponent(label), mailbox)).toBe(location);
    expect(decodeURIComponent(item)).toBe("file/3");
  }
});

it("only treats declared segments as workspace names", () => {
  expect(toSpace("constructor", () => false)).toBe("constructor");
  const space = toSpace("constructor", () => true);
  expect(space).toBe("__constructor__");
  expect(fromSpace(space)).toBe("constructor");
});
