import * as Effect from "effect/Effect";
import { mail as mailOperations } from "../operations/mail.ts";
import { type MailAccount } from "@otter/contracts/mail-model";
import { cachedSubject } from "../queries.ts";
import {
  mailbox,
  optBool,
  str,
  strList,
  type AgentTool,
  type ToolArgs,
} from "@otter/runtime/tool-input";
import { ACCOUNT, labelsOf, labelId } from "./input.ts";

const subjects = Effect.fnUntraced(function* (account: MailAccount, threadIds: string[]) {
  const shown = yield* Effect.forEach(
    threadIds.slice(0, 5),
    Effect.fnUntraced(function* (id: string) {
      const subject = yield* cachedSubject(account.id, id);
      return subject !== undefined ? `“${subject || "(no subject)"}”` : id;
    }),
  );
  return shown.join(", ") + (threadIds.length > 5 ? ` and ${threadIds.length - 5} more` : "");
});

const threads = Effect.fnUntraced(function* (args: ToolArgs, account: MailAccount) {
  const ids = strList(args, "threadIds");
  if (!ids?.length) throw new Error(`"threadIds" is required.`);
  for (const id of ids) {
    if ((yield* cachedSubject(account.id, id)) === undefined)
      throw new Error(`No conversation ${id} in ${account.email} on this device.`);
  }
  return ids;
});

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const changeTools: AgentTool[] = [
  {
    name: "update_threads",
    title: "Update conversations",
    description:
      "Archives, moves back to the inbox, marks read or unread, stars or unstars, and adds or removes labels on conversations of one mailbox. In IMAP mailboxes a message is in one folder: adding a label moves it there.",
    input: {
      type: "object",
      properties: {
        account: ACCOUNT,
        threadIds: { type: "array", items: { type: "string" } },
        archive: { type: "boolean", description: "Out of the inbox." },
        moveToInbox: { type: "boolean" },
        read: { type: "boolean", description: "true: mark read; false: mark unread." },
        starred: { type: "boolean" },
        addLabels: { type: "array", items: { type: "string" }, description: "Label names." },
        removeLabels: { type: "array", items: { type: "string" } },
      },
      required: ["threadIds"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const ids = yield* threads(args, account);
        const labels = yield* labelsOf(account);
        const add = new Set<string>();
        const remove = new Set<string>();
        const done: string[] = [];
        const archive = optBool(args, "archive");
        const inbox = optBool(args, "moveToInbox");
        if (archive && inbox)
          return yield* Effect.fail(
            new Error(`"archive" and "moveToInbox" contradict each other.`),
          );
        if (archive) {
          remove.add("INBOX");
          done.push("archive");
        }
        if (inbox) {
          add.add("INBOX");
          done.push("move to the inbox");
        }
        const read = optBool(args, "read");
        if (read !== undefined) {
          (read ? remove : add).add("UNREAD");
          done.push(read ? "mark read" : "mark unread");
        }
        const starred = optBool(args, "starred");
        if (starred !== undefined) {
          (starred ? add : remove).add("STARRED");
          done.push(starred ? "star" : "unstar");
        }
        for (const [key, into, verb] of [
          ["addLabels", add, "label"],
          ["removeLabels", remove, "unlabel"],
        ] as const) {
          const names = strList(args, key) ?? [];
          for (const name of names) into.add(labelId(account, labels, name));
          if (names.length) done.push(`${verb} ${names.join(", ")}`);
        }
        if (add.size === 0 && remove.size === 0)
          return yield* Effect.fail(new Error("Nothing to change."));
        const action = done.join(", ");
        yield* ctx.confirm(
          `${action[0].toUpperCase()}${action.slice(1)}: ${plural(ids.length, "conversation")} in ${account.email}\n${yield* subjects(account, ids)}`,
        );
        for (const threadId of ids) {
          const title = (yield* cachedSubject(account.id, threadId)) || "(no subject)";
          yield* mailOperations.modifyThread({
            accountId: account.id,
            threadId,
            addLabelIds: [...add],
            removeLabelIds: [...remove],
          });
          ctx.changed?.({
            action: "updated",
            title,
            target: { kind: "thread", id: threadId, accountId: account.id },
          });
        }
        return { updated: ids.length };
      }),
  },
  {
    name: "trash_threads",
    title: "Move to Trash",
    description:
      "Moves conversations of one mailbox to the Trash (restore_threads brings them back).",
    input: {
      type: "object",
      properties: { account: ACCOUNT, threadIds: { type: "array", items: { type: "string" } } },
      required: ["threadIds"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const ids = yield* threads(args, account);
        yield* ctx.confirm(
          `Move ${plural(ids.length, "conversation")} in ${account.email} to the Trash\n${yield* subjects(account, ids)}`,
        );
        for (const threadId of ids) {
          const title = (yield* cachedSubject(account.id, threadId)) || "(no subject)";
          yield* mailOperations.trashThread({ accountId: account.id, threadId });
          ctx.changed?.({
            action: "trashed",
            title,
            target: { kind: "thread", id: threadId, accountId: account.id },
          });
        }
        return { trashed: ids.length };
      }),
  },
  {
    name: "restore_threads",
    title: "Restore from Trash",
    description: "Takes conversations out of the Trash, back where they were.",
    input: {
      type: "object",
      properties: { account: ACCOUNT, threadIds: { type: "array", items: { type: "string" } } },
      required: ["threadIds"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const ids = yield* threads(args, account);
        yield* ctx.confirm(
          `Restore ${plural(ids.length, "conversation")} in ${account.email} from the Trash\n${yield* subjects(account, ids)}`,
        );
        for (const threadId of ids) {
          const title = (yield* cachedSubject(account.id, threadId)) || "(no subject)";
          yield* mailOperations.untrashThread({ accountId: account.id, threadId });
          ctx.changed?.({
            action: "restored",
            title,
            target: { kind: "thread", id: threadId, accountId: account.id },
          });
        }
        return { restored: ids.length };
      }),
  },
  {
    name: "create_label",
    title: "Create a label",
    description: "Creates a label (IMAP: a folder). Nest with slashes: Projects/Otter.",
    input: {
      type: "object",
      properties: { account: ACCOUNT, name: { type: "string" } },
      required: ["name"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const name = str(args, "name");
        yield* ctx.confirm(`Create the label “${name}” in ${account.email}`);
        const label = yield* mailOperations.createLabel({ accountId: account.id, name });
        ctx.changed?.({
          action: "created",
          title: label.name,
          target: { kind: "label", id: label.id, accountId: account.id },
        });
        return { name: label.name };
      }),
  },
];
