import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MailAccount } from "@otter/contracts/mail-model";

const mocks = vi.hoisted(() => ({
  accounts: [] as MailAccount[],
  listCalendars: vi.fn(),
  broadcast: vi.fn(),
}));

vi.mock("@otter/runtime/connections/account-store", () => ({
  listAccounts: () => Effect.succeed(mocks.accounts),
  captureMailbox: () => ({ assertActive: () => {} }),
  grantsService: (a: MailAccount, service: string) =>
    !a.services || (a.services as string[]).includes(service),
}));
vi.mock("@otter/runtime/events", () => ({ broadcast: mocks.broadcast }));
vi.mock("@otter/runtime/logger", () => ({ logger: { info: () => {} } }));
vi.mock("@otter/runtime/connections/sign-in-state", () => ({ isSignedIn: () => true }));
vi.mock("@otter/extension-calendar/core/providers/index", () => ({
  calendarProvider: () => ({ listCalendars: answering(mocks.listCalendars) }),
}));

const { NoCalendarAccess } = await import("@otter/extension-calendar/core/providers/provider");
const { calendarResource } = await import("@otter/extension-calendar/core/resource");
const { registerResource } = await import("@otter/runtime/connections/resources");
const { registerConnectionProvider, registeredConnections } =
  await import("@otter/runtime/connections/registry");
const { accountProvider } = await import("@otter/runtime/connections/account-providers");
const { forgetRefusals, generationOf, noteAllowed } =
  await import("@otter/runtime/connections/access");
registerResource("calendar", calendarResource);
registerConnectionProvider(accountProvider("google"));
registerConnectionProvider(accountProvider("imap"));
const listConnections = () => Effect.runPromise(registeredConnections());

const gmail: MailAccount = { id: "me@gmail.com", email: "me@gmail.com", name: "Me" };
const icloud: MailAccount = {
  id: "me@icloud.com",
  email: "me@icloud.com",
  name: "Me",
  provider: "imap",
};

beforeEach(() => {
  mocks.accounts = [gmail, icloud];
  mocks.listCalendars.mockReset();
  mocks.broadcast.mockReset();
  forgetRefusals(gmail.id);
});

describe("listConnections", () => {
  it("records an immediate calendar refusal before returning the connection", async () => {
    const probe = vi.spyOn(calendarResource, "probe").mockReturnValue(Effect.succeed(false));
    try {
      const [first] = await listConnections();
      expect(first!.resources[1]!.needs.map((n) => n.allow)).toEqual(["Allow calendar access"]);
      await listConnections();
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      probe.mockRestore();
    }
  });

  it("derives a connection per mailbox, with a calendar only where there is one", async () => {
    mocks.listCalendars.mockResolvedValue([]);
    const connections = await listConnections();
    expect(connections.map((c) => [c.id, c.provider, c.resources.map((r) => r.kind)])).toEqual([
      ["me@gmail.com", "google", ["mail", "calendar"]],
      ["me@icloud.com", "imap", ["mail"]],
    ]);
    expect(connections.flatMap((c) => c.resources.flatMap((r) => r.needs))).toEqual([]);
  });

  it("says which services a sign-in was granted, offering the others to allow", async () => {
    mocks.listCalendars.mockResolvedValue([]);
    mocks.accounts = [{ ...gmail, services: ["calendar"] }];
    const [connection] = await listConnections();
    expect(connection!.resources.map((r) => [r.kind, r.granted])).toEqual([
      ["mail", false],
      ["calendar", true],
    ]);
  });

  it("asks once whether the calendar may list every calendar, and says what's missing", async () => {
    mocks.listCalendars.mockRejectedValue(new NoCalendarAccess({ message: "insufficient scopes" }));
    const [first] = await listConnections();
    expect(first!.resources[1]!.needs.map((n) => n.allow)).toEqual(["Allow calendar access"]);
    await listConnections();
    expect(mocks.listCalendars).toHaveBeenCalledTimes(1);
    expect(mocks.broadcast).toHaveBeenCalledWith("connections:changed");
  });

  it("forgets a refusal once the calendar works or the mailbox signs in again", async () => {
    mocks.listCalendars.mockRejectedValue(new NoCalendarAccess({ message: "insufficient scopes" }));
    await listConnections();
    noteAllowed(gmail.id, "listCalendars", generationOf(gmail.id));
    expect((await listConnections())[0]!.resources[1]!.needs).toEqual([]);

    forgetRefusals(gmail.id);
    mocks.listCalendars.mockResolvedValue([]);
    await listConnections();
    expect(mocks.listCalendars).toHaveBeenCalledTimes(2);
  });

  it("reports a signature kept only here as a mail permission", async () => {
    mocks.listCalendars.mockResolvedValue([]);
    mocks.accounts = [{ ...gmail, signatureInGmail: false }];
    const [connection] = await listConnections();
    expect(connection!.resources[0]!.needs.map((n) => n.operation)).toEqual(["saveSignature"]);
  });

  it("drops an answer to a check made before signing in again", async () => {
    let refuse!: () => void;
    mocks.listCalendars.mockReturnValueOnce(
      new Promise((_, reject) => {
        refuse = () => reject(new NoCalendarAccess({ message: "insufficient scopes" }));
      }),
    );
    const listing = listConnections();
    await vi.waitFor(() => expect(mocks.listCalendars).toHaveBeenCalled());
    forgetRefusals(gmail.id);
    refuse();
    await listing;
    mocks.listCalendars.mockResolvedValue([]);
    expect((await listConnections())[0]!.resources[1]!.needs).toEqual([]);
  });

  it("shares a running check, and waits before retrying one that failed", async () => {
    mocks.listCalendars.mockRejectedValue(new Error("offline"));
    await Promise.all([listConnections(), listConnections()]);
    await listConnections();
    expect(mocks.listCalendars).toHaveBeenCalledTimes(1);
  });
});
