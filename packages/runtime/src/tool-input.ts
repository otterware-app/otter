import * as Effect from "effect/Effect";
import { accountViews } from "./connections/account-view.ts";
import type { ResourceKind } from "@otter/contracts";
import { resourceEnabled } from "./connections/resources.ts";

import type { MailAccount } from "@otter/contracts/mail-model";

import type { ToolArgs } from "./tools.ts";
export type { AgentTool, ToolArgs, ToolCaller, ToolContext, ToolFiles } from "./tools.ts";

export function str(args: ToolArgs, key: string): string {
  const value = optStr(args, key);
  if (!value) throw new Error(`"${key}" is required.`);
  return value;
}

export function optStr(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`"${key}" must be a string.`);
  return value.trim() || undefined;
}

export function strList(args: ToolArgs, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  if (!list.every((v) => typeof v === "string"))
    throw new Error(`"${key}" must be a list of strings.`);
  return list.map((v) => v.trim()).filter(Boolean);
}

export function optBool(args: ToolArgs, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error(`"${key}" must be true or false.`);
  return value;
}

export function optInt(args: ToolArgs, key: string, max: number): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1)
    throw new Error(`"${key}" must be a positive number.`);
  return Math.min(Math.floor(value), max);
}

export const listMailboxes = accountViews;

function enabledAccounts(accounts: MailAccount[], service: ResourceKind) {
  return accounts.filter((account) => resourceEnabled(account, service));
}

function selectMailbox(
  accounts: MailAccount[],
  wanted: string | undefined,
  key: string,
  service: ResourceKind,
) {
  const eligible = enabledAccounts(accounts, service);
  const address = wanted?.toLowerCase();
  const found =
    !address && eligible.length === 1
      ? eligible[0]
      : eligible.find((a) => a.email.toLowerCase() === address || a.id.toLowerCase() === address);
  if (found) return Effect.succeed(found);
  const known = eligible.map((a) => a.email).join(", ") || "none";
  return Effect.fail(
    new Error(
      address ? `No mailbox "${address}". Mailboxes: ${known}.` : `"${key}" is required: ${known}.`,
    ),
  );
}

export const mailbox = Effect.fn("Tools.mailbox")(function* (
  args: ToolArgs,
  key = "account",
  service: ResourceKind = "mail",
) {
  const accounts = yield* listMailboxes();
  return yield* selectMailbox(accounts, optStr(args, key), key, service);
});

export const mailboxes = Effect.fn("Tools.mailboxes")(function* (
  args: ToolArgs,
  key = "accounts",
  service: ResourceKind = "mail",
) {
  const wanted = strList(args, key);
  const accounts = yield* listMailboxes();
  if (!wanted?.length) return enabledAccounts(accounts, service);
  return yield* Effect.forEach(wanted, (name) =>
    selectMailbox(accounts, name.trim(), "account", service),
  );
});
