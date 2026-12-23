import { mockHttp, mockTransport } from "@otter/runtime/testing";
import { gate } from "@otter/runtime/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DEMO_OUTLOOK_ACCOUNT } from "@otter/shared/demo-mailboxes";
import { installFakeOutlook } from "../fake/outlook.ts";
import { boot, work } from "./connection-host.ts";

afterEach(() => vi.unstubAllGlobals());

it("discovers, syncs and sends through one Microsoft connection, and removes only the selected mailboxes", async () => {
  const accountId = DEMO_OUTLOOK_ACCOUNT.email;
  const { backend, platform, list, db } = await boot(
    [{ ...work, id: accountId, email: accountId }],
    [],
    {},
    ["mail"],
  );
  const { request, microsoft: auth } = await installFakeOutlook(platform.files, mockTransport());
  mockHttp(request);
  const remove = vi.spyOn(auth, "removeTokens");
  const token = vi.spyOn(auth, "getAccessToken");
  Object.assign(platform.microsoft!, auth);
  const connection = { provider: "microsoft", id: accountId, owner: null };
  const discover = () => backend.invoke("gmail:listSharedMailboxes", { accountId });
  const add = (email: string, userId?: string) =>
    backend.invoke("gmail:addSharedMailbox", { accountId, email, userId });
  await expect(discover()).rejects.toThrow("Allow shared mailboxes");
  await backend.invoke("connections:reauthorize", { ...connection, sharedMail: "directory" });
  await expect(discover()).resolves.toMatchObject({
    mailboxes: [{ email: "team@contoso.example" }, { email: "billing@contoso.example" }],
  });
  await expect(add("private@contoso.example")).rejects.toThrow("Full Access");
  await expect(add("team@contoso.example", "billing")).rejects.toThrow("directory entry changed");
  const team = "team@contoso.example";
  const billing = "billing@contoso.example";
  await expect(add(team, "team")).resolves.toMatchObject({
    sharedVia: accountId,
    services: ["mail"],
    capabilities: { calendar: false, relayPush: false },
  });
  await expect(add(team.toUpperCase())).rejects.toThrow("already added");
  await expect(
    backend.invoke("gmail:saveDraft", {
      accountId: team,
      principal: JSON.stringify([team, "someone@example.com"]),
      to: "recipient@example.test",
      subject: "old session",
      body: "draft",
    }),
  ).rejects.toThrow("mailbox changed");
  await expect(discover()).resolves.toMatchObject({ mailboxes: [{ email: billing }] });
  await add(billing);
  expect((await list()).map((row) => row.id)).toEqual([accountId]);
  const subjects = (id: string) =>
    db
      .prepare("SELECT subject FROM messages WHERE accountId = ?")
      .all(id)
      .map((row) => row.subject);
  await vi.waitFor(() => expect(subjects(team)).toContain("Welcome to the Team mailbox"), {
    timeout: 4000,
  });
  expect(subjects(accountId)).not.toContain("Welcome to the Team mailbox");
  const send = (id: string) =>
    backend.invoke("gmail:sendMessage", {
      accountId: id,
      to: "recipient@example.test",
      subject: "From the team",
      body: "Hello",
    });
  await expect(send(team)).resolves.toMatchObject({ status: "sent" });
  await expect(send(billing)).rejects.toThrow("Send As");
  expect(token.mock.calls.every(([id]) => id === accountId)).toBe(true);
  await backend.invoke("gmail:removeAccount", { accountId: team });
  expect(subjects(team)).toEqual([]);
  expect(remove).not.toHaveBeenCalled();
  await backend.invoke("connections:disconnect", connection);
  expect(remove).toHaveBeenCalledExactlyOnceWith(accountId);
  expect(subjects(billing)).toEqual([]);
  expect(await backend.invoke("gmail:listAccounts")).toEqual([]);
});

it("keeps address-only consent separate and discards checks that outlive the connection", async () => {
  const accountId = work.id;
  const { backend } = await boot([{ ...work, sharedMail: "address" }], [], {}, ["mail"]);
  const started = gate();
  const inbox = gate();
  mockHttp(async (input: string) => {
    if (String(input).includes("/users/team%40contoso.example/mailFolders/inbox")) {
      started.resolve();
      await inbox.promise;
      return Response.json({ id: "inbox" });
    }
    return Response.json({}, { status: 404 });
  });
  await expect(backend.invoke("gmail:listSharedMailboxes", { accountId })).rejects.toThrow(
    "directory access",
  );
  const pending = backend.invoke("gmail:addSharedMailbox", {
    accountId,
    email: "team@contoso.example",
  });
  await started.promise;
  await backend.invoke("connections:disconnect", {
    provider: "microsoft",
    id: accountId,
    owner: null,
  });
  inbox.resolve();
  await expect(pending).rejects.toThrow();
  expect(await backend.invoke("gmail:listAccounts")).toEqual([]);
});
