import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as S from "effect/Schema";

const requestId = S.String.check(
  S.isUUID(),
  S.makeFilter((value) => !value.includes("F") || !/^[-f]+$/i.test(value)),
);
export const todoistTaskInput = S.Struct({
  content: S.Trim.check(S.isBetweenLength(1, 500)),
  description: S.String.check(S.isMaxLength(12000)).pipe(S.withDecodingDefault(Effect.succeed(""))),
  projectId: S.optional(S.NonEmptyString.check(S.isMaxLength(200))),
  sectionId: S.optional(S.NonEmptyString.check(S.isMaxLength(200))),
  assigneeId: S.optional(S.NullOr(S.String.check(S.isMaxLength(200)))),
  labels: S.optional(
    S.mutable(S.Array(S.Trim.check(S.isBetweenLength(1, 100)))).check(S.isMaxLength(100)),
  ),
  due: S.optional(S.Trim.check(S.isMaxLength(200))),
  priority: S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(4)).pipe(
    S.withDecodingDefault(Effect.succeed(1)),
  ),
  requestId,
  email: S.optional(S.Struct({ accountId: S.NonEmptyString, messageId: S.NonEmptyString })),
});
export const todoistTaskUpdate = S.Struct({
  ...todoistTaskInput.mapFields(Struct.omit(["email"])).mapFields(Struct.map(S.optional)).fields,
  id: S.NonEmptyString.check(S.isMaxLength(200)),
  description: S.optional(S.String.check(S.isMaxLength(12000))),
  priority: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(4))),
  requestId,
  moveRequestId: requestId,
  sectionId: S.optional(S.NullOr(S.NonEmptyString.check(S.isMaxLength(200)))),
});
export const todoistReminderInput = S.Struct({
  itemId: S.NonEmptyString.check(S.isMaxLength(200)),
  due: S.Trim.check(S.isBetweenLength(1, 200)),
  requestId,
});
export type TodoistTaskUpdate = typeof todoistTaskUpdate.Encoded;
export type TodoistReminderInput = typeof todoistReminderInput.Encoded;
export type TodoistSection = { id: string; name: string; project_id: string };
export type TodoistCollaborator = { id: string; name: string; email: string };
export type TodoistReminder = {
  id: string;
  type: string;
  minute_offset: number;
  due: { date: string; string: string } | null;
};
export type TodoistTaskInput = typeof todoistTaskInput.Encoded;
export type TodoistProject = { id: string; name: string };
export type TodoistTask = {
  id: string;
  content: string;
  description: string;
  project_id: string;
  priority: number;
  section_id?: string | null;
  responsible_uid?: string | null;
  labels?: string[];
  due: { date: string; string: string; is_recurring: boolean } | null;
};
export type TodoistPage = { results: TodoistTask[]; next_cursor: string | null };
