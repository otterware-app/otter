import type { ResourceKind } from "@otter/contracts";
import type { MailAccount, MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { backendCache } from "../cache.ts";
import { runs } from "../modules.ts";
import { grantsService } from "./account-store.ts";

export type InvitationSource = {
  cachedMessage(accountId: string, messageId: string): MessageDetail | null;
  cachedThread(accountId: string, threadId: string): MessageSummary[];
  fetchMessage(accountId: string, messageId: string): Promise<MessageDetail>;
  hasCachedAttachment(accountId: string, messageId: string, attachmentId: string): Promise<boolean>;
  getAttachmentData(
    accountId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<{ base64: string }>;
};

export type AccountResource = {
  invitations?: InvitationSource;
  available(): boolean;
  enabled(accountId: string): boolean;
  onPush(email?: string): Promise<void>;
  onRelayRefresh?(topic: string): Effect.Effect<void, Error>;
  onRelayOffline?(): void;
  onSignIn(account: MailAccount, assertActive: () => void): Effect.Effect<void, Error>;
  onGrantLost?(accountId: string): void;
  stop(accountId: string): void | Promise<void>;
  removeData?(accountId: string, running: boolean): void | Promise<void>;
  probe?(account: MailAccount): Promise<boolean>;
};

// The same profile can open with fewer services than the ones that wrote its data.
const resources = backendCache(() => new Map<ResourceKind, AccountResource>());

export function registerResource(kind: ResourceKind, resource: AccountResource) {
  const active = resources();
  if (active.has(kind)) throw new Error(`The ${kind} resource is already active.`);
  active.set(kind, resource);
  return () => active.delete(kind);
}

export function* activeResources() {
  for (const [kind, resource] of resources()) if (runs(kind)) yield resource;
}
export const resourceFor = (kind: ResourceKind) => (runs(kind) ? resources().get(kind) : undefined);
export const removeResourceData = (kind: ResourceKind, id: string) =>
  resources().get(kind)?.removeData?.(id, runs(kind));
export const resourceEnabled = (account: MailAccount, kind: ResourceKind) =>
  grantsService(account, kind) && !!resourceFor(kind)?.enabled(account.id);
