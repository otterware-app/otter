import * as Effect from "effect/Effect";
import { mail } from "../../mail/operations/mail.ts";
import { turnedOffMailboxes } from "../../mail/visibility.ts";
import type { AgentAccess } from "@otter/contracts/agent-tokens";
import type { ChatChange, ResourceKind } from "@otter/contracts";
import { grantsService } from "../../mail/queries.ts";

import type { MailAccount } from "@otter/contracts/mail-model";
import type { Emit, RuntimeMode } from "../types.ts";

export type ToolFiles = {
  save(name: string, bytes: Uint8Array): Promise<string>;
  read(path: string): Promise<{ name: string; bytes: Uint8Array }>;
};

export type ToolCaller = {
  /** The chat's runtime mode now: full access makes changes without asking. */
  mode(): RuntimeMode | Promise<RuntimeMode>;
  turn(): { requestId: string; emit: Emit } | null;
  access?(): AgentAccess;
  files?: ToolFiles;
  /** The agent's own tools beside Otter's (OpenClaw's automations). */
  tools?: AgentTool[];
};

export type ToolContext = {
  caller: ToolCaller;
  changed?(change: ChatChange): void;
  /**
   * Asks the user before a change (unless the chat has full access or they
   * allowed this tool for the chat); throws when they decline. `detail` is
   * exactly what will happen, shown verbatim.
   */
  confirm(detail: string): Effect.Effect<void, Error>;
};

export type ToolArgs = Record<string, unknown>;

export type AgentTool = {
  name: string;
  title: string;
  description: string;
  input: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** Only reads. Anything else confirms before changing a mailbox. */
  readOnly?: boolean;
  /** Tools allowed together for a chat: allowing one allows them all (the browser's). */
  approval?: string;
  /** Can't be undone: it sends something to someone, or deletes for good. Not "safe". */
  permanent?: boolean;
  /** Needs files on this device (attachments). */
  needsFiles?: boolean;
  run(args: ToolArgs, ctx: ToolContext): Effect.Effect<unknown, Error>;
};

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

export const listMailboxes = () => mail.listAccounts();

function selectMailbox(
  accounts: MailAccount[],
  wanted: string | undefined,
  key: string,
  service: ResourceKind,
) {
  const eligible = accounts.filter((a) => grantsService(a, service));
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

export const mailbox = Effect.fn("Agents.mailbox")(function* (
  args: ToolArgs,
  key = "account",
  service: ResourceKind = "mail",
) {
  const accounts = yield* listMailboxes();
  return yield* selectMailbox(accounts, optStr(args, key), key, service);
});

export const mailboxes = Effect.fn("Agents.mailboxes")(function* (
  args: ToolArgs,
  key = "accounts",
  service: ResourceKind = "mail",
) {
  const wanted = strList(args, key);
  const accounts = yield* listMailboxes();
  if (!wanted?.length) {
    const off = turnedOffMailboxes();
    return accounts.filter((a) => !off.has(a.id) && grantsService(a, service));
  }
  return yield* Effect.forEach(wanted, (name) =>
    selectMailbox(accounts, name.trim(), "account", service),
  );
});
