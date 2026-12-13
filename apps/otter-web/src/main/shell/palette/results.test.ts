import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vite-plus/test";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import type { PaletteResult } from "../../extensions/types";
import { extensionGroup, extensionQuery, onSearchRemoved } from "./extension-results";
import { mailResults } from "./mail-results";

const mail = (accountId?: string): MessageSummary => ({
  accountId,
  id: "1",
  threadId: "1",
  fromEmail: "owner@example.test",
  fromName: "Owner",
  subject: "Hello",
  date: 1,
  unread: true,
  starred: false,
  labelIds: [],
  hasAttachments: false,
  snippet: "",
  to: "",
});
const account = (id: string): MailAccount => ({ id, name: id, email: `${id}@example.test` });

function provider(id: string, results: PaletteResult[]) {
  return { id, label: id, search: vi.fn(async (_query: string) => results) };
}
const result = (id: string): PaletteResult => ({
  id,
  title: "File",
  Icon: () => null,
  run: vi.fn(),
});

describe("Mail palette results", () => {
  it("never routes ambiguous or disconnected inbox hits to the first mailbox", () => {
    const open = vi.fn();
    const results = [
      ...Array.from({ length: 12 }, () => mail("gone")),
      mail(),
      mail("a"),
      mail("b"),
    ];
    const [group] = mailResults(results, [account("a"), account("b")], open);
    expect(group?.items).toHaveLength(2);
    expect(group!.items[0]!.id).not.toEqual(group!.items[1]!.id);
    group!.items[1]!.run?.();
    expect(open).toHaveBeenCalledWith(mail("b"));
  });

  it("allows local extension search to run offline while remote searches wait", () => {
    const search = provider("notes", []);
    expect(extensionQuery({ ...search, local: true }, "report", "alice").networkMode).toBe(
      "always",
    );
    expect(extensionQuery(search, "report", "alice").networkMode).toBe("online");
  });

  it("keeps results separate by extension, owner and term", async () => {
    const client = new QueryClient();
    const drive = provider("drive", [result("file")]);
    const query = extensionQuery(drive, "report", "alice");
    const rows = await client.fetchQuery(query);
    expect(drive.search).toHaveBeenCalledWith("report");
    expect(extensionGroup(client, "Drive", query.queryKey, rows)).toHaveLength(1);
    for (const key of [
      extensionQuery(drive, "report", "bob").queryKey,
      extensionQuery(drive, "new", "alice").queryKey,
      extensionQuery(provider("other", []), "report", "alice").queryKey,
    ])
      expect(extensionGroup(client, "Other", key, rows)).toEqual([]);
  });

  it("rejects a stale click after the extension account is disconnected or replaced", async () => {
    const client = new QueryClient();
    const old = result("file");
    const drive = provider("drive", [old]);
    const query = extensionQuery(drive, "report", "alice");
    const removed = vi.fn();
    const off = onSearchRemoved(client, "report", "alice", removed);
    const rows = await client.fetchQuery(query);
    const item = extensionGroup(client, "Drive", query.queryKey, rows)[0]!.items[0]!;
    item.run?.();
    client.setQueryData(extensionQuery(drive, "other", "alice").queryKey, rows);
    client.removeQueries({ queryKey: ["palette-search", "drive"] });
    expect(removed).toHaveBeenCalledExactlyOnceWith("drive");
    expect(extensionGroup(client, "Drive", query.queryKey, rows)).toEqual([]);
    item.run?.();
    const fresh = result("file");
    client.setQueryData(query.queryKey, [fresh]);
    item.run?.();
    expect(old.run).toHaveBeenCalledOnce();
    expect(fresh.run).not.toHaveBeenCalled();
    off();
    client.removeQueries({ queryKey: ["palette-search", "drive"] });
    expect(removed).toHaveBeenCalledOnce();
  });

  it("ignores late results from a removed provider even when the new account reuses ids", async () => {
    const client = new QueryClient();
    let finish!: (value: PaletteResult[]) => void;
    const pending = new Promise<PaletteResult[]>((resolve) => {
      finish = resolve;
    });
    const options = extensionQuery(
      { id: "drive", label: "Drive", search: () => pending },
      "report",
      "alice",
    );
    const old = client.fetchQuery(options).catch(() => undefined);
    client.removeQueries({ queryKey: ["palette-search", "drive"] });
    const fresh = [result("same")];
    client.setQueryData(options.queryKey, fresh);
    const stale = [result("same")];
    finish(stale);
    await old;
    expect(client.getQueryData(options.queryKey)).toBe(fresh);
    expect(extensionGroup(client, "Drive", options.queryKey, stale)).toEqual([]);
    expect(extensionGroup(client, "Drive", options.queryKey, fresh)).toHaveLength(1);
  });
});
