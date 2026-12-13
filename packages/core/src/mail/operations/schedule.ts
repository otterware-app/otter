import { attempt, evaluate, type Operations } from "../../runtime/effects.ts";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { snoozeThread, listSchedules, cancelSchedule, futureTime } from "../sync/mail-schedule.ts";
import { assertString } from "./input.ts";

export const schedule = {
  listSchedules: () => evaluate(() => listSchedules()),

  cancelSchedule: (p) => attempt(() => cancelSchedule(assertString(p?.id, "id"))),

  snoozeThread: (p) =>
    attempt(() =>
      snoozeThread(
        assertString(p?.accountId, "accountId"),
        assertString(p?.threadId, "threadId"),
        futureTime(p?.dueAt),
      ),
    ),
} satisfies Partial<Operations<MailOperations>>;
