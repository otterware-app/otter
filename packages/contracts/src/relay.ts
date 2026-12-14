export type SignInMethod = "google" | "microsoft" | "password";

export interface RelayUser {
  id: string;
  email: string;
  name: string | null;
  picture: string | null;
  signInMethods?: SignInMethod[];
}

import type { SharedMailAccess } from "./microsoft.ts";
import type { ResourceKind } from "./connections.ts";
import type { ImapSettings, MailProviderKind } from "./mail.ts";

/**
 * A mailbox the relay knows is the account's, for what it does itself (push, notifications, the
 * tunnel's allowance). What devices know of it is its `MailboxRecord` (agent-sync.ts).
 */
export interface RelayAccount {
  email: string;
  provider: MailProviderKind;
  imap: ImapSettings | null;
}

// A chosen picture is an inline data URL, never a link, so no device fetches it from anywhere.
export const MAILBOX_PICTURE_MAX_LENGTH = 48_000;

export function isMailboxPicture(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAILBOX_PICTURE_MAX_LENGTH &&
    /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

/** An IMAP mailbox's alias mailboxes' pictures, by address lower-cased. */
export type AliasPictures = Record<string, string>;

// Kept with the mailbox's row on the relay, which has a size limit.
export const ALIAS_PICTURES_MAX = 16;

export function isAliasPictures(value: unknown): value is AliasPictures {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= ALIAS_PICTURES_MAX &&
    entries.every(
      ([address, picture]) =>
        address.length <= 320 &&
        address.includes("@") &&
        address === address.toLowerCase() &&
        isMailboxPicture(picture),
    )
  );
}

export const GMAIL_SIGN_IN_CANCELLED = "sign-in-cancelled";

export interface MeResponse {
  user: RelayUser;
  pushTopic: string;
  outlook?: boolean;
  /** Lab flags the account sets for its user, over their own choices (`@otter/contracts/flags`). */
  flags?: Record<string, boolean | string>;
  /** What the account may use beyond the defaults (a module's `entitlement`). */
  entitlements?: string[];
}

/** An Otter Drive session for the Otter session that asked (`POST /v1/drive/session`), until `expiresAt` (ms). */
export interface DriveSessionResponse {
  token: string;
  expiresAt: number;
}

/** An Otter Accounting session for the Otter session that asked (`POST /v1/accounting/session`), until `expiresAt` (ms). */
export interface AccountingSessionResponse {
  token: string;
  expiresAt: number;
}

/** Microsoft rotates refresh tokens; replace the saved sealed token with each response's sealed value. */
export interface OutlookSignInResult {
  sharedMail?: SharedMailAccess;
  email: string;
  name: string;
  sealed: string;
  accessToken: string;
  expiresIn: number;
  /** What Microsoft's consent granted; absent when it didn't say. */
  granted?: ResourceKind[];
}

export interface OutlookTokenResponse {
  accessToken: string;
  expiresIn: number;
  idToken: string | null;
  sealed: string;
}

/**
 * Where a device has Google or Graph send a mailbox's calendar changes (a push channel's
 * address, a subscription's notificationUrl), and the secret they carry back (the channel's
 * token, the subscription's clientState), which the relay checks.
 */
export interface CalendarWatchResponse {
  notificationUrl: string;
  token: string;
}

export interface OutlookWatchResponse {
  notificationUrl: string;
  clientState: string;
}

/** `PUT /v1/push/device`: replaces this authenticated session's iPhone registration.
 * Only already-linked Gmail mailboxes are accepted. No Gmail credentials or mail content.
 * `DELETE /v1/push/device` removes it. A token can belong to only one session per topic/environment.
 */
export interface PutPushDeviceRequest {
  token: string;
  topic: string;
  environment: "sandbox" | "production";
  mode: "off" | "inbox" | "all";
  mailboxes: string[];
}

export interface MailPushMetadata {
  version: 1;
  userId: string;
  email: string;
  historyId: string;
  mode: "inbox" | "all";
}

export interface NewMailPushMetadata {
  version: 2;
  userId: string;
  email: string;
  provider: "gmail" | "outlook" | "imap";
  historyId: string;
  messageId: string;
  /** IMAP needs the folder and UIDVALIDITY to address a message safely. */
  folder?: string;
  uidValidity?: number;
  mode: "inbox" | "all";
}

/**
 * A silent push to Otter Mail: these messages were read or deleted elsewhere, so their alerts go.
 * It names every message cleared lately, not only the newest: APNs keeps one push for an iPhone
 * that's offline.
 */
export interface MailClearPushMetadata {
  version: 2;
  kind: "mail-clear";
  userId: string;
  email: string;
  messageIds: string[];
}

export interface NotificationConnection {
  email: string;
  provider: "gmail" | "outlook" | "imap";
  status: "connecting" | "ready" | "reauthorize" | "retry";
  updatedAt: number;
}

export interface AuthorizeNotificationConnectionResponse {
  url: string;
}

/**
 * `GET /v1/accounts?providers=gmail,imap`: the linked mailboxes of the
 * providers named. Without `providers` it lists Gmail accounts only: builds
 * from before IMAP take every row for a Gmail account. Unknown names are
 * ignored. `DELETE /v1/accounts/:email` takes the same parameter, and without
 * it unlinks only a Gmail account (an old build can't unlink an IMAP mailbox
 * it was never shown).
 */
export interface ListAccountsResponse {
  accounts: RelayAccount[];
}

/** Linking Gmail or Outlook requires an ID token for that address; updating an existing link does not.
 * Changing providers requires unlinking first. IMAP passwords stay on-device. */
export interface PutAccountRequest {
  idToken?: string;
  provider?: MailProviderKind;
  imap?: ImapSettings;
}

/**
 * TCP tunnel protocol: wait for the text frame `open`, then exchange binary stream bytes.
 * Frame boundaries have no meaning; text frames after `open` close the tunnel.
 * TLS runs on the client inside the tunnel, including STARTTLS on plaintext mail ports.
 * Session and origin checks, mail-only ports, public destinations and transfer limits
 * prevent the tunnel from becoming an unauthenticated general-purpose proxy.
 */
export const TUNNEL_CLOSE = {
  connectFailed: 4502,
  lost: 4500,
  /** 30 minutes without a byte either way. */
  idle: 4408,
  rateLimited: 4429,
  limit: 4413,
  backlog: 4507,
} as const;

export type RelayEvent =
  | { type: "mail"; email: string; historyId: string }
  /** A calendar of the mailbox changed: Google or Graph told the relay (`/v1/calendar/watch`). */
  | { type: "calendar"; email: string }
  | { type: "accounts" }
  /**
   * The account's store (preferences, mailboxes, agents, chats) changed on another device: see
   * agent-sync.ts. `email` is
   * empty for builds that take an event they don't know for a mailbox's: they find none.
   */
  | { type: "agent-sync"; email: "" }
  /** An agent's gateway has something for the user: the device reads it from the gateway itself. */
  | { type: "agent"; email: ""; pointer: AgentPointer }
  /** Something the account can see in Otter Drive changed (Drive told the relay): lists refresh. */
  | { type: "drive"; email: "" };

/**
 * What an agent's gateway tells the relay when it delivers something to Otter
 * (a message, a question, an approval): where to read it and, for an iPhone's alert as in
 * T3 Code, the chat's title and the agent's name; never what was said.
 * The relay passes it on to the account's devices and keeps nothing.
 * `finished`, a run that ended in one of Otter's chats, is only pushed to the iPhones: an app
 * that's open reads the run itself.
 */
export interface AgentPointer {
  /** The gateway's channel, one of the account's (`AgentChannel`). */
  channel: string;
  kind: "message" | "question" | "approval" | "finished";
  agentId: string;
  sessionKey: string | null;
  approvalId?: string;
  approvalKind?: "exec" | "plugin";
  resolved?: boolean;
  questionId?: string;
  title?: string;
  agentName?: string;
  at: number;
}

/**
 * What a push to Otter Agents carries beside its alert: the chat a tap opens, and who it's from
 * and in which chat, for the iPhone to show it as a message from the agent.
 */
export interface AgentPushMetadata {
  version: 1;
  kind: "agent";
  userId: string;
  pointer: Omit<AgentPointer, "channel">;
}

/** A silent push to Otter Agents: the chat was opened or answered on another device, so its alerts go. */
export interface AgentClearPushMetadata {
  version: 1;
  kind: "agent-clear";
  userId: string;
  sessionKey: string;
}

export type PresenceDevice = "desktop" | "web" | "ios";

/**
 * What a device tells the relay over its events socket: the agent session on screen while its
 * window has focus, whether the user is active on this computer, and which kind of device it is.
 * Said again every `WATCHING_EVERY_MS`: a device that stops saying it (asleep, gone) isn't
 * looking or active after `WATCHING_FOR_MS`.
 */
export interface WatchingMessage {
  type: "watching";
  session: string | null;
  active?: boolean;
  device?: PresenceDevice;
}

/**
 * Tells the relay which device sent the latest message in an agent session, so replies and asks
 * follow you back to the device you wrote from (e.g. phone vs laptop).
 */
export interface SentMessage {
  type: "sent";
  session: string;
  device: PresenceDevice;
  at?: number;
}

/**
 * Tells the relay an approval or question in `session` was answered on this device, cancelling
 * any queued phone escalation for it (`id` is `approval:<id>` or `question:<id>`).
 */
export interface ResolvedMessage {
  type: "resolved";
  session: string;
  id?: string;
}

export type ClientPresenceMessage = WatchingMessage | SentMessage | ResolvedMessage;

export const WATCHING_EVERY_MS = 30_000;
export const WATCHING_FOR_MS = 90_000;
export const AGENT_ESCALATE_MS = 60_000;
export const ORIGIN_TTL_MS = 30 * 60_000;
export const AGENT_COALESCE_MS = 15_000;

/** A gateway allowed to send the account's devices pointers, with a token shown once. */
export interface AgentChannel {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
}
