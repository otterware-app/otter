import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { NoCalendarAccess } from "../providers/provider.ts";
import { Superseded } from "../session.ts";
import { toBase64, utf8Encode } from "@otter/shared/bytes";
import { operations } from "./operations.ts";

const kit = vi.hoisted(() => ({
  invitations: vi.fn<typeof import("../invitations.ts").invitations>(),
  cachedMessage: vi.fn(),
  cachedThread: vi.fn(),
  fetchMessage: vi.fn(),
  hasCachedAttachment: vi.fn(),
  getAttachmentData: vi.fn(),
  logger: { info: vi.fn() },
}));
vi.mock("../invitations.ts", () => ({ invitations: kit.invitations }));
vi.mock("@otter/runtime/logger", () => ({ logger: kit.logger, UserError: Error }));
vi.mock("@otter/runtime/connections/resources", () => ({
  resourceFor: () => ({
    enabled: () => true,
    invitations: {
      ...kit,
      cachedMessage: (...args: unknown[]) => Effect.sync(() => kit.cachedMessage(...args)),
      cachedThread: (...args: unknown[]) => Effect.sync(() => kit.cachedThread(...args)),
      fetchMessage: answering(kit.fetchMessage),
      getAttachmentData: answering(kit.getAttachmentData),
      hasCachedAttachment: answering(kit.hasCachedAttachment),
    },
  }),
}));

const source = { accountId: "guest@example.test", messageId: "current" };
const destination = { accountId: "work@example.test", calendarId: "team" };
type Calendar = ReturnType<typeof kit.invitations>;
const calendar = {
  find: vi.fn<Calendar["find"]>(),
  added: vi.fn<Calendar["added"]>(),
  respond: vi.fn<Calendar["respond"]>(),
  add: vi.fn<Calendar["add"]>(),
};
let mailbox = 0;
let targetMailbox = 0;

const message = (id = source.messageId, date = 2) => ({
  id,
  date,
  threadId: "thread",
  subject: "Review",
  labelIds: ["INBOX"],
  attachments: [{ mimeType: "text/calendar", filename: "invite.ics", id: "part" }],
});

function attachment(uid = "event", method = "REQUEST", date = "20261204T090000Z") {
  const ics = [
    "BEGIN:VCALENDAR",
    "PRODID:Microsoft Exchange",
    "METHOD:" + method,
    "BEGIN:VEVENT",
    "UID:" + uid,
    "SUMMARY:Review\\, part one",
    "LOCATION:Office",
    "DESCRIPTION:Review\\nNotes",
    "DTSTART:" + date,
    "DURATION:PT30M",
    "SEQUENCE:2",
    "ORGANIZER;CN=Alex:mailto:alex@example.test",
    "ATTENDEE;CN=Pat;PARTSTAT=TENTATIVE:mailto:guest@example.test",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  return { base64: toBase64(utf8Encode(ics)) };
}

const read = (cachedOnly = false) =>
  Effect.runPromise(operations["calendar:readInvite"]({ ...source, cachedOnly }));
const get = () => Effect.runPromise(operations["calendar:getInvite"](source));
const respond = () =>
  Effect.runPromise(operations["calendar:respond"]({ ...source, response: "accepted" }));
const add = () =>
  Effect.runPromise(
    operations["calendar:addInvite"]({
      ...source,
      targetAccountId: destination.accountId,
      calendarId: destination.calendarId,
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  mailbox = 0;
  targetMailbox = 0;
  kit.invitations.mockImplementation((_accountId, target) => {
    const initial = mailbox;
    const initialTarget = targetMailbox;
    return {
      ...calendar,
      available: true,
      assertActive() {
        if (initial !== mailbox || (target && initialTarget !== targetMailbox))
          throw new Superseded();
      },
    };
  });
  kit.cachedMessage.mockImplementation((_accountId: string, id: string) => message(id));
  kit.cachedThread.mockReturnValue([]);
  kit.hasCachedAttachment.mockResolvedValue(true);
  kit.getAttachmentData.mockResolvedValue(attachment());
  calendar.find.mockReturnValue(Effect.succeed(undefined));
  calendar.add.mockReturnValue(Effect.succeed(undefined));
  calendar.respond.mockReturnValue(Effect.succeed(undefined));
  calendar.added.mockReturnValue(Effect.succeed(null));
});

describe("calendar invitation operations", () => {
  it("uses only cached parts when requested and never carries an old miss or hit into another session", async () => {
    kit.cachedMessage.mockReturnValueOnce(null);
    expect(await read(true)).toBeNull();
    kit.hasCachedAttachment.mockResolvedValueOnce(false);
    expect(await read(true)).toBeNull();
    expect(kit.fetchMessage).not.toHaveBeenCalled();
    expect(kit.getAttachmentData).not.toHaveBeenCalled();
    expect(await read(true)).toMatchObject({ uid: "event", summary: "Review, part one" });
    mailbox++;
    kit.getAttachmentData.mockResolvedValue(attachment("replacement"));
    expect(await read(true)).toMatchObject({ uid: "replacement" });
    expect(kit.getAttachmentData).toHaveBeenCalledTimes(2);
    expect(calendar.find).not.toHaveBeenCalled();
  });

  it("reads the previous time and a later cancellation, ignoring drafts, replies and unrelated events", async () => {
    kit.cachedThread.mockReturnValue([
      message("old", 1),
      message(),
      message("reply", 3),
      message("other", 4),
      message("cancel", 5),
      { ...message("draft", 6), labelIds: ["DRAFT"] },
    ]);
    const parts = new Map([
      ["old", attachment("event", "REQUEST", "20261203T100000Z")],
      ["reply", attachment("event", "REPLY")],
      ["other", attachment("other")],
      ["cancel", attachment("event", "CANCEL")],
    ]);
    kit.getAttachmentData.mockImplementation(
      async (_owner: string, id: string) => parts.get(id) ?? attachment(),
    );
    expect(await read()).toMatchObject({
      start: "2026-12-04T09:00:00Z",
      end: "2026-12-04T09:30:00.000Z",
      movedFrom: { start: "2026-12-03T10:00:00Z", end: "2026-12-03T10:30:00.000Z" },
      updated: true,
      superseded: true,
      cancelled: false,
      sequence: 2,
      organizer: { name: "Alex", email: "alex@example.test" },
    });
    expect(kit.getAttachmentData).toHaveBeenCalledTimes(5);
  });

  it("keeps local attendee status without calendar access and skips lookups for replies", async () => {
    calendar.find.mockReturnValueOnce(Effect.fail(new NoCalendarAccess({ message: "" })));
    expect(await get()).toMatchObject({
      response: "tentative",
      calendarAccess: false,
      inCalendar: false,
    });
    kit.getAttachmentData.mockResolvedValue(attachment("event", "REPLY"));
    expect(await get()).toMatchObject({
      reply: { name: "Pat", you: true, response: "tentative", noteInBody: true },
    });
    expect(calendar.find).toHaveBeenCalledTimes(1);
  });

  it("answers the captured event and refreshes its calendar state without rereading the file", async () => {
    calendar.find.mockReturnValue(
      Effect.succeed({ response: "accepted" as const, htmlLink: "meeting" }),
    );
    expect(await respond()).toMatchObject({
      response: "accepted",
      htmlLink: "meeting",
      inCalendar: true,
    });
    expect(calendar.respond).toHaveBeenCalledWith("event", "accepted");
    expect(calendar.find).toHaveBeenCalledWith("event");
    expect(kit.invitations).toHaveBeenCalledTimes(1);
    expect(kit.getAttachmentData).toHaveBeenCalledTimes(1);
  });

  it("adds the parsed event to the specified calendar and uses its saved link", async () => {
    calendar.added.mockReturnValue(
      Effect.succeed({ ...destination, eventId: "key", htmlLink: "saved" }),
    );
    expect(await add()).toMatchObject({ added: true, htmlLink: "saved" });
    expect(kit.invitations).toHaveBeenCalledWith(source.accountId, destination);
    expect(kit.invitations).toHaveBeenCalledTimes(1);
    expect(calendar.add).toHaveBeenCalledWith("event", {
      title: "Review, part one",
      start: "2026-12-04T09:00:00.000Z",
      end: "2026-12-04T09:30:00.000Z",
      allDay: false,
      location: "Office",
      description: "Review\nNotes",
    });
    expect(kit.getAttachmentData).toHaveBeenCalledTimes(1);
    expect(calendar.added).toHaveBeenCalledWith("event");
  });
});

describe("mailbox replacement during an invitation operation", () => {
  it.each(["source", "target"] as const)(
    "captures the %s before starting a message fetch",
    async (which) => {
      kit.cachedMessage.mockReturnValueOnce(null);
      kit.fetchMessage.mockImplementationOnce(async () => {
        if (which === "source") mailbox++;
        else targetMailbox++;
        return message();
      });
      await expect(add()).rejects.toMatchObject({ _tag: "Superseded" });
      expect(kit.getAttachmentData).not.toHaveBeenCalled();
      expect(calendar.add).not.toHaveBeenCalled();
    },
  );

  it("cannot fetch an attachment from a replacement mailbox after probing the old cache", async () => {
    kit.hasCachedAttachment.mockImplementationOnce(async () => {
      mailbox++;
      return true;
    });
    await expect(read(true)).rejects.toMatchObject({ _tag: "Superseded" });
    expect(kit.getAttachmentData).not.toHaveBeenCalled();
  });

  it("never answers an event read from a previous session after a same-id replacement", async () => {
    let entered!: () => void;
    let resume!: () => void;
    const start = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    kit.getAttachmentData.mockImplementationOnce(async () => {
      entered();
      await pending;
      return attachment("old");
    });
    const first = respond();
    await start;
    mailbox++;
    kit.getAttachmentData.mockResolvedValue(attachment("new"));
    expect(await get()).toMatchObject({ uid: "new" });
    resume();
    await expect(first).rejects.toMatchObject({ _tag: "Superseded" });
    expect(calendar.respond).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ uid: "new" });
  });

  it("stops a versions scan before opening another message, even when a sibling read fails", async () => {
    kit.cachedThread.mockReturnValue([message("old", 1), message("later", 3)]);
    kit.getAttachmentData.mockResolvedValueOnce(attachment()).mockImplementationOnce(async () => {
      mailbox++;
      throw new Error("missing part");
    });
    await expect(get()).rejects.toMatchObject({ _tag: "Superseded" });
    expect(kit.cachedMessage).toHaveBeenCalledTimes(2);
    expect(calendar.added).not.toHaveBeenCalled();
    expect(calendar.find).not.toHaveBeenCalled();
  });

  it("never treats a stale lookup as an optional calendar-access failure", async () => {
    calendar.find.mockImplementationOnce(() => {
      mailbox++;
      return Effect.fail(new NoCalendarAccess({ message: "" }));
    });
    await expect(get()).rejects.toMatchObject({ _tag: "Superseded" });
  });

  it("does not refresh through a new handle after an in-flight write", async () => {
    calendar.add.mockImplementationOnce(() => {
      targetMailbox++;
      return Effect.succeed(undefined);
    });
    await expect(add()).rejects.toMatchObject({ _tag: "Superseded" });
    expect(kit.invitations).toHaveBeenCalledTimes(1);
    expect(calendar.find).not.toHaveBeenCalled();
  });
});
