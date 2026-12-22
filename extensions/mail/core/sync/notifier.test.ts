import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { MailboxSession } from "@otter/runtime/connections/session";
import type { MailAccount, MessageSummary } from "@otter/contracts/mail-model";
import { MaxOpsBeforeYield } from "effect/Scheduler";
import { notifyNewMail, updateDockBadge } from "./notifier.ts";

const state = vi.hoisted(() => ({
  badges: [] as number[],
  requested: false,
  refresh: undefined as Promise<void> | undefined,
  mode: "inbox",
  account: undefined as unknown,
  notifications: [] as Record<string, unknown>[],
  off: new Set<string>(),
  bodies: {} as Record<string, string>,
  whileReadingBody: () => {},
  failures: 0,
}));

vi.mock("@otter/runtime/platform", async (original) => ({
  ...(await original<typeof import("@otter/runtime/platform")>()),
  platform: () => ({
    setUnreadCount: (n: number) => state.badges.push(n),
    notify: (n: Record<string, unknown>) => state.notifications.push(n),
  }),
}));
vi.mock("@otter/runtime/logger", () => ({
  logger: { failure: () => state.failures++, info: () => {} },
}));
vi.mock("@otter/runtime/preferences/settings-store", () => ({
  readSettings: Effect.sync(() => ({ notificationsMode: state.mode })),
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed(state.account),
  listAccounts: () => Effect.succeed([state.account]),
  accountLabel: (account: MailAccount) => account.name,
}));
vi.mock("../providers/index.ts", () => ({
  providerFor: () => ({
    getMessage: (_account: string, id: string) =>
      Effect.sync(() => {
        state.whileReadingBody();
        return { id, bodyText: state.bodies[id] ?? "", bodyHtml: null };
      }),
  }),
}));
vi.mock("../visibility.ts", () => ({
  mailAvailable: () => true,
  turnedOffMailboxes: () => state.off,
}));
vi.mock("../storage/mail-store.ts", async (original) => ({
  ...(await original<typeof import("../storage/mail-store.ts")>()),
  countInboxUnreadAll: () =>
    Effect.gen(function* () {
      if (state.requested) return 0;
      state.requested = true;
      queueMicrotask(() => {
        state.refresh = Effect.runPromise(updateDockBadge());
      });
      for (let i = 0; i < 100; i++) yield* Effect.sync(() => undefined);
      return 99;
    }),
  getMessageDetail: () => Effect.sync(() => null),
  upsertMessageDetail: () => Effect.sync(() => {}),
}));

let open = true;
const session = { accountId: "ann", current: () => open } as unknown as MailboxSession;
const LAST_SYNC = 1_000;
let headers = 0;
const mail = (id: string, patch: Partial<MessageSummary> = {}): MessageSummary => ({
  id,
  threadId: id,
  date: LAST_SYNC + 1,
  fromName: "Bob",
  fromEmail: "bob@shop.test",
  to: "ann@home.test",
  subject: `About ${id}`,
  snippet: `Start of ${id}`,
  unread: true,
  starred: false,
  labelIds: ["INBOX", "UNREAD"],
  hasAttachments: false,
  messageIdHeader: `<${++headers}@shop.test>`,
  ...patch,
});
const notify = async (...added: MessageSummary[]) => {
  state.notifications = [];
  await Effect.runPromise(notifyNewMail(session, added, LAST_SYNC));
  return state.notifications;
};

beforeEach(() => {
  open = true;
  state.mode = "inbox";
  state.account = {
    id: "ann",
    email: "ann@home.test",
    name: "Home",
    sendAs: ["Shop@home.test"],
  };
  state.off = new Set();
  state.bodies = {};
  state.whileReadingBody = () => {};
  state.failures = 0;
});

it("notifies of each unread message that arrived in the Inbox since the last sync", async () => {
  expect(
    await notify(
      mail("new"),
      mail("old", { date: LAST_SYNC }),
      mail("read", { unread: false }),
      mail("own", { fromEmail: "Ann@Home.test" }),
      mail("own-alias", { fromEmail: "shop@home.test" }),
      mail("filed", { labelIds: ["Work"] }),
    ),
  ).toEqual([
    {
      category: "mail",
      title: "Mail · Home",
      subtitle: "Bob",
      body: "About new",
      open: { accountId: "ann", messageId: "new" },
      code: undefined,
    },
  ]);
});

it("notifies of filed mail too when asked for everything, and of nothing when off", async () => {
  state.mode = "all";
  const bare = mail("bare", { labelIds: ["Work"], subject: "", fromName: "" });
  expect(await notify(bare)).toMatchObject([{ subtitle: "bob@shop.test", body: "Start of bare" }]);
  state.mode = "off";
  expect(await notify(mail("quiet"))).toEqual([]);
});

it("notifies once of copies of one message", async () => {
  const messageIdHeader = "<copies@shop.test>";
  expect(
    await notify(mail("one", { messageIdHeader }), mail("two", { messageIdHeader })),
  ).toHaveLength(1);
  expect(await notify(mail("three", { messageIdHeader }))).toEqual([]);
});

it("counts more than three messages in one notification that opens the newest", async () => {
  expect(
    await notify(
      mail("a"),
      mail("b", { date: LAST_SYNC + 9 }),
      mail("c", { date: LAST_SYNC + 9 }),
      mail("d"),
    ),
  ).toEqual([
    {
      category: "mail",
      title: "Mail · Home",
      body: "4 new messages",
      open: { accountId: "ann", messageId: "b" },
    },
  ]);
  expect(await notify(mail("e"), mail("f"), mail("g"))).toHaveLength(3);
});

it("adds a sign-in code only to text that doesn't already show it", async () => {
  state.bodies = { later: "Your verification code is 482913" };
  const [later] = await notify(mail("later", { subject: "Your verification code" }));
  expect(later).toMatchObject({ body: "Your verification code\nCode: 482913", code: "482913" });
  const [shown] = await notify(mail("shown", { subject: "482913 is your verification code" }));
  expect(shown).toMatchObject({ body: "482913 is your verification code", code: "482913" });
});

it("names an alias's own mailbox, unless that mailbox is off", async () => {
  state.account = {
    ...(state.account as object),
    aliasMailboxes: [{ address: "Shop@home.test", name: "Shop" }],
  };
  const toAlias = { to: "shop@home.test" };
  expect(await notify(mail("alias", toAlias))).toMatchObject([
    { title: "Mail · Shop", open: { mailbox: "shop@home.test" } },
  ]);
  state.off = new Set(["shop@home.test"]);
  const [notification] = await notify(mail("alias-off", toAlias));
  expect(notification).toMatchObject({ title: "Mail · Home" });
  expect(notification!.open).toEqual({ accountId: "ann", messageId: "alias-off" });
});

it("stops as soon as the mailbox closes, and reports no failure for it", async () => {
  state.whileReadingBody = () => {
    open = false;
  };
  const coded = { subject: "Your verification code" };
  expect(await notify(mail("x", coded), mail("y", coded))).toEqual([]);
  expect(state.failures).toBe(0);
});

it("publishes the older badge before the next refresh", async () => {
  await Effect.runPromise(updateDockBadge().pipe(Effect.provideService(MaxOpsBeforeYield, 20)));
  await state.refresh;
  expect(state.badges).toEqual([99, 0]);
});
