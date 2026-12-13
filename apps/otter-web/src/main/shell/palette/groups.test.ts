import { describe, expect, it } from "vite-plus/test";
import { commandKind, paletteGroups, type PaletteGroup } from "./groups";

function group(id: string, ...titles: string[]): PaletteGroup {
  return { id, label: id, items: titles.map((title) => ({ id: title, icon: null, title })) };
}

const search = group("search", "Search mail");
const results = [
  group("mail", "Unrelated sender", "Another match"),
  group("extension:drive", "Other title"),
];

describe("Mail command palette groups", () => {
  it("counts private commands and search results without the publisher or package", () => {
    expect(commandKind("company.notes:new-note")).toBe("extension");
    expect(commandKind("company.notes:64a9c969-b452-4cdf-ac44-c86fdde94100")).toBe("extension");
    expect(commandKind("module:ext-company--notes--board")).toBe("module");
    expect(commandKind("mailbox:me@example.test")).toBe("mailbox");
    expect(commandKind("sync")).toBe("sync");
  });

  it("orders strong local matches by their best result and keeps late results below Search", () => {
    const local = [
      group("actions", "New chat", "New message"),
      group("mailboxes", "Chat team", "Personal"),
      group("chats", "Groupchat"),
    ];
    const before = paletteGroups("chat", local, search);
    expect(before.map(({ id }) => id)).toEqual(["mailboxes", "actions", "search", "chats"]);
    const after = paletteGroups("chat", local, search, results);
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(after.slice(3, 5)).toEqual(results);
    expect(after.at(-1)?.id).toBe("chats");
    expect(after[0]?.items.map(({ title }) => title)).toEqual(["Chat team"]);
  });

  it.each(["from:alex", "alex@example.org", '"team"'])(
    "searches first for %s even with an exact title match",
    (query) => {
      const exact = group("actions", query);
      expect(paletteGroups(query, [exact], search, results)).toEqual([search, exact, ...results]);
    },
  );

  it("prefers Search to weak matches and preserves local source order on ties", () => {
    const weak = [group("actions", "Sync now"), group("mailboxes", "Resync")];
    expect(paletteGroups("yn", weak, search, results)).toEqual([search, ...results, ...weak]);
    expect(paletteGroups("none", weak, search, results)).toEqual([search, ...results]);
    const tied = [group("actions", "New message"), group("chats", "New chat")];
    expect(paletteGroups("new", tied, search, results)).toEqual([...tied, search, ...results]);
  });

  it("keeps the original order when cleared and searches submenus without mail", () => {
    const options = group("appearance", "System", "Light", "Dark");
    expect(paletteGroups("  ", [options, group("empty")], search, results)).toEqual([options]);
    expect(paletteGroups("dark", [options])).toEqual([group("appearance", "Dark")]);
  });
});
