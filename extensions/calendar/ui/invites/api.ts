import { clientFor } from "@otter/client/bridge";
import { track } from "@otter/client/usage";

import type { InvitationCalls, RsvpResponse } from "../../shared/invites/operations.ts";
export type {
  InviteSummary,
  CalendarInvite,
  InviteReply,
  RsvpResponse,
} from "../../shared/invites/operations.ts";

const ipc = clientFor<InvitationCalls>();

export const invitesApi = {
  readInvite: (accountId: string, messageId: string, cachedOnly: boolean) =>
    ipc("calendar:readInvite", { accountId, messageId, cachedOnly }),

  getCalendarInvite: (accountId: string, messageId: string) =>
    ipc("calendar:getInvite", { accountId, messageId }),

  respondToInvite: (accountId: string, messageId: string, response: RsvpResponse) => {
    track("plugin_used", { plugin: "calendar-invites", action: response });
    return ipc("calendar:respond", { accountId, messageId, response });
  },

  addInvite: (
    accountId: string,
    messageId: string,
    target: { accountId: string; calendarId: string },
  ) =>
    ipc("calendar:addInvite", {
      accountId,
      messageId,
      targetAccountId: target.accountId,
      calendarId: target.calendarId,
    }),
};
