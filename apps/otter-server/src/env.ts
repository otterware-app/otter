import { type RelayUser } from "@otter/contracts/relay";
import type { MailIdentity } from "@otter/contracts/identity";
import { type Auth } from "./auth.ts";
import type { D1Client } from "@effect/sql-d1/D1Client";
import type { NotificationMailbox as NotificationMailboxObject } from "./notification-mailbox.ts";
import type { UserHub as UserHubObject } from "./user-hub.ts";

export interface Env {
  NOTIFICATION_MAILBOX: DurableObjectNamespace<NotificationMailboxObject>;
  NOTIFICATION_CREDENTIAL_SECRET?: string;
  NOTIFICATION_GOOGLE_CLIENT_ID?: string;
  NOTIFICATION_GOOGLE_CLIENT_SECRET?: string;
  NOTIFICATION_GOOGLE_PUSH_TOPIC?: string;
  NOTIFICATION_GOOGLE_API_ORIGIN?: string;
  NOTIFICATION_MICROSOFT_CLIENT_ID?: string;
  NOTIFICATION_MICROSOFT_CLIENT_SECRET?: string;
  NOTIFICATION_IMAP_TEST_TARGET?: string;
  DB: D1Database;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  /** Private compatibility adapter to the independent Otter Accounts service. */
  ACCOUNTS?: MailIdentity;
  IDENTITY_MODE?: "legacy" | "paused" | "accounts";
  ACCOUNTS_ORIGIN?: string;
  USER_HUB: DurableObjectNamespace<UserHubObject>;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_IOS_CLIENT_ID?: string;
  GOOGLE_GMAIL_CLIENT_ID: string;
  GOOGLE_GMAIL_CLIENT_SECRET: string;
  /** Where the web app runs (https://mail.otterware.app): trusted for CORS and redirects. */
  APP_ORIGIN: string;
  /** Other hosts the relay answers on, with their own web app: see hosts.ts. */
  RELAY_HOSTS?: string;
  DRIVE_ORIGIN: string;
  ACCOUNTING_ORIGIN: string;
  COOKIE_DOMAIN?: string;
  PUSH_TOPIC: string;
  PUSH_AUDIENCE: string;
  PUSH_SERVICE_ACCOUNT: string;
  APNS_TEAM_ID?: string;
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_SANDBOX_TOPIC?: string;
  APNS_PRODUCTION_TOPIC?: string;
  /** Otter Agents (apps/otter-agents-mobile): its devices hear what agents ask and send, never mail. */
  APNS_AGENTS_SANDBOX_TOPIC?: string;
  APNS_AGENTS_PRODUCTION_TOPIC?: string;
  APNS_TEST_ORIGIN?: string;
  AGENT_ESCALATE_MS?: string;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  GOOGLE_JWKS_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  /**
   * The web app's Microsoft OAuth client (an Entra app registration, "Web"
   * platform): its Outlook sign-in. Without it and its secret, the web app
   * has no Outlook.
   */
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  MICROSOFT_DESKTOP_CLIENT_IDS?: string;
  MICROSOFT_JWKS_URL?: string;
  MICROSOFT_TOKEN_URL?: string;
  MICROSOFT_GRAPH_URL?: string;
  TUNNEL_LIMIT: RateLimit;
  /** Tunnels a minute per user to any other host: adding a mailbox, before it's linked. */
  TUNNEL_UNLINKED_LIMIT: RateLimit;
  TUNNEL_TEST_TARGET?: string;
  /**
   * "true" lets the tunnel reach any host and port, a mail server on this
   * machine included. Only `pnpm dev` sets it; never in wrangler.jsonc.
   */
  TUNNEL_ALLOW_PRIVATE?: string;
  /**
   * "true" opens the demo's routes (`pnpm dev:demo`): an Otter session for any
   * address, without Google, and its saved Gmail sign-in sealed for it. Only
   * the dev runner sets it; never in wrangler.jsonc.
   */
  DEV_DEMO?: string;
  /** Set by scripts/local-config.ts for tests and dev runs: they never send error reports. */
  LOCAL?: string;
  /**
   * Lab flags and entitlements by account, for `/v1/me`: JSON from an address, or "*" for
   * everyone, to `{ flags?, entitlements? }` (account-flags.ts).
   */
  OTTER_ACCOUNT_FLAGS?: string;
}

type Session = {
  id: string;
  /** The Otter session's own token: what Drive and Accounting check with Otter Accounts (`/v1/drive/session`). */
  token: string;
  user: RelayUser;
  expiresAt: number;
  createdAt: number;
};

export type App = {
  Bindings: Env;
  Variables: { sql: typeof D1Client.Service; auth: Auth; session: Session };
};
