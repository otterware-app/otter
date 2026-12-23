import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { RequestFailure } from "../failures.ts";
import { array } from "./schema.ts";

const todoistTask = S.Struct({
  id: S.String,
  content: S.String,
  description: S.String,
  project_id: S.String,
  priority: S.Finite,
  section_id: S.optional(S.NullOr(S.String)),
  responsible_uid: S.optional(S.NullOr(S.String)),
  labels: S.optional(array(S.String)),
  due: S.NullOr(S.Struct({ date: S.String, string: S.String, is_recurring: S.Boolean })),
});
const todoistPage = S.Struct({ results: array(todoistTask), next_cursor: S.NullOr(S.String) });
const todoistSection = S.Struct({ id: S.String, name: S.String, project_id: S.String });
const todoistReminder = S.Struct({
  id: S.String,
  type: S.String,
  minute_offset: S.Finite,
  due: S.NullOr(S.Struct({ date: S.String, string: S.String })),
});
const translationSettings = S.Struct({ readLanguages: array(S.String), autoTranslate: S.Boolean });
const translationStatus = S.Literals([
  "ok",
  "notInstalled",
  "needsDownload",
  "unsupported",
  "unavailable",
]);

export const Todoist = RpcGroup.make(
  Rpc.make("todoist:status", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    success: S.Struct({ connected: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:signIn", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:connect", {
    payload: S.Struct({ token: S.String, owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:disconnect", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:projects", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    success: array(S.Struct({ id: S.String, name: S.String })),
    error: RequestFailure,
  }),
  Rpc.make("todoist:tasks", {
    payload: S.Struct({
      projectId: S.optional(S.String),
      cursor: S.optional(S.String),
      filter: S.optional(S.String),
      owner: S.NullOr(S.String),
    }),
    success: todoistPage,
    error: RequestFailure,
  }),
  Rpc.make("todoist:create", {
    payload: S.Struct({
      content: S.String,
      requestId: S.String,
      description: S.optional(S.String),
      email: S.optional(S.Struct({ accountId: S.String, messageId: S.String })),
      projectId: S.optional(S.String),
      sectionId: S.optional(S.String),
      assigneeId: S.optional(S.NullOr(S.String)),
      labels: S.optional(array(S.String)),
      due: S.optional(S.String),
      priority: S.optional(S.Finite),
      owner: S.NullOr(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:update", {
    payload: S.Struct({
      id: S.String,
      requestId: S.String,
      moveRequestId: S.String,
      description: S.optional(S.String),
      projectId: S.optional(S.String),
      sectionId: S.optional(S.NullOr(S.String)),
      assigneeId: S.optional(S.NullOr(S.String)),
      labels: S.optional(array(S.String)),
      due: S.optional(S.String),
      priority: S.optional(S.Finite),
      content: S.optional(S.String),
      owner: S.NullOr(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:labels", {
    payload: S.Struct({ owner: S.NullOr(S.String) }),
    success: array(S.Struct({ id: S.String, name: S.String })),
    error: RequestFailure,
  }),
  Rpc.make("todoist:sections", {
    payload: S.Struct({ projectId: S.String, owner: S.NullOr(S.String) }),
    success: array(todoistSection),
    error: RequestFailure,
  }),
  Rpc.make("todoist:collaborators", {
    payload: S.Struct({ projectId: S.String, owner: S.NullOr(S.String) }),
    success: array(S.Struct({ id: S.String, name: S.String, email: S.String })),
    error: RequestFailure,
  }),
  Rpc.make("todoist:reminders", {
    payload: S.Struct({ id: S.String, owner: S.NullOr(S.String) }),
    success: array(todoistReminder),
    error: RequestFailure,
  }),
  Rpc.make("todoist:addReminder", {
    payload: S.Struct({
      itemId: S.String,
      due: S.String,
      requestId: S.String,
      owner: S.NullOr(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:deleteReminder", {
    payload: S.Struct({ id: S.String, requestId: S.String, owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("todoist:complete", {
    payload: S.Struct({ id: S.String, requestId: S.String, owner: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
);
export const Translation = RpcGroup.make(
  Rpc.make("translation:getSettings", { success: translationSettings, error: RequestFailure }),
  Rpc.make("translation:setSettings", {
    payload: S.Struct({
      readLanguages: S.optional(array(S.String)),
      autoTranslate: S.optional(S.Boolean),
    }),
    success: translationSettings,
    error: RequestFailure,
  }),
  Rpc.make("translation:detect", {
    payload: S.Struct({ text: S.String }),
    success: S.Struct({ language: S.NullOr(S.String), confidence: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("translation:translate", {
    payload: S.Struct({ segments: array(S.String), source: S.String, target: S.String }),
    success: S.Struct({ status: translationStatus, texts: array(S.String) }),
    error: RequestFailure,
  }),
);
