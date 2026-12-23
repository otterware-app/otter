import type { ResourceKind } from "@otter/contracts";
import type { MailAccount, MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { backendState } from "../scope.ts";
import { runs } from "../modules.ts";
import { grantsService } from "./account-store.ts";

export type InvitationSource = {
  cachedMessage(accountId: string, messageId: string): Effect.Effect<MessageDetail | null, Error>;
  cachedThread(accountId: string, threadId: string): Effect.Effect<MessageSummary[], Error>;
  fetchMessage(accountId: string, messageId: string): Effect.Effect<MessageDetail, Error>;
  hasCachedAttachment(
    accountId: string,
    messageId: string,
    attachmentId: string,
  ): Effect.Effect<boolean, Error>;
  getAttachmentData(
    accountId: string,
    messageId: string,
    attachmentId: string,
  ): Effect.Effect<{ base64: string }, Error>;
};

export type AccountResource = {
  invitations?: InvitationSource;
  available(): boolean;
  enabled(accountId: string): boolean;
  onPush(email?: string): Effect.Effect<void, Error>;
  onRelayRefresh?(topic: string): Effect.Effect<void, Error>;
  onRelayOffline?(): void;
  onSignIn(account: MailAccount, assertActive: () => void): Effect.Effect<void, Error>;
  onGrantLost?(accountId: string): Effect.Effect<void, Error>;
  stop(accountId: string): Effect.Effect<void, Error>;
  removeData?(accountId: string, running: boolean): Effect.Effect<void, Error>;
  probe?(account: MailAccount): Effect.Effect<boolean, Error>;
};

const resources = backendState(() => new Map<ResourceKind, AccountResource>());

export function registerResource(kind: ResourceKind, resource: AccountResource) {
  const active = resources.current();
  if (active.has(kind)) throw new Error(`The ${kind} resource is already active.`);
  active.set(kind, resource);
  return () => active.delete(kind);
}

export function* activeResources() {
  for (const [kind, resource] of resources.current()) if (runs(kind)) yield resource;
}
export const resourceFor = (kind: ResourceKind) =>
  runs(kind) ? resources.current().get(kind) : undefined;
export const removeResourceData = (kind: ResourceKind, id: string) =>
  resources.current().get(kind)?.removeData?.(id, runs(kind)) ?? Effect.void;
export const resourceEnabled = (account: MailAccount, kind: ResourceKind) =>
  grantsService(account, kind) && !!resourceFor(kind)?.enabled(account.id);
