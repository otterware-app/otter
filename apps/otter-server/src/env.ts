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
  ACCOUNTS?: MailIdentity;
  IDENTITY_MODE?: "legacy" | "paused" | "accounts";
  ACCOUNTS_ORIGIN?: string;
  USER_HUB: DurableObjectNamespace<UserHubObject>;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_IOS_CLIENT_ID?: string;
  GOOGLE_GMAIL_CLIENT_ID: string;
  GOOGLE_GMAIL_CLIENT_SECRET: string;
  APP_ORIGIN: string;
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
  APNS_AGENTS_SANDBOX_TOPIC?: string;
  APNS_AGENTS_PRODUCTION_TOPIC?: string;
  APNS_TEST_ORIGIN?: string;
  AGENT_ESCALATE_MS?: string;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  GOOGLE_JWKS_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  MICROSOFT_DESKTOP_CLIENT_IDS?: string;
  MICROSOFT_JWKS_URL?: string;
  MICROSOFT_TOKEN_URL?: string;
  MICROSOFT_GRAPH_URL?: string;
  TUNNEL_LIMIT: RateLimit;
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
  LOCAL?: string;
  OTTER_ACCOUNT_FLAGS?: string;
}

type Session = {
  id: string;
  token: string;
  user: RelayUser;
  expiresAt: number;
  createdAt: number;
};

export type App = {
  Bindings: Env;
  Variables: { sql: typeof D1Client.Service; auth: Auth; session: Session };
};
