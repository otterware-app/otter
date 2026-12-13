import type { MailAccount } from "@otter/client/mail/types";
import type { ConnectionResource } from "@otter/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { setCalendarPreference } from "../calendar/preferences";
import { setMailboxOn } from "../mailboxes";
import {
  applyChosenServices,
  requestAccountService,
  setAccountService,
} from "./account-service-access";

const calendar = vi.hoisted(() => ({ off: [] as string[] }));
vi.mock("../calendar/preferences", () => ({
  calendarPreferences: () => calendar,
  setCalendarPreference: vi.fn(),
}));
vi.mock("../mailboxes", () => ({ setMailboxOn: vi.fn() }));

const account: MailAccount = {
  id: "original",
  email: "original@example.test",
  name: "Original",
  services: ["mail"],
};
const resources: ConnectionResource[] = [
  { kind: "calendar", granted: false, needs: [] },
  { kind: "mail", granted: true, needs: [] },
];

describe("account service preferences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calendar.off = ["other", account.id];
  });

  it("uses the mailbox address and calendar account id when re-adding a sign-in", () => {
    applyChosenServices(account, ["calendar"]);
    expect(setMailboxOn).toHaveBeenCalledWith(account.email, false);
    expect(setCalendarPreference).toHaveBeenCalledWith("off", ["other"]);
    applyChosenServices(account, ["mail"]);
    expect(setMailboxOn).toHaveBeenLastCalledWith(account.email, true);
    expect(setCalendarPreference).toHaveBeenLastCalledWith("off", ["other", account.id]);
  });

  it("never enables the service on cancellation, a different account, or partial consent", async () => {
    await requestAccountService(account, "calendar", resources, async () => null);
    await requestAccountService(account, "calendar", resources, async () => ({
      ...account,
      id: "different",
      services: ["mail", "calendar"],
    }));
    await requestAccountService(account, "calendar", resources, async () => account);
    expect(setMailboxOn).not.toHaveBeenCalled();
    expect(setCalendarPreference).not.toHaveBeenCalled();
  });

  it("requests the selected service alongside existing grants and keeps concurrent changes", async () => {
    const signIn = vi.fn(async (): Promise<MailAccount> => {
      calendar.off.push("changed-during-sign-in");
      return { ...account, services: ["mail", "calendar"] };
    });
    await requestAccountService(account, "calendar", resources, signIn);
    expect(signIn).toHaveBeenCalledWith({ email: account.email, services: ["mail", "calendar"] });
    expect(setCalendarPreference).toHaveBeenCalledWith("off", ["other", "changed-during-sign-in"]);
    expect(setMailboxOn).not.toHaveBeenCalled();
  });

  it("does not ask for ungranted services when enabling mail", async () => {
    const signIn = vi.fn(async () => account);
    await requestAccountService(account, "mail", resources, signIn);
    expect(signIn).toHaveBeenCalledWith({ email: account.email, services: ["mail"] });
    expect(setMailboxOn).toHaveBeenCalledWith(account.email, true);
    setAccountService(account, "mail", false);
    expect(setMailboxOn).toHaveBeenLastCalledWith(account.email, false);
    expect(setCalendarPreference).not.toHaveBeenCalled();
  });
});
