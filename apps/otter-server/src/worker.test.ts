import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import { execFileSync, spawnSync } from "node:child_process";
import * as http from "node:http";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  createLocalJWKSet,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
  SignJWT,
  EncryptJWT,
} from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { unstable_startWorker } from "wrangler";
import { derivedKey } from "./keys.ts";
import { localConfig } from "../scripts/local-config.ts";
import type { AgentMutation, AgentSyncRequest } from "@otter/contracts/agent-sync";
import { MICROSOFT_CONSUMER_TENANT } from "@otter/contracts";
import type { Chat } from "@otter/contracts/chats";

import {
  ALIAS_PICTURES_MAX,
  MAILBOX_PICTURE_MAX_LENGTH,
  TUNNEL_CLOSE,
} from "@otter/contracts/relay";

const extra = [S.Record(recordKey, S.Unknown)] as const;
const user = S.Struct({ id: S.String, email: S.String, name: S.String });
const readBody = S.decodeUnknownSync(S.Record(recordKey, S.Unknown));
const readMe = S.decodeUnknownSync(
  S.Struct({ user, pushTopic: S.String, outlook: S.optional(S.Boolean) }),
);
const readUser = S.decodeUnknownSync(S.Struct({ user }));
const readUrl = S.decodeUnknownSync(S.Struct({ url: S.String }));
const readConnections = S.decodeUnknownSync(
  S.Struct({ connections: S.Array(S.Struct({ email: S.String, status: S.String })) }),
);
const readAccounts = S.decodeUnknownSync(
  S.Struct({
    accounts: S.Array(S.StructWithRest(S.Struct({ email: S.String, provider: S.String }), extra)),
  }),
);
const readEvent = S.decodeUnknownSync(S.StructWithRest(S.Struct({ type: S.String }), extra));
const readSessions = S.decodeUnknownSync(S.Array(S.Struct({ token: S.String })));
const readOutlookWatch = S.decodeUnknownSync(
  S.Struct({ notificationUrl: S.String, clientState: S.String }),
);
const readCalendarWatch = S.decodeUnknownSync(
  S.Struct({ notificationUrl: S.String, token: S.String }),
);
const readSync = S.decodeUnknownSync(
  S.Struct({
    version: S.Natural,
    lastMutationId: S.Natural,
    more: S.Boolean,
    changes: S.Array(S.StructWithRest(S.Struct({ key: S.String, value: S.Unknown }), extra)),
  }),
);
const readChannel = S.decodeUnknownSync(
  S.Struct({ channel: S.Struct({ id: S.String }), token: S.String }),
);
const readChannels = S.decodeUnknownSync(
  S.StructWithRest(
    S.Struct({
      channels: S.Array(
        S.StructWithRest(
          S.Struct({ id: S.String, label: S.String, lastUsedAt: S.NullOr(S.Finite) }),
          extra,
        ),
      ),
    }),
    extra,
  ),
);
const signInResult = S.Struct({ email: S.String, sealed: S.String, accessToken: S.String });
const readGooglePopup = S.decodeUnknownSync(
  S.Struct({ type: S.String, result: S.optional(signInResult), error: S.optional(S.String) }),
);
const readGoogleToken = S.decodeUnknownSync(S.Struct({ accessToken: S.String, idToken: S.String }));
const readOutlookPopup = S.decodeUnknownSync(
  S.Struct({
    type: S.String,
    result: S.optional(
      S.Struct({ ...signInResult.fields, name: S.String, sharedMail: S.optional(S.String) }),
    ),
    error: S.optional(S.String),
  }),
);
const readOutlookToken = S.decodeUnknownSync(
  S.Struct({
    accessToken: S.String,
    expiresIn: S.Finite,
    idToken: S.NullOr(S.String),
    sealed: S.String,
  }),
);
const readRedirect = S.decodeUnknownSync(
  S.Struct({ redirect: S.optional(S.Boolean), url: S.optional(S.String) }),
);
const readTokens = S.decodeUnknownSync(
  S.Struct({ id_token: S.String, access_token: S.String, error: S.optional(S.String) }),
);
const readKeys = S.decodeUnknownSync(
  S.Struct({ keys: S.mutable(S.Array(S.StructWithRest(S.Struct({ kty: S.String }), extra))) }),
);
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const WEB_CLIENT_ID = "997327858649-test-web.apps.googleusercontent.com";
const NOTIFICATION_CLIENT_ID = "notification-client.apps.googleusercontent.com";
const IOS_CLIENT_ID = "test-ios-client.apps.googleusercontent.com";
const IOS_STORE_CLIENT_ID = "test-ios-store-client.apps.googleusercontent.com";
const MS_CLIENT_ID = "11111111-0000-0000-0000-00000000web0";
const NOTIFICATION_MS_CLIENT_ID = "11111111-0000-0000-0000-notifications";
const MS_DESKTOP_CLIENT_ID = "11111111-0000-0000-0000-0000desktop0";
const MS_TENANT = "aaaaaaaa-0000-0000-0000-000000000000";
const APP_ORIGIN = "http://app.test";
const PUSH_AUDIENCE = "https://relay.test/push/gmail";
const PUSH_SERVICE_ACCOUNT = "push@test.iam.gserviceaccount.com";
const root = path.resolve(import.meta.dirname, "..");
// Not `pnpm exec`: pnpm rewrites node_modules on the way, which the task cache takes for a
// change to every suite's inputs.
const wrangler = path.join(root, "node_modules", ".bin", "wrangler");

let signingKey: CryptoKey;
/** Where the tests' Otter Drive answers, as the relay knows it (`DRIVE_ORIGIN`). */
let driveOrigin: string;
let jwks: http.Server;
let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
let base: string;
let persistDir: string;
let mailServer: net.Server;
let mailTarget: string;
let notificationImapServer: net.Server;
let notificationImapTarget: string;
const notificationImapMessages: { uid: number; seen: boolean; reference: string; date: Date }[] =
  [];
const notificationImapIdle = new Map<net.Socket, string>();
const notificationImapCommands: string[] = [];
let apnsMock: http.Server;
const apnsDelays = new Map<string, number>();
const notifications: {
  token: string;
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
}[] = [];
const notificationMail = new Map<
  string,
  { historyId: string; added: { id: string; historyId: string; labels: string[] }[] }
>();
const notificationReads: {
  email: string;
  path: string;
  fields: string | null;
  format: string | null;
}[] = [];
const notificationApiErrors = new Map<string, { status: number; reason: string }>();
const notificationRefreshScopes = new Map<string, string>();

type BasicOutlookMessage = {
  id: string;
  receivedDateTime: string;
  isRead: boolean;
  isDraft: boolean;
  parentFolderId: string;
};
const notificationOutlookMail = new Map<string, BasicOutlookMessage[]>();
const outlookNotificationReads: { path: string; select: string | null }[] = [];

beforeAll(async () => {
  const apple = await generateKeyPair("ES256", { extractable: true });
  const appleKey = await exportPKCS8(apple.privateKey);
  apnsMock = http.createServer((req, res) => {
    if (req.method !== "POST" || !/^\/3\/device\/[a-f0-9]{64,512}$/.test(req.url ?? "")) {
      res.writeHead(404).end();
      return;
    }
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      let body: Record<string, unknown>;
      try {
        body = readBody(JSON.parse(data));
      } catch {
        res.writeHead(400).end();
        return;
      }
      const token = req.url!.split("/").at(-1)!;
      notifications.push({
        token,
        body,
        headers: req.headers,
      });
      const delay = apnsDelays.get(token);
      if (delay) setTimeout(() => res.writeHead(200).end(), delay);
      else res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => apnsMock.listen(0, "127.0.0.1", resolve));
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" };
  jwks = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/gmail/v1/users/me/")) {
      const address = /^Bearer at:([^:]+):/.exec(req.headers.authorization ?? "")?.[1];
      if (!address) {
        res.writeHead(401).end("{}");
        return;
      }
      const state = notificationMail.get(address) ?? { historyId: "100", added: [] };
      notificationMail.set(address, state);
      const url = new URL(req.url, "http://mock.test");
      notificationReads.push({
        email: address,
        path: url.pathname,
        fields: url.searchParams.get("fields"),
        format: url.searchParams.get("format"),
      });
      const failure = notificationApiErrors.get(address);
      if (failure && !url.pathname.endsWith("/profile")) {
        res
          .writeHead(failure.status)
          .end(JSON.stringify({ error: { errors: [{ reason: failure.reason }] } }));
        return;
      }
      let result: unknown;
      if (url.pathname.endsWith("/profile"))
        result = { emailAddress: address, historyId: state.historyId };
      else if (url.pathname.endsWith("/watch"))
        result = { historyId: state.historyId, expiration: String(Date.now() + 7 * 86_400_000) };
      else if (url.pathname.endsWith("/history")) {
        const baseline = BigInt(url.searchParams.get("startHistoryId") ?? "0");
        result = {
          historyId: state.historyId,
          history: state.added
            .filter((m) => BigInt(m.historyId) > baseline)
            .map((m) => ({ messagesAdded: [{ message: { id: m.id } }] })),
        };
      } else if (url.pathname.endsWith("/messages")) {
        // As Gmail answers a gmail.metadata grant: no search.
        if (url.searchParams.has("q")) {
          res.writeHead(403).end(JSON.stringify({ error: { errors: [{ reason: "forbidden" }] } }));
          return;
        }
        const unread = state.added.filter(
          (m) =>
            m.labels.includes("UNREAD") && !m.labels.some((l) => l === "TRASH" || l === "SPAM"),
        );
        result = { messages: unread.map((m) => ({ id: m.id })) };
      } else {
        const message = state.added.find((m) => m.id === url.pathname.split("/").at(-1));
        if (!message) {
          res.writeHead(404).end("{}");
          return;
        }
        result = { id: message.id, labelIds: message.labels };
      }
      res.writeHead(200).end(JSON.stringify(result));
      return;
    }
    if (req.url?.startsWith("/graph/v1.0/me")) {
      const email = /^Bearer mat:([^:]+):/.exec(req.headers.authorization ?? "")?.[1];
      const url = new URL(req.url, "http://mock.test");
      if (email && url.pathname !== "/graph/v1.0/me") {
        outlookNotificationReads.push({
          path: url.pathname,
          select: url.searchParams.get("$select"),
        });
        const messages = notificationOutlookMail.get(email) ?? [];
        if (url.pathname.includes("/mailFolders/")) {
          res
            .writeHead(200)
            .end(JSON.stringify({ id: "folder-" + url.pathname.split("/").at(-1) }));
          return;
        }
        if (url.pathname.endsWith("/messages")) {
          const filter = url.searchParams.get("$filter") ?? "";
          const since = /receivedDateTime ge (\S+)/.exec(filter)?.[1] ?? "";
          const unread = filter.includes("isRead eq false");
          res.writeHead(200).end(
            JSON.stringify({
              value: messages.filter((m) => m.receivedDateTime >= since && (!unread || !m.isRead)),
            }),
          );
          return;
        }
        const message = messages.find(
          (m) => m.id === decodeURIComponent(url.pathname.split("/").at(-1)!),
        );
        res.writeHead(message ? 200 : 404).end(JSON.stringify(message ?? {}));
        return;
      }
      res.writeHead(email ? 200 : 401);
      res.end(JSON.stringify({ mail: email?.toUpperCase(), displayName: "Outlook User" }));
      return;
    }
    if (req.url?.startsWith("/graph/v1.0/subscriptions")) {
      res.writeHead(200).end(JSON.stringify({ id: "basic-notification-subscription" }));
      return;
    }
    // Otter Drive's signing keys, which sign what it tells the relay (`/push/drive`).
    if (req.url === "/drive/api/auth/jwks") {
      res.writeHead(200).end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    // Otter Drive's suite-session: like Drive with Otter Accounts, it checks the token is a live session.
    if (req.url === "/drive/api/auth/suite-session" && req.method === "POST") {
      // Better Auth, as Drive runs it, refuses a POST without a JSON body.
      if (req.headers["content-type"] !== "application/json") {
        res.writeHead(415).end("{}");
        return;
      }
      const authorization = req.headers.authorization ?? "";
      void fetch(`${base}/v1/me`, { headers: { authorization } }).then(async (me) => {
        const { user } = me.ok ? readMe(await me.json()) : { user: null };
        if (!user || user.email.startsWith("drive-refused")) res.writeHead(401).end("{}");
        else
          res
            .writeHead(200)
            .end(JSON.stringify({ token: `drive:${user.id}`, expiresAt: 4_102_444_800_000 }));
      });
      return;
    }
    // Otter Accounting's, the same: it has no Better Auth, and takes the same request.
    if (req.url === "/accounting/api/auth/suite-session" && req.method === "POST") {
      const authorization = req.headers.authorization ?? "";
      void fetch(`${base}/v1/me`, { headers: { authorization } }).then(async (me) => {
        const { user } = me.ok ? readMe(await me.json()) : { user: null };
        if (!user) res.writeHead(401).end("{}");
        else
          res
            .writeHead(200)
            .end(JSON.stringify({ token: `accounting:${user.id}`, expiresAt: 4_102_444_800_000 }));
      });
      return;
    }
    if (req.url === "/token" || req.url === "/microsoft/token") {
      const respond = req.url === "/token" ? googleToken : microsoftToken;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on(
        "end",
        () =>
          void respond(new URLSearchParams(body)).then(([status, json]) => {
            res.writeHead(status);
            res.end(JSON.stringify(json));
          }),
      );
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve) => jwks.listen(0, "127.0.0.1", resolve));
  const { port } = jwks.address() as { port: number };
  driveOrigin = `http://127.0.0.1:${port}/drive`;

  mailServer = net.createServer((socket) => {
    socket.write("* OK hello\r\n");
    socket.on("error", () => {});
    socket.on("data", (data) => {
      if (String(data) === "bye\r\n") socket.end();
      else if (String(data) === "stall\r\n") socket.pause();
      else socket.write(data);
    });
  });
  await new Promise<void>((resolve) => mailServer.listen(0, "127.0.0.1", resolve));
  mailTarget = `127.0.0.1:${(mailServer.address() as net.AddressInfo).port}`;

  notificationImapServer = net.createServer((socket) => {
    socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR IDLE] notification fixture\r\n");
    let pending = "";
    socket.on("error", () => {});
    socket.on("close", () => notificationImapIdle.delete(socket));
    socket.on("data", (data) => {
      pending += String(data);
      while (pending.includes("\r\n")) {
        const end = pending.indexOf("\r\n"),
          line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (line === "DONE") {
          const tag = notificationImapIdle.get(socket);
          notificationImapIdle.delete(socket);
          socket.write(`${tag} OK idle complete\r\n`);
          continue;
        }
        const tag = line.split(" ")[0]!,
          command = line.slice(tag.length + 1);
        const kind = command.split(" ")[0]!.toUpperCase();
        notificationImapCommands.push(kind);
        if (kind === "CAPABILITY")
          socket.write(
            `* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR IDLE\r\n${tag} OK capability\r\n`,
          );
        else if (kind === "AUTHENTICATE" || kind === "LOGIN")
          socket.write(`${tag} OK authenticated\r\n`);
        else if (kind === "LIST") socket.write(`* LIST () "/" "INBOX"\r\n${tag} OK list\r\n`);
        else if (kind === "EXAMINE" || kind === "SELECT") {
          const next = Math.max(0, ...notificationImapMessages.map((m) => m.uid)) + 1;
          socket.write(
            `* ${notificationImapMessages.length} EXISTS\r\n* OK [UIDVALIDITY 41] stable\r\n* OK [UIDNEXT ${next}] next\r\n${tag} OK [READ-ONLY] selected\r\n`,
          );
        } else if (kind === "UID" && command.toUpperCase().startsWith("UID FETCH ")) {
          const range = command.split(" ")[2]!,
            [start, last] = range.split(":");
          const low = Number(start),
            high = last === "*" ? Infinity : last ? Number(last) : low;
          for (const message of notificationImapMessages.filter(
            (m) => m.uid >= low && m.uid <= high,
          )) {
            const date = message.date,
              month = [
                "Jan",
                "Feb",
                "Mar",
                "Apr",
                "May",
                "Jun",
                "Jul",
                "Aug",
                "Sep",
                "Oct",
                "Nov",
                "Dec",
              ][date.getUTCMonth()];
            const timestamp = `${date.getUTCDate()}-${month}-${date.getUTCFullYear()} ${[date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()].map((n) => String(n).padStart(2, "0")).join(":")} +0000`;
            const header = `Message-ID: <${message.reference}>\r\n\r\n`;
            const fields = `UID ${message.uid} FLAGS (${message.seen ? "\\Seen" : ""}) INTERNALDATE "${timestamp}"`;
            socket.write(
              `* ${message.uid} FETCH (${fields}${command.includes("HEADER.FIELDS") ? ` BODY[HEADER.FIELDS (MESSAGE-ID)] {${Buffer.byteLength(header)}}\r\n${header}` : ""})\r\n`,
            );
          }
          socket.write(`${tag} OK fetched\r\n`);
        } else if (kind === "IDLE") {
          notificationImapIdle.set(socket, tag);
          socket.write("+ idling\r\n");
        } else if (kind === "LOGOUT") {
          socket.end(`* BYE\r\n${tag} OK logout\r\n`);
        } else socket.write(`${tag} OK done\r\n`);
      }
    });
  });
  await new Promise<void>((resolve) => notificationImapServer.listen(0, "127.0.0.1", resolve));
  notificationImapTarget = `127.0.0.1:${(notificationImapServer.address() as net.AddressInfo).port}`;

  persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "otter-relay-test-"));
  // This suite exercises the local standalone identity. The central service has
  // its own integration suite; do not discover or call deployed services here.
  const config = path.join(persistDir, "wrangler.jsonc");
  fs.writeFileSync(config, localConfig());
  execFileSync(
    wrangler,
    [
      "--config",
      config,
      "d1",
      "migrations",
      "apply",
      "otter-mail-relay",
      "--local",
      "--persist-to",
      persistDir,
    ],
    { cwd: root, stdio: "ignore", env: { ...process.env, CI: "1" } },
  );

  worker = await unstable_startWorker({
    config,
    bindings: {
      APNS_KEY_ID: { type: "plain_text", value: "TESTKEY123" },
      APNS_TEAM_ID: { type: "plain_text", value: "TESTTEAM12" },
      APNS_PRIVATE_KEY: { type: "plain_text", value: appleKey },
      APNS_SANDBOX_TOPIC: { type: "plain_text", value: "dev.otterware.mail.dev" },
      APNS_PRODUCTION_TOPIC: { type: "plain_text", value: "dev.otterware.mail" },
      APNS_AGENTS_SANDBOX_TOPIC: { type: "plain_text", value: "dev.otterware.agents.dev" },
      APNS_AGENTS_PRODUCTION_TOPIC: { type: "plain_text", value: "dev.otterware.agents" },
      APNS_TEST_ORIGIN: {
        type: "plain_text",
        value: `http://127.0.0.1:${(apnsMock.address() as net.AddressInfo).port}`,
      },
      AGENT_ESCALATE_MS: { type: "plain_text", value: "400" },
      IDENTITY_MODE: { type: "plain_text", value: "legacy" },
      GOOGLE_CLIENT_ID: { type: "plain_text", value: CLIENT_ID },
      GOOGLE_IOS_CLIENT_ID: {
        type: "plain_text",
        value: `${IOS_CLIENT_ID},${IOS_STORE_CLIENT_ID}`,
      },
      GOOGLE_JWKS_URL: { type: "plain_text", value: `http://127.0.0.1:${port}/certs` },
      GOOGLE_TOKEN_URL: { type: "plain_text", value: `http://127.0.0.1:${port}/token` },
      MICROSOFT_CLIENT_ID: { type: "plain_text", value: MS_CLIENT_ID },
      MICROSOFT_CLIENT_SECRET: { type: "plain_text", value: "ms-secret" },
      MICROSOFT_DESKTOP_CLIENT_IDS: { type: "plain_text", value: MS_DESKTOP_CLIENT_ID },
      MICROSOFT_JWKS_URL: { type: "plain_text", value: `http://127.0.0.1:${port}/ms-keys` },
      MICROSOFT_TOKEN_URL: {
        type: "plain_text",
        value: `http://127.0.0.1:${port}/microsoft/token`,
      },
      MICROSOFT_GRAPH_URL: { type: "plain_text", value: `http://127.0.0.1:${port}/graph` },
      GOOGLE_GMAIL_CLIENT_ID: { type: "plain_text", value: WEB_CLIENT_ID },
      GOOGLE_GMAIL_CLIENT_SECRET: { type: "plain_text", value: "web-secret" },
      NOTIFICATION_CREDENTIAL_SECRET: {
        type: "plain_text",
        value: "notification-test-encryption-key",
      },
      NOTIFICATION_GOOGLE_CLIENT_ID: { type: "plain_text", value: NOTIFICATION_CLIENT_ID },
      NOTIFICATION_GOOGLE_CLIENT_SECRET: { type: "plain_text", value: "notification-secret" },
      NOTIFICATION_GOOGLE_API_ORIGIN: { type: "plain_text", value: `http://127.0.0.1:${port}` },
      NOTIFICATION_MICROSOFT_CLIENT_ID: { type: "plain_text", value: NOTIFICATION_MS_CLIENT_ID },
      NOTIFICATION_MICROSOFT_CLIENT_SECRET: { type: "plain_text", value: "notification-ms-secret" },
      NOTIFICATION_IMAP_TEST_TARGET: { type: "plain_text", value: notificationImapTarget },
      APP_ORIGIN: { type: "plain_text", value: APP_ORIGIN },
      DRIVE_ORIGIN: { type: "plain_text", value: `http://127.0.0.1:${port}/drive` },
      ACCOUNTING_ORIGIN: { type: "plain_text", value: `http://127.0.0.1:${port}/accounting` },
      COOKIE_DOMAIN: { type: "plain_text", value: "" },
      TUNNEL_TEST_TARGET: { type: "plain_text", value: mailTarget },
      PUSH_AUDIENCE: { type: "plain_text", value: PUSH_AUDIENCE },
      PUSH_SERVICE_ACCOUNT: { type: "plain_text", value: PUSH_SERVICE_ACCOUNT },
      PUSH_TOPIC: { type: "plain_text", value: "projects/otterware/topics/gmail-push" },
      BETTER_AUTH_SECRET: {
        type: "plain_text",
        value: "test-secret-that-is-long-enough-for-better-auth",
      },
    },
    dev: {
      server: { hostname: "127.0.0.1", port: 0 },
      inspector: false,
      persist: persistDir,
      watch: false,
      logLevel: "none",
    },
  });
  base = (await worker.url).toString().replace(/\/$/, "");
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
  jwks?.close();
  mailServer?.close();
  notificationImapServer?.close();
  apnsMock?.close();
  fs.rmSync(persistDir, { recursive: true, force: true });
});

let nextSub = 1;

function idToken(email: string, opts: { sub?: string; aud?: string } = {}) {
  return new SignJWT({ email, email_verified: true, name: "Test User" })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer("https://accounts.google.com")
    .setAudience(opts.aud ?? CLIENT_ID)
    .setSubject(opts.sub ?? `sub-${nextSub++}`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(signingKey);
}

function call(method: string, route: string, token?: string, body?: unknown) {
  return fetch(`${base}${route}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function signInRequest(token: string) {
  return call("POST", "/v1/auth/sign-in/social", undefined, {
    provider: "google",
    idToken: { token },
  });
}

async function googleToken(form: URLSearchParams): Promise<[number, unknown]> {
  const clientId = form.get("client_id");
  const secret =
    clientId === NOTIFICATION_CLIENT_ID
      ? "notification-secret"
      : clientId === WEB_CLIENT_ID
        ? "web-secret"
        : null;
  if (!secret || form.get("client_secret") !== secret) {
    return [401, { error: "invalid_client" }];
  }
  const grant = form.get("grant_type");
  const email =
    grant === "authorization_code"
      ? form.get("code")?.replace(/^code:/, "")
      : form.get("refresh_token")?.replace(/^rt:/, "");
  if (!email || (grant === "refresh_token" && email.startsWith("revoked@"))) {
    return [400, { error: "invalid_grant" }];
  }
  if (email === "malformed@example.com")
    return [200, { access_token: "private", expires_in: "invalid" }];
  return [
    200,
    {
      access_token: `at:${email}:${Date.now()}`,
      expires_in: 3599,
      id_token: await idToken(email, { aud: clientId! }),
      ...(grant === "authorization_code" ? { refresh_token: `rt:${email}` } : {}),
      ...(clientId === NOTIFICATION_CLIENT_ID
        ? {
            scope:
              (grant === "refresh_token" ? notificationRefreshScopes.get(email) : undefined) ??
              "https://www.googleapis.com/auth/gmail.metadata openid email",
          }
        : {}),
    },
  ];
}

function msIdToken(email: string, claims: Record<string, unknown> = {}) {
  const tid = (claims.tid as string | undefined) ?? MS_TENANT;
  return new SignJWT({ tid, preferred_username: email, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(`https://login.microsoftonline.com/${tid}/v2.0`)
    .setAudience((claims.aud as string | undefined) ?? MS_DESKTOP_CLIENT_ID)
    .setSubject(`ms-sub-${nextSub++}`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(signingKey);
}

/** The scope each request to Microsoft's token endpoint asked for, in order. */
const microsoftScopes: string[] = [];

async function microsoftToken(form: URLSearchParams): Promise<[number, unknown]> {
  microsoftScopes.push(form.get("scope") ?? "");
  const notification = form.get("client_id") === NOTIFICATION_MS_CLIENT_ID;
  if (
    (!notification && form.get("client_id") !== MS_CLIENT_ID) ||
    form.get("client_secret") !== (notification ? "notification-ms-secret" : "ms-secret")
  ) {
    return [401, { error: "invalid_client" }];
  }
  if (!form.get("scope")?.includes("offline_access")) return [400, { error: "invalid_scope" }];
  const grant = form.get("grant_type");
  const [email, n] =
    grant === "authorization_code"
      ? [form.get("code")?.replace(/^mcode:/, ""), 0]
      : (form
          .get("refresh_token")
          ?.replace(/^mrt:/, "")
          .split(":")
          .map((part, i) => (i ? Number(part) : part)) ?? []);
  if (!email || (grant === "refresh_token" && String(email).startsWith("revoked@"))) {
    return [400, { error: "invalid_grant" }];
  }
  return [
    200,
    {
      access_token: `mat:${email}:${Date.now()}`,
      expires_in: 3599,
      refresh_token: `mrt:${email}:${Number(n) + 1}`,
      id_token: await msIdToken(String(email), { aud: MS_CLIENT_ID }),
      ...(notification ? { scope: "User.Read Mail.ReadBasic" } : {}),
    },
  ];
}

async function signIn(email: string, sub?: string) {
  const response = await signInRequest(await idToken(email, { sub }));
  expect(response.status).toBe(200);
  const token = response.headers.get("set-auth-token");
  expect(token).toBeTruthy();
  const { user } = readUser(await response.json());
  return { token: token!, user };
}

async function link(token: string, email: string, profile: Record<string, unknown> = {}) {
  return call("PUT", `/v1/accounts/${encodeURIComponent(email)}`, token, {
    idToken: await idToken(email),
    ...profile,
  });
}

let preferenceWrites = 0;
/** Sets one of the account's preferences, as a device does: a mutation of its store. */
async function setPreference(token: string, name: string, value: unknown) {
  const response = await call("POST", "/v1/agent-sync", token, {
    client: "preferences",
    since: 0,
    mutations: [{ id: ++preferenceWrites, mutation: { op: "pref.set", name, value } }],
  } satisfies AgentSyncRequest);
  expect(response.status).toBe(200);
}

async function connectNotificationMailbox(
  token: string,
  email: string,
  provider: "gmail" | "outlook" = "gmail",
) {
  const response = await call("POST", "/v1/notification-connections/authorize", token, {
    email,
    returnTo: "desktop",
  });
  expect(response.status).toBe(200);
  const { url } = readUrl(await response.json());
  const state = new URL(url).searchParams.get("state")!;
  const result = await fetch(
    `${base}${new URL(new URL(url).searchParams.get("redirect_uri")!).pathname}?state=${encodeURIComponent(state)}&code=${encodeURIComponent((provider === "gmail" ? "code:" : "mcode:") + email)}`,
  );
  const status = readConnections(
    await (await call("GET", "/v1/notification-connections", token)).json(),
  );
  expect(status.connections.find((c) => c.email === email)?.status).toBe("ready");
  expect(await result.text()).toContain("Background notifications connected");
}

/** The profile `/v1/accounts` keeps for builds from before mailbox records: empty for new ones. */
const frozen = {
  name: null,
  picture: null,
  displayName: null,
  color: null,
  customPicture: null,
  aliasPictures: null,
};

async function listAccounts(token: string, query = "?providers=gmail,imap") {
  const response = await call("GET", `/v1/accounts${query}`, token);
  expect(response.status).toBe(200);
  return readAccounts(await response.json()).accounts;
}

async function push(notification: unknown, opts: { email?: string; aud?: string } = {}) {
  const token = await new SignJWT({
    email: opts.email ?? PUSH_SERVICE_ACCOUNT,
    email_verified: true,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer("https://accounts.google.com")
    .setAudience(opts.aud ?? PUSH_AUDIENCE)
    .setSubject("pubsub")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(signingKey);
  return call("POST", "/push/gmail", token, {
    message: { data: btoa(JSON.stringify(notification)), messageId: "1" },
    subscription: "projects/test/subscriptions/test",
  });
}

async function connect(token: string) {
  const socket = new WebSocket(`${base.replace(/^http/, "ws")}/v1/events`, {
    headers: { authorization: `Bearer ${token}` },
  } as unknown as string[]);
  const events: (ReturnType<typeof readEvent> | string)[] = [];
  const closed = new Promise<number>((resolve) =>
    socket.addEventListener("close", (e) => resolve(e.code)),
  );
  socket.addEventListener("message", (e) => {
    const text = String(e.data);
    events.push(text === "pong" ? text : readEvent(JSON.parse(text)));
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("WebSocket failed")));
  });
  return { socket, events, closed };
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

describe("sign-in", () => {
  it("signs in with a Google ID token and reports who is signed in", async () => {
    const { token, user } = await signIn("Owner@Example.com", "owner-sub");
    expect(user).toMatchObject({ email: "owner@example.com", name: "Test User" });

    const me = readMe(await (await call("GET", "/v1/me", token)).json());
    expect(me.user).toMatchObject({ id: user.id, email: "owner@example.com", name: "Test User" });
    expect(me.pushTopic).toBe("projects/otterware/topics/gmail-push");
    expect(me.outlook).toBe(true);
  });

  it("signing in again (another Mac) is the same user, with its own session", async () => {
    const a = await signIn("same@example.com", "same-sub");
    const b = await signIn("same@example.com", "same-sub");
    expect(a.token).not.toBe(b.token);
    expect(a.user.id).toBe(b.user.id);
    await link(a.token, "shared-view@example.com");
    expect((await listAccounts(b.token)).map((x) => x.email)).toEqual(["shared-view@example.com"]);
  });

  it("accepts ID tokens from the iPhone app's client, to sign in and to link", async () => {
    const response = await signInRequest(
      await idToken("iphone@example.com", { aud: IOS_CLIENT_ID }),
    );
    expect(response.status).toBe(200);
    const token = response.headers.get("set-auth-token")!;
    const linked = await call("PUT", "/v1/accounts/iphone%40example.com", token, {
      idToken: await idToken("iphone@example.com", { aud: IOS_CLIENT_ID }),
    });
    expect(linked.status).toBe(204);
    const store = await signInRequest(
      await idToken("iphone@example.com", { aud: IOS_STORE_CLIENT_ID }),
    );
    expect(store.status).toBe(200);
  });

  it("rejects ID tokens for another OAuth client, and garbage", async () => {
    const other = await signInRequest(await idToken("x@example.com", { aud: "someone-else" }));
    expect(other.ok).toBe(false);
    expect((await signInRequest("nope")).ok).toBe(false);
  });

  it("needs a session for everything else", async () => {
    expect((await call("GET", "/v1/me")).status).toBe(401);
    expect((await call("GET", "/v1/accounts", "forged")).status).toBe(401);
  });

  it("has no demo sign-ins without DEV_DEMO (only `pnpm dev:demo` sets it)", async () => {
    const session = await call("POST", "/v1/dev/session", undefined, { email: "x@example.com" });
    expect(session.status).toBe(404);
    expect(session.headers.get("set-cookie")).toBeNull();
    const { token } = await signIn("demo-check@example.com", "demo-check-sub");
    expect((await call("POST", "/v1/dev/gmail", token, { refreshToken: "x" })).status).toBe(404);
  });
});

describe("devices", () => {
  it("supports browser sign-out in standalone development without ending a different device", async () => {
    const response = await signInRequest(
      await idToken("browser-logout@example.com", { sub: "browser-logout" }),
    );
    const token = response.headers.get("set-auth-token")!;
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const other = await signIn("browser-logout@example.com", "browser-logout");
    const logout = (origin: string) =>
      fetch(`${base}/v1/auth/browser-sign-out/start`, {
        method: "POST",
        headers: { origin, cookie, authorization: `Bearer ${other.token}` },
        redirect: "manual",
      });
    expect((await logout("https://evil.example")).status).toBe(403);
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
    const signedOut = await logout(APP_ORIGIN);
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get("location")).toBe(APP_ORIGIN);
    expect((await call("GET", "/v1/me", token)).status).toBe(401);
    expect((await call("GET", "/v1/me", other.token)).status).toBe(200);
  });
  it("lists each signed-in device", async () => {
    const mac1 = await signIn("devices@example.com", "devices-sub");
    await signIn("devices@example.com", "devices-sub");
    const sessions = readSessions(
      await (await call("GET", "/v1/auth/list-sessions", mac1.token)).json(),
    );
    expect(sessions).toHaveLength(2);
  });

  // The close frame goes out at once; the runtime drops the TCP connection
  // (when Node's WebSocket reports `close`) about 10s later. These tests use
  // separate accounts, so their waits can overlap.
  it.concurrent(
    "signing out ends the session and closes its sockets",
    { timeout: 20_000 },
    async () => {
      const { token } = await signIn("leaving@example.com");
      const device = await connect(token);
      expect((await call("POST", "/v1/auth/sign-out", token, {})).status).toBe(200);
      expect((await call("GET", "/v1/me", token)).status).toBe(401);
      expect(await device.closed).toBe(4001);
    },
  );

  it.concurrent("signing another device out closes its sockets", { timeout: 20_000 }, async () => {
    const here = await signIn("revoker@example.com", "revoker-sub");
    const there = await signIn("revoker@example.com", "revoker-sub");
    const device = await connect(there.token);
    const sessions = readSessions(
      await (await call("GET", "/v1/auth/list-sessions", here.token)).json(),
    );
    const other = sessions.find((s) => s.token !== here.token.split(".")[0])!;
    const revoke = await call("POST", "/v1/auth/revoke-session", here.token, {
      token: other.token,
    });
    expect(revoke.status).toBe(200);
    expect((await call("GET", "/v1/me", there.token)).status).toBe(401);
    expect((await call("GET", "/v1/me", here.token)).status).toBe(200);
    expect(await device.closed).toBe(4001);
  });

  it.concurrent(
    "deleting the account removes its linked accounts and signs every device out",
    { timeout: 20_000 },
    async () => {
      const mac1 = await signIn("deleting@example.com", "deleting-sub");
      const mac2 = await signIn("deleting@example.com", "deleting-sub");
      await link(mac1.token, "gone-mailbox@example.com");
      const device = await connect(mac2.token);
      expect((await call("POST", "/v1/auth/delete-user", mac1.token, {})).status).toBe(200);
      expect((await call("GET", "/v1/me", mac2.token)).status).toBe(401);
      expect(await device.closed).toBe(4001);

      const again = await signIn("deleting@example.com", "deleting-sub");
      expect(await listAccounts(again.token)).toEqual([]);
    },
  );
});

describe("linked accounts", () => {
  it("links accounts with proof and lists them in order, with old builds' profiles", async () => {
    const { token } = await signIn("me@example.com");
    // Builds from before mailbox records send a profile with the link, and read it back.
    expect((await link(token, "Work@Example.com", { name: "Work", color: "#f00" })).status).toBe(
      204,
    );
    expect((await link(token, "home@example.com")).status).toBe(204);
    const gmail = { provider: "gmail", imap: null, ...frozen };
    expect(await listAccounts(token)).toEqual([
      { email: "work@example.com", ...gmail, name: "Work", color: "#f00" },
      { email: "home@example.com", ...gmail },
    ]);
  });

  it("refuses to link without proof, or with proof for another address", async () => {
    const { token } = await signIn("me2@example.com");
    const noProof = await call("PUT", "/v1/accounts/victim%40example.com", token, {});
    expect(noProof.status).toBe(403);
    const wrongProof = await call("PUT", "/v1/accounts/victim%40example.com", token, {
      idToken: await idToken("attacker@example.com"),
    });
    expect(wrongProof.status).toBe(403);
    expect(await listAccounts(token)).toEqual([]);
  });

  it("unlinks accounts", async () => {
    const { token } = await signIn("me3@example.com");
    await link(token, "gone@example.com");
    expect((await call("DELETE", "/v1/accounts/gone%40example.com", token)).status).toBe(204);
    expect((await call("DELETE", "/v1/accounts/gone%40example.com", token)).status).toBe(204);
    expect(await listAccounts(token)).toEqual([]);
  });

  it("rejects addresses that aren't one", async () => {
    const { token } = await signIn("me4@example.com");
    expect((await call("PUT", "/v1/accounts/not-an-address", token, {})).status).toBe(400);
  });

  it("tells every device when the accounts change", async () => {
    const { token } = await signIn("multi@example.com", "multi-sub");
    const other = await signIn("multi@example.com", "multi-sub");
    const device = await connect(other.token);
    await link(token, "new@example.com");
    await until(() => device.events.length > 0, "the accounts event");
    expect(device.events).toEqual([{ type: "accounts" }]);
    device.socket.close();
  });
});

describe("IMAP mailboxes", () => {
  const settings = {
    username: "me@fastmail.test",
    imap: { host: "imap.fastmail.test", port: 993, security: "tls" },
    smtp: { host: "smtp.fastmail.test", port: 587, security: "starttls" },
  };
  const put = (token: string, email: string, body: unknown) =>
    call("PUT", `/v1/accounts/${encodeURIComponent(email)}`, token, body);

  it("keeps other mailboxes visible alongside an unfamiliar IMAP security setting", async () => {
    const { token, user } = await signIn("mixed-imap@example.com");
    await link(token, "visible@example.com");
    const imap = { ...settings, imap: { ...settings.imap, security: "ssl" } };
    d1(
      `INSERT INTO linked_accounts (user_id,email,provider,imap,linked_at) VALUES ('${user.id}','older@example.com','imap','${JSON.stringify(imap)}',0)`,
    );
    const response = await call("GET", "/v1/accounts?providers=gmail,imap", token);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      accounts: expect.arrayContaining([expect.objectContaining({ email: "visible@example.com" })]),
    });
  });

  it("links with settings and no ID token, and updates them", async () => {
    const { token } = await signIn("imap-owner@example.com");
    expect(
      (await put(token, "me@fastmail.test", { provider: "imap", imap: settings })).status,
    ).toBe(204);
    const moved = {
      ...settings,
      future: true,
      imap: { ...settings.imap, host: "mail.fastmail.test", futureOption: 1 },
    };
    expect((await put(token, "me@fastmail.test", { provider: "imap", imap: moved })).status).toBe(
      204,
    );
    expect(await listAccounts(token)).toEqual([
      { email: "me@fastmail.test", provider: "imap", imap: moved, ...frozen },
    ]);
  });

  it("refuses missing or invalid settings, and settings on a Gmail account", async () => {
    const { token } = await signIn("imap-invalid@example.com");
    const server = settings.imap;
    for (const imap of [
      undefined,
      { ...settings, username: "" },
      { ...settings, imap: { ...server, host: " " } },
      { ...settings, imap: { ...server, port: 0 } },
      { ...settings, imap: { ...server, port: 70000 } },
      { ...settings, imap: { ...server, security: "ssl" } },
      { username: "x", imap: server },
    ]) {
      expect((await put(token, "bad@fastmail.test", { provider: "imap", imap })).status).toBe(400);
    }
    const gmail = await put(token, "g@example.com", {
      idToken: await idToken("g@example.com"),
      imap: settings,
    });
    expect(gmail.status).toBe(400);
    expect(await listAccounts(token)).toEqual([]);
  });

  it("doesn't switch a mailbox between Gmail and IMAP without unlinking it", async () => {
    const { token } = await signIn("imap-switch@example.com");
    await link(token, "both@gmail.test");
    expect((await put(token, "both@gmail.test", { provider: "imap", imap: settings })).status).toBe(
      409,
    );
    await put(token, "imap-only@fastmail.test", { provider: "imap", imap: settings });
    const relink = await put(token, "imap-only@fastmail.test", {
      provider: "gmail",
      idToken: await idToken("imap-only@fastmail.test"),
    });
    expect(relink.status).toBe(409);
    expect((await listAccounts(token)).map((a) => a.provider)).toEqual(["gmail", "imap"]);

    await call("DELETE", "/v1/accounts/both%40gmail.test", token);
    expect((await put(token, "both@gmail.test", { provider: "imap", imap: settings })).status).toBe(
      204,
    );
  });

  it("tells every device when an IMAP mailbox is linked", async () => {
    const { token } = await signIn("imap-multi@example.com", "imap-multi-sub");
    const other = await signIn("imap-multi@example.com", "imap-multi-sub");
    const device = await connect(other.token);
    await put(token, "live@fastmail.test", { provider: "imap", imap: settings });
    await until(() => device.events.length > 0, "the accounts event");
    expect(device.events).toEqual([{ type: "accounts" }]);
    device.socket.close();
  });

  it("shows IMAP mailboxes only to builds that ask, and only they unlink them", async () => {
    const { token } = await signIn("imap-old-build@example.com");
    await link(token, "old@gmail.test");
    await put(token, "new@fastmail.test", { provider: "imap", imap: settings });
    expect((await listAccounts(token, "")).map((a) => a.email)).toEqual(["old@gmail.test"]);
    expect((await listAccounts(token, "?providers=gmail")).length).toBe(1);
    expect((await listAccounts(token, "?providers=imap,outlook")).map((a) => a.email)).toEqual([
      "new@fastmail.test",
    ]);

    expect((await call("DELETE", "/v1/accounts/new%40fastmail.test", token)).status).toBe(204);
    expect((await listAccounts(token)).length).toBe(2);
    const route = "/v1/accounts/new%40fastmail.test?providers=gmail,imap";
    expect((await call("DELETE", route, token)).status).toBe(204);
    expect((await listAccounts(token)).map((a) => a.email)).toEqual(["old@gmail.test"]);
  });

  it("gets no Gmail pushes for an address linked over IMAP", async () => {
    const { token } = await signIn("imap-eavesdropper@example.com");
    await put(token, "victim@gmail.test", {
      provider: "imap",
      imap: { ...settings, username: "victim@gmail.test" },
    });
    const device = await connect(token);
    expect((await push({ emailAddress: "victim@gmail.test", historyId: "7" })).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(device.events).toEqual([]);
    device.socket.close();
  });
});

describe("Outlook mailboxes", () => {
  const put = (token: string, email: string, body: unknown) =>
    call("PUT", `/v1/accounts/${encodeURIComponent(email)}`, token, body);
  const linkOutlook = async (token: string, email: string) =>
    put(token, email, { provider: "outlook", idToken: await msIdToken(email) });
  const watch = (token: string, email: string) =>
    call("POST", "/v1/outlook/watch", token, { email });
  const notify = (email: string, clientState: string) =>
    call("POST", `/push/outlook/${encodeURIComponent(email)}`, undefined, {
      value: [{ subscriptionId: "s1", changeType: "created", clientState, resource: "x" }],
    });

  it("links with a Microsoft ID token that proves the address", async () => {
    const { token } = await signIn("outlook-owner@example.com");
    expect((await linkOutlook(token, "Me@Contoso.test")).status).toBe(204);
    const personal = await msIdToken("+15555550100", {
      tid: MICROSOFT_CONSUMER_TENANT,
      email: "me@outlook.test",
    });
    expect(
      (await put(token, "me@outlook.test", { provider: "outlook", idToken: personal })).status,
    ).toBe(204);
    const verified = await msIdToken("upn@contoso.test", {
      email: "alias@contoso.test",
      xms_edov: true,
    });
    expect(
      (await put(token, "alias@contoso.test", { provider: "outlook", idToken: verified })).status,
    ).toBe(204);
    expect(await listAccounts(token, "?providers=gmail,imap,outlook")).toEqual(
      ["me@contoso.test", "me@outlook.test", "alias@contoso.test"].map((email) => ({
        email,
        provider: "outlook",
        imap: null,
        ...frozen,
      })),
    );
    expect(await listAccounts(token)).toEqual([]);
    expect(await listAccounts(token, "")).toEqual([]);
  });

  it("refuses to link without proof of the address", async () => {
    const { token } = await signIn("outlook-liar@example.com");
    const body = (idToken?: string) => ({ provider: "outlook", ...(idToken ? { idToken } : {}) });
    expect((await put(token, "v@contoso.test", body())).status).toBe(403);
    expect(
      (await put(token, "v@contoso.test", body(await msIdToken("me@contoso.test")))).status,
    ).toBe(403);
    const unverified = await msIdToken("me@evil.test", { email: "v@contoso.test" });
    expect((await put(token, "v@contoso.test", body(unverified))).status).toBe(403);
    expect((await put(token, "v@contoso.test", body(await idToken("v@contoso.test")))).status).toBe(
      401,
    );
    const otherApp = await msIdToken("v@contoso.test", { aud: "someone-else" });
    expect((await put(token, "v@contoso.test", body(otherApp))).status).toBe(401);
    const forged = await new SignJWT({ tid: MS_TENANT, preferred_username: "v@contoso.test" })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer("https://login.microsoftonline.com/common/v2.0")
      .setAudience(MS_DESKTOP_CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(signingKey);
    expect((await put(token, "v@contoso.test", body(forged))).status).toBe(401);
    expect(await listAccounts(token, "?providers=gmail,imap,outlook")).toEqual([]);
  });

  it("takes no IMAP settings, and doesn't switch providers without unlinking", async () => {
    const { token } = await signIn("outlook-switch@example.com");
    const imap = {
      username: "x",
      imap: { host: "outlook.office365.com", port: 993, security: "tls" },
      smtp: { host: "smtp.office365.com", port: 587, security: "starttls" },
    };
    const withImap = { provider: "outlook", idToken: await msIdToken("s@contoso.test"), imap };
    expect((await put(token, "s@contoso.test", withImap)).status).toBe(400);
    await link(token, "g@contoso.test");
    expect((await linkOutlook(token, "g@contoso.test")).status).toBe(409);
    await linkOutlook(token, "o@contoso.test");
    expect((await link(token, "o@contoso.test")).status).toBe(204);
    expect((await put(token, "o@contoso.test", { provider: "gmail" })).status).toBe(409);
    expect((await put(token, "o@contoso.test", { provider: "imap", imap })).status).toBe(409);

    expect((await call("DELETE", "/v1/accounts/o%40contoso.test", token)).status).toBe(204);
    expect((await listAccounts(token, "?providers=outlook")).length).toBe(1);
    await call("DELETE", "/v1/accounts/o%40contoso.test?providers=gmail,imap,outlook", token);
    expect(await listAccounts(token, "?providers=outlook")).toEqual([]);
  });

  it("tells a device where Graph should notify, only for its Outlook mailboxes", async () => {
    const { token } = await signIn("outlook-watcher@example.com");
    await link(token, "gmail@contoso.test");
    await linkOutlook(token, "watched@contoso.test");
    expect((await watch(token, "nobody@contoso.test")).status).toBe(404);
    expect((await watch(token, "gmail@contoso.test")).status).toBe(404);
    expect(
      (await call("POST", "/v1/outlook/watch", undefined, { email: "watched@contoso.test" }))
        .status,
    ).toBe(401);

    const response = await watch(token, "Watched@Contoso.test");
    expect(response.status).toBe(200);
    const { notificationUrl, clientState } = readOutlookWatch(await response.json());
    expect(notificationUrl).toMatch(/\/push\/outlook\/watched%40contoso\.test$/);
    expect(clientState.length).toBeLessThanOrEqual(128);
    const again = readOutlookWatch(await (await watch(token, "watched@contoso.test")).json());
    expect(again.clientState).toBe(clientState);
    await linkOutlook(token, "other@contoso.test");
    const other = readOutlookWatch(await (await watch(token, "other@contoso.test")).json());
    expect(other.clientState).not.toBe(clientState);
  });

  it("answers Graph's validation of a new subscription with its token", async () => {
    const response = await fetch(
      `${base}/push/outlook/a%40contoso.test?validationToken=Validation%3A%20Testing+client`,
      { method: "POST", headers: { "content-type": "text/plain" } },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await response.text()).toBe("Validation: Testing client");
  });

  it("passes notifications with the mailbox's clientState on to whoever linked it as Outlook", async () => {
    const alice = await signIn("outlook-alice@example.com");
    const bob = await signIn("outlook-bob@example.com");
    const mallory = await signIn("outlook-mallory@example.com");
    await linkOutlook(alice.token, "team@contoso.test");
    await linkOutlook(bob.token, "team@contoso.test");
    await linkOutlook(mallory.token, "mallory@contoso.test");
    await put(mallory.token, "team@contoso.test", {
      provider: "imap",
      imap: {
        username: "team@contoso.test",
        imap: { host: "outlook.office365.com", port: 993, security: "tls" },
        smtp: { host: "smtp.office365.com", port: 587, security: "starttls" },
      },
    });
    const devices = await Promise.all([alice, bob, mallory].map((u) => connect(u.token)));
    const { clientState } = readOutlookWatch(
      await (await watch(alice.token, "team@contoso.test")).json(),
    );
    const { clientState: mallorys } = readOutlookWatch(
      await (await watch(mallory.token, "mallory@contoso.test")).json(),
    );

    expect((await notify("team@contoso.test", "forged")).status).toBe(202);
    expect((await notify("team@contoso.test", mallorys)).status).toBe(202);
    expect(
      (await call("POST", "/push/outlook/team%40contoso.test", undefined, { value: [{}] })).status,
    ).toBe(202);
    expect((await call("POST", "/push/outlook/team%40contoso.test")).status).toBe(202);
    expect((await call("POST", "/push/outlook/not-an-address", undefined, {})).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(devices.map((d) => d.events)).toEqual([[], [], []]);

    expect((await notify("Team@Contoso.test", clientState)).status).toBe(202);
    const event = { type: "mail", email: "team@contoso.test", historyId: "" };
    await until(
      () => devices[0]!.events.length > 0 && devices[1]!.events.length > 0,
      "the mail events",
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(devices.map((d) => d.events)).toEqual([[event], [event], []]);
    for (const device of devices) device.socket.close();
  });
});

describe("calendar push", () => {
  const watch = (token: string, email: string) =>
    call("POST", "/v1/calendar/watch", token, { email });
  const tokenOf = async (token: string, email: string) =>
    readCalendarWatch(await (await watch(token, email)).json()).token;
  const fromGoogle = (email: string, channelToken: string, state = "exists") =>
    fetch(`${base}/push/calendar/${encodeURIComponent(email)}`, {
      method: "POST",
      headers: {
        "X-Goog-Channel-ID": "c1",
        "X-Goog-Channel-Token": channelToken,
        "X-Goog-Resource-State": state,
      },
    });
  const fromGraph = (email: string, clientState: string) =>
    call("POST", `/push/calendar/${encodeURIComponent(email)}`, undefined, {
      value: [{ subscriptionId: "s1", changeType: "updated", clientState, resource: "x" }],
    });

  it("tells a device where to send its Gmail and Outlook calendars' changes", async () => {
    const { token } = await signIn("calendar-watcher@example.com");
    await link(token, "me@gmail.test");
    await call("PUT", "/v1/accounts/me%40contoso.test", token, {
      provider: "outlook",
      idToken: await msIdToken("me@contoso.test"),
    });
    expect((await watch(token, "nobody@gmail.test")).status).toBe(404);
    expect(
      (await call("POST", "/v1/calendar/watch", undefined, { email: "me@gmail.test" })).status,
    ).toBe(401);
    const response = await watch(token, "Me@Gmail.test");
    expect(response.status).toBe(200);
    const google = readCalendarWatch(await response.json());
    expect(google.notificationUrl).toMatch(/\/push\/calendar\/me%40gmail\.test$/);
    expect(google.token.length).toBeLessThanOrEqual(128);
    expect(await tokenOf(token, "me@contoso.test")).not.toBe(google.token);
  });

  it("answers Graph's validation of a new subscription", async () => {
    const response = await fetch(`${base}/push/calendar/a%40contoso.test?validationToken=abc`, {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("abc");
  });

  it("passes genuine changes on to whoever linked the mailbox", async () => {
    const alice = await signIn("calendar-alice@example.com");
    const mallory = await signIn("calendar-mallory@example.com");
    await link(alice.token, "shared@gmail.test");
    await link(mallory.token, "mallory@gmail.test");
    await call("PUT", "/v1/accounts/work%40contoso.test", alice.token, {
      provider: "outlook",
      idToken: await msIdToken("work@contoso.test"),
    });
    const devices = await Promise.all([alice, mallory].map((u) => connect(u.token)));
    const shared = await tokenOf(alice.token, "shared@gmail.test");
    const work = await tokenOf(alice.token, "work@contoso.test");
    const mallorys = await tokenOf(mallory.token, "mallory@gmail.test");

    expect((await fromGoogle("shared@gmail.test", mallorys)).status).toBe(200);
    expect((await fromGoogle("shared@gmail.test", "forged")).status).toBe(200);
    expect((await fromGoogle("shared@gmail.test", shared, "sync")).status).toBe(200);
    expect((await fromGraph("work@contoso.test", shared)).status).toBe(202);
    expect((await fromGraph("shared@gmail.test", shared)).status).toBe(202);
    expect((await fromGoogle("work@contoso.test", work)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(devices.map((d) => d.events)).toEqual([[], []]);

    expect((await fromGoogle("shared@gmail.test", shared)).status).toBe(200);
    expect((await fromGraph("Work@Contoso.test", work)).status).toBe(202);
    await until(() => devices[0]!.events.length >= 2, "the calendar events");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(devices.map((d) => d.events)).toEqual([
      [
        { type: "calendar", email: "shared@gmail.test" },
        { type: "calendar", email: "work@contoso.test" },
      ],
      [],
    ]);
    for (const device of devices) device.socket.close();
  });
});

function d1(command: string) {
  return execFileSync(
    wrangler,
    [
      "d1",
      "execute",
      "otter-mail-relay",
      "--local",
      "--persist-to",
      persistDir,
      "--json",
      "--command",
      command,
    ],
    { cwd: root, encoding: "utf8", env: { ...process.env, CI: "1" } },
  );
}

describe("Otter Drive", () => {
  it("gives a Drive session for the Otter session, checked with Drive", async () => {
    const { token, user } = await signIn("drive@example.com");
    const response = await call("POST", "/v1/drive/session", token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      token: `drive:${user.id}`,
      expiresAt: 4_102_444_800_000,
    });
  });

  it("refuses without an Otter session", async () => {
    expect((await call("POST", "/v1/drive/session")).status).toBe(401);
  });

  it("keeps the Otter session when Drive refuses it", async () => {
    const { token } = await signIn("drive-refused@example.com");
    expect((await call("POST", "/v1/drive/session", token)).status).toBe(502);
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
  });
});

describe("Otter Accounting", () => {
  it("gives an Accounting session for the Otter session, checked with Accounting", async () => {
    const { token, user } = await signIn("accounting@example.com");
    const response = await call("POST", "/v1/accounting/session", token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      token: `accounting:${user.id}`,
      expiresAt: 4_102_444_800_000,
    });
  });

  it("refuses without an Otter session", async () => {
    expect((await call("POST", "/v1/accounting/session")).status).toBe(401);
  });
});

describe("agent sync", () => {
  let next = 0;
  async function sync(
    token: string,
    mutations: AgentMutation[] = [],
    {
      client = "device-a",
      since = 0,
      ids,
    }: { client?: string; since?: number; ids?: number[] } = {},
  ) {
    const response = await call("POST", "/v1/agent-sync", token, {
      client,
      since,
      mutations: mutations.map((mutation, i) => ({ id: ids?.[i] ?? ++next, mutation })),
    } satisfies AgentSyncRequest);
    expect(response.status).toBe(200);
    return readSync(await response.json());
  }
  /** Every entry as a device that read them all would have them. */
  async function entries(token: string) {
    const all: Record<string, unknown> = {};
    let since = 0;
    for (;;) {
      const page = await sync(token, [], { client: "reader", since });
      for (const { key, value } of page.changes) all[key] = value;
      since = page.version;
      if (!page.more) return all;
    }
  }
  const chat: Omit<Chat, "turns"> = {
    id: "c_1",
    title: "Plan the offsite",
    provider: "hermes-1",
    sessionId: "6f1c2a52-6a5b-4a62-9a8c-3d0e5f0c7b11",
    sessionOwned: true,
    lastResponseId: null,
    device: null,
    createdAt: 1_000,
    updatedAt: 2_000,
    pinnedAt: 3_000,
    tabs: [
      {
        id: "thread:me@example.com:t1",
        title: "Venues",
        ref: { kind: "thread", accountId: "me@example.com", id: "t1" },
        addedAt: 1_500,
      },
    ],
  };
  const agent: AgentMutation = {
    op: "agent.set",
    id: "hermes-1",
    kind: "hermes",
    name: "Brokk",
    settings: { baseUrl: "https://brokk.example", enabled: true },
    addedAt: 1,
  };

  it(
    "edits one turn in a full chat without rewriting its neighbors or reviving a removal",
    { timeout: 20000 },
    async () => {
      const { token } = await signIn("full-chat@example.com");
      const turns = Array.from({ length: 5000 }, (_, i) => ({
        id: `t-${i}`,
        role: "user" as const,
        text: "before",
      }));
      const order = turns.map((turn) => turn.id);
      await sync(token, [
        { op: "chat.set", chat },
        { op: "turns", chat: chat.id, put: turns, order },
      ]);
      const removed = await sync(
        token,
        [{ op: "turns", chat: chat.id, put: [], order, removed: ["t-4999"] }],
        { since: 5001 },
      );
      expect(removed.changes).toEqual([{ key: "turn/c_1/t-4999", value: null }]);
      const edit = { ...turns[2000]!, text: "after" };
      const changed = await sync(token, [{ op: "turns", chat: chat.id, put: [edit], order }], {
        since: removed.version,
      });
      expect(changed.changes).toEqual([
        { key: "turn/c_1/t-2000", value: { position: 2000, turn: edit } },
      ]);
    },
  );

  it("keeps every turn of a chat, whole, and lets a deleted chat go for good", async () => {
    const { token } = await signIn("agent-sync-chats@example.com");
    const turns = Array.from({ length: 120 }, (_, i) => ({
      id: `t-${i}`,
      role: i % 2 ? ("assistant" as const) : ("user" as const),
      text: "",
      items: [
        {
          kind: "step" as const,
          step: { kind: "command" as const, title: "ls" },
          output: "x".repeat(10_000),
        },
      ],
    }));
    await sync(token, [
      { op: "chat.set", chat },
      { op: "turns", chat: "c_1", put: turns, order: turns.map((t) => t.id) },
    ]);
    const all = await entries(token);
    expect(all["chat/c_1"]).toEqual(chat);
    expect(all["turn/c_1/t-119"]).toEqual({ position: 119, turn: turns[119] });
    expect(Object.keys(all).filter((k) => k.startsWith("turn/c_1/"))).toHaveLength(120);

    // A field changed on one device leaves the rest as they were.
    await sync(token, [{ op: "chat.set", chat: { id: "c_1", title: "Offsite" } }]);
    expect((await entries(token))["chat/c_1"]).toEqual({ ...chat, title: "Offsite" });

    await sync(token, [{ op: "chat.delete", id: "c_1" }]);
    await sync(token, [
      { op: "chat.set", chat: { ...chat, updatedAt: 9_000 } },
      { op: "turns", chat: "c_1", put: [turns[0]!], order: ["t-0"] },
    ]);
    const after = await entries(token);
    expect(after["chat/c_1"]).toBeNull();
    expect(Object.keys(after).filter((k) => k.startsWith("turn/"))).toEqual([]);
  });

  it("keeps the turns two devices write at once, in order", async () => {
    const { token } = await signIn("agent-sync-order@example.com");
    const turn = (id: string) => ({ id, role: "user" as const, text: id });
    await sync(token, [
      { op: "chat.set", chat },
      { op: "turns", chat: "c_1", put: [turn("a"), turn("b")], order: ["a", "b"] },
    ]);
    await sync(token, [{ op: "turns", chat: "c_1", put: [turn("c")], order: ["a", "b", "c"] }], {
      client: "phone",
    });
    await sync(token, [{ op: "turns", chat: "c_1", put: [turn("d")], order: ["a", "b", "d"] }]);
    const all = await entries(token);
    const order = Object.entries(all)
      .filter(([key]) => key.startsWith("turn/c_1/"))
      .sort(
        ([, a], [, b]) =>
          (a as { position: number }).position - (b as { position: number }).position,
      )
      .map(([key]) => key.split("/").at(-1));
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("imports once when two devices first sync together", async () => {
    const { token, user } = await signIn("account-import-race@example.com");
    d1(
      `INSERT INTO preferences (user_id,data,updated_at) VALUES ('${user.id}', '{"ui":{"otter:theme:dark":"ocean"}}',0)`,
    );
    const pages = await Promise.all(["a", "b"].map((client) => sync(token, [], { client })));
    for (const page of pages) {
      expect(page.version).toBe(1);
      expect(page.changes).toEqual([{ key: "pref/otter:theme:dark", value: "ocean" }]);
    }
  });

  it("commits whole batches and their cursors when devices sync together", async () => {
    const { token } = await signIn("sync-commit-race@example.com");
    const write = (client: string) =>
      sync(
        token,
        [
          { op: "pref.set", name: "otter:theme:dark", value: client },
          { op: "pref.set", name: "otter:contrast", value: client },
        ],
        { client, ids: [1, 2] },
      );
    const pages = await Promise.all([write("a"), write("b"), write("a")]);
    for (const page of pages) {
      expect(page.lastMutationId).toBe(2);
      expect([2, 4]).toContain(page.version);
      expect(page.changes).toHaveLength(2);
      expect(page.changes[0].value).toBe(page.changes[1].value);
    }
    expect((await sync(token)).version).toBe(4);
  });

  it("applies each mutation once, and answers what changed since", async () => {
    const { token } = await signIn("agent-sync-once@example.com");
    const first = await sync(token, [agent], { ids: [1] });
    expect(first.lastMutationId).toBe(1);
    const again = await sync(
      token,
      [agent, { op: "agent.set", id: "hermes-1", kind: "hermes", name: "Brokk II" }],
      { ids: [1, 2], since: first.version },
    );
    expect(again.lastMutationId).toBe(2);
    expect(again.changes).toEqual(
      [{ key: "agent/hermes-1", value: { ...agent, op: undefined, name: "Brokk II" } }].map(
        ({ key, value }) => ({ key, value: JSON.parse(JSON.stringify(value)) }),
      ),
    );
    expect((await sync(token, [], { since: again.version })).changes).toEqual([]);
  });

  it("seals agents' secrets, gives them to the account's devices, and forgets them with the agent", async () => {
    const { token } = await signIn("agent-sync-secrets@example.com");
    await sync(token, [
      agent,
      { op: "agent.device", id: "hermes-1", device: "mac-1", settings: { binaryPath: "/bin/x" } },
      { op: "secret.set", agent: "hermes-1", name: "key", value: "sk-very-secret" },
      { op: "select", id: "hermes-1" },
      // Not for an agent the account doesn't have.
      { op: "secret.set", agent: "nobody", name: "key", value: "sk-stray" },
    ]);
    const all = await entries(token);
    expect(all["secret/hermes-1/key"]).toBe("sk-very-secret");
    expect(all["agent-device/hermes-1/mac-1"]).toEqual({ binaryPath: "/bin/x" });
    expect(all["selected"]).toBe("hermes-1");
    expect(all).not.toHaveProperty("secret/nobody/key");
    // Sealed in storage: no file the relay keeps has it.
    expect(spawnSync("grep", ["-rl", "sk-very-secret", persistDir]).status).toBe(1);

    await sync(token, [{ op: "agent.remove", id: "hermes-1" }, agent]);
    const after = await entries(token);
    expect(after["agent/hermes-1"]).toBeNull();
    expect(after["secret/hermes-1/key"]).toBeNull();
    expect(after["agent-device/hermes-1/mac-1"]).toBeNull();
    expect(after["selected"]).toBeNull();

    const { token: other } = await signIn("agent-sync-other@example.com");
    expect(await entries(other)).toEqual({});
  });

  it("round trips fields from newer devices without letting a patch relink a mailbox", async () => {
    const { token } = await signIn("sync-newer@example.com");
    const email = "newer@example.com";
    const future = { nested: [null, 1] };
    const response = await call("POST", "/v1/agent-sync", token, {
      client: "newer",
      since: 0,
      mutations: [
        {
          id: 1,
          mutation: {
            op: "chat.set",
            chat: { ...chat, future, device: { id: "mac", name: "Mac", future } },
          },
        },
        {
          id: 2,
          mutation: { op: "mailbox.add", mailbox: { email, provider: "imap", addedAt: 1, future } },
        },
        {
          id: 3,
          mutation: {
            op: "mailbox.set",
            email,
            fields: {
              provider: "gmail",
              addedAt: 2,
              another: future,
              aliasMailboxes: [{ address: email, future }],
            },
          },
        },
      ],
    });
    expect(response.status).toBe(200);
    const saved = await entries(token);
    expect(saved[`chat/${chat.id}`]).toMatchObject({ future, device: { future } });
    expect(saved[`mailbox/${email}`]).toMatchObject({
      email,
      provider: "imap",
      addedAt: 1,
      future,
      another: future,
      aliasMailboxes: [{ address: email, future }],
    });
  });

  it("refuses bad input", async () => {
    const { token } = await signIn("agent-sync-bad@example.com");
    const post = (mutation: unknown) =>
      call("POST", "/v1/agent-sync", token, {
        client: "device-a",
        since: 0,
        mutations: [{ id: 1, mutation }],
      });
    expect(await (await post({ op: "mailbox.add", mailbox: {} })).json()).toEqual({
      error: "Invalid request: mutations.0.mutation.mailbox.provider (invalid_value).",
    });
    const invalidTab = { id: "tab", title: "", ref: { kind: "future" }, addedAt: 1 };
    expect(
      await (await post({ op: "chat.set", chat: { id: "c", tabs: [invalidTab] } })).json(),
    ).toEqual({
      error: "Invalid request: mutations.0.mutation.chat.tabs.0.ref.kind (invalid_union).",
    });
    expect((await post({ op: "nope" })).status).toBe(400);
    expect((await post({ op: "chat.delete", id: "a b" })).status).toBe(400);
    expect((await post({ ...agent, kind: "Not a kind!" })).status).toBe(400);
    const refused = await post({ op: "chat.set", chat: { id: "chat", title: "x".repeat(2001) } });
    expect(await refused.json()).toMatchObject({
      error: "Invalid request: mutations.0.mutation.chat.title (too_big).",
    });
  });

  it("tells the account's other devices, not the one that wrote", async () => {
    const { token } = await signIn("agent-sync-multi@example.com", "agent-sync-multi-sub");
    const other = await signIn("agent-sync-multi@example.com", "agent-sync-multi-sub");
    const [mine, theirs] = await Promise.all([connect(token), connect(other.token)]);
    await sync(token, [agent]);
    await until(() => theirs.events.length > 0, "the agent-sync event");
    expect(theirs.events).toEqual([{ type: "agent-sync", email: "" }]);
    await sync(token);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(theirs.events).toHaveLength(1);
    expect(mine.events).toEqual([]);
    mine.socket.close();
    theirs.socket.close();
  });

  it("keeps the account's preferences and mailboxes, and refuses a mailbox's bad fields", async () => {
    const { token } = await signIn("account-store@example.com");
    const picture = `data:image/webp;base64,${"A".repeat(400)}`;
    const mailbox = { email: "Me@Fastmail.test", provider: "imap" as const, addedAt: 1 };
    await sync(token, [
      { op: "pref.set", name: "otter:theme:dark", value: "ocean" },
      { op: "pref.set", name: "settings:notificationsMode", value: "inbox" },
      {
        op: "mailbox.add",
        mailbox: { ...mailbox, color: "#f00", sendAs: ["me@riverbank.example"] },
      },
      {
        op: "mailbox.set",
        email: "me@fastmail.test",
        fields: { customPicture: picture, color: null },
      },
    ]);
    const all = await entries(token);
    expect(all["pref/otter:theme:dark"]).toBe("ocean");
    expect(all["pref/settings:notificationsMode"]).toBe("inbox");
    expect(all["mailbox/me@fastmail.test"]).toEqual({
      email: "me@fastmail.test",
      provider: "imap",
      addedAt: 1,
      sendAs: ["me@riverbank.example"],
      customPicture: picture,
    });

    const refused = async (mutation: AgentMutation) =>
      (
        await call("POST", "/v1/agent-sync", token, {
          client: "device-a",
          since: 0,
          mutations: [{ id: ++next, mutation }],
        })
      ).status;
    for (const customPicture of [
      "https://example.com/tracker.png",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      `data:image/png;base64,${"A".repeat(MAILBOX_PICTURE_MAX_LENGTH)}`,
    ])
      expect(
        await refused({ op: "mailbox.set", email: "me@fastmail.test", fields: { customPicture } }),
      ).toBe(400);
    const many = Object.fromEntries(
      Array.from({ length: ALIAS_PICTURES_MAX + 1 }, (_, i) => [
        `a${i}@riverbank.example`,
        picture,
      ]),
    );
    for (const aliasPictures of [{ "Me@Riverbank.example": picture }, many])
      expect(
        await refused({ op: "mailbox.set", email: "me@fastmail.test", fields: { aliasPictures } }),
      ).toBe(400);
    expect(await refused({ op: "mailbox.remove", email: "not-an-address" })).toBe(400);
    expect(await refused({ op: "pref.set", name: "pref/../x", value: 1 })).toBe(400);

    // Filling a gap never overwrites what another device set meanwhile.
    await sync(token, [
      { op: "pref.set", name: "otter:theme:dark", value: "default", missing: true },
      { op: "pref.set", name: "otter:contrast", value: "more", missing: true },
      {
        op: "mailbox.set",
        email: "me@fastmail.test",
        fields: { customPicture: null, services: ["calendar"] },
        missing: true,
      },
    ]);
    const filled = await entries(token);
    expect(filled["pref/otter:theme:dark"]).toBe("ocean");
    expect(filled["pref/otter:contrast"]).toBe("more");
    expect(filled["mailbox/me@fastmail.test"]).toMatchObject({
      customPicture: picture,
      services: ["calendar"],
    });

    await sync(token, [{ op: "mailbox.remove", email: "me@fastmail.test" }]);
    expect((await entries(token))["mailbox/me@fastmail.test"]).toBeNull();
    // A device that kept it changes nothing; adding it again does.
    await sync(token, [
      { op: "mailbox.set", email: "me@fastmail.test", fields: { color: "#0f0" } },
    ]);
    expect((await entries(token))["mailbox/me@fastmail.test"]).toBeNull();
    await sync(token, [{ op: "mailbox.add", mailbox: { ...mailbox, addedAt: 2 } }]);
    expect((await entries(token))["mailbox/me@fastmail.test"]).toEqual({
      email: "me@fastmail.test",
      provider: "imap",
      addedAt: 2,
    });
  });

  it("takes in the preferences and mailboxes the relay kept apart before, once", async () => {
    const { token, user } = await signIn("account-import@example.com");
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const imap = {
      username: "me",
      imap: { futureOption: true, host: "imap.fastmail.test", port: 993, security: "tls" },
      smtp: { host: "smtp.fastmail.test", port: 587, security: "starttls" },
    };
    const preferences = {
      settings: { notificationsMode: "inbox", readLanguages: ["en"] },
      usage: true,
      keybindings: [{ key: "mod+k", command: "search" }],
      ui: { "otter:theme:dark": "ocean", "mail:mailboxes": '{"order":[],"off":[]}' },
      signatures: { "me@fastmail.test": "<p>Me</p>", "me@gmail.test": "<p>Gmail's own</p>" },
      sendAs: { "me@fastmail.test": ["me@riverbank.example"] },
      aliasMailboxes: {
        "me@fastmail.test": [
          null,
          { address: "me@riverbank.example", name: "River", futureField: 1 },
        ],
      },
      assistant: { agents: [] },
    };
    d1(
      `INSERT INTO preferences (user_id, data, updated_at) VALUES (${quote(user.id)}, ${quote(JSON.stringify(preferences))}, 0);
       INSERT INTO linked_accounts (user_id, email, provider, imap, display_name, color, linked_at) VALUES (${quote(user.id)}, 'me@fastmail.test', 'imap', ${quote(JSON.stringify(imap))}, 'Fastmail', '#00c7be', 2000);
       INSERT INTO linked_accounts (user_id, email, provider, name, picture, linked_at) VALUES (${quote(user.id)}, 'me@gmail.test', 'gmail', 'Me', 'https://example.com/me.jpg', 1000);`,
    );
    const all = await entries(token);
    expect(
      Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith("pref/"))),
    ).toEqual({
      "pref/settings:notificationsMode": "inbox",
      "pref/settings:readLanguages": ["en"],
      "pref/settings:usageAnalytics": true,
      "pref/keybindings": [{ key: "mod+k", command: "search" }],
      "pref/otter:theme:dark": "ocean",
      "pref/mail:mailboxes": '{"order":[],"off":[]}',
    });
    expect(all["mailbox/me@fastmail.test"]).toEqual({
      email: "me@fastmail.test",
      provider: "imap",
      imap,
      displayName: "Fastmail",
      color: "#00c7be",
      signature: "<p>Me</p>",
      sendAs: ["me@riverbank.example"],
      aliasMailboxes: [{ address: "me@riverbank.example", name: "River", futureField: 1 }],
      addedAt: 2000,
    });
    expect(all["mailbox/me@gmail.test"]).toEqual({
      email: "me@gmail.test",
      provider: "gmail",
      name: "Me",
      picture: "https://example.com/me.jpg",
      addedAt: 1000,
    });
    // Once: what changes in the old tables after isn't taken in again.
    d1(`UPDATE preferences SET data = '{"ui":{"otter:theme:dark":"forest"}}'`);
    await sync(token, [{ op: "pref.set", name: "otter:contrast", value: "more" }]);
    expect((await entries(token))["pref/otter:theme:dark"]).toBe("ocean");
  }, 30_000);
});

describe("agent channels", () => {
  const pointer = {
    kind: "message",
    agentId: "main",
    sessionKey: "agent:main:otter:inbox",
    at: 1_800_000_000_000,
  };
  const send = (token: string | undefined, body: unknown) =>
    fetch(`${base}/channel/v1/pointers`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  async function channel(token: string, label = "OpenClaw") {
    const response = await call("POST", "/v1/agent-channels", token, { label });
    expect(response.status).toBe(200);
    return readChannel(await response.json());
  }

  it("passes a gateway's pointer on to the account's devices, and keeps nothing", async () => {
    const { token } = await signIn("channels@example.com", "channels-sub");
    const made = await channel(token);
    expect(made.token).toMatch(/^otter_ch_/);
    const device = await connect(token);
    expect((await send(made.token, pointer)).status).toBe(202);
    await until(() => device.events.length > 0, "the agent event");
    expect(device.events).toEqual([
      { type: "agent", email: "", pointer: { ...pointer, channel: made.channel.id } },
    ]);
    device.socket.close();
    const listed = readChannels(await (await call("GET", "/v1/agent-channels", token)).json());
    expect(listed.channels).toEqual([
      expect.objectContaining({ id: made.channel.id, label: "OpenClaw" }),
    ]);
    expect(listed.channels[0].lastUsedAt).toBeGreaterThan(0);
    expect(JSON.stringify(listed)).not.toContain(made.token);
  });

  const agentsDevice = (token: string, mode = "all") => ({
    token,
    mailboxes: [],
    topic: "dev.otterware.agents.dev",
    environment: "sandbox",
    mode,
  });

  it("pushes to the account's Otter Agents iPhones: the chat and what happened, never what was said", async () => {
    const owner = await signIn("agents-push@example.com", "agents-push-sub");
    const made = await channel(owner.token);
    const phone = "a1".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const approval = { ...pointer, kind: "approval", approvalId: "ap-1", approvalKind: "exec" };
    const titled = { ...approval, title: "Deploy the site", agentName: "Rowan" };
    expect((await send(made.token, titled)).status).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "the agent push");
    const sent = notifications.find((n) => n.token === phone)!;
    expect(sent.headers["apns-topic"]).toBe("dev.otterware.agents.dev");
    expect(sent.body).toEqual({
      aps: {
        alert: { title: "Rowan · Deploy the site", body: "Needs approval" },
        "interruption-level": "active",
        sound: "default",
        "thread-id": pointer.sessionKey,
        "mutable-content": 1,
      },
      otter: {
        version: 1,
        kind: "agent",
        userId: owner.user.id,
        pointer: { ...approval, title: "Deploy the site", agentName: "Rowan" },
      },
    });
  });

  it("cuts a long chat title to fit rather than dropping the push", async () => {
    const owner = await signIn("agents-long@example.com", "agents-long-sub");
    const made = await channel(owner.token);
    const phone = "d4".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    expect((await send(made.token, { ...pointer, title: ` ${"é".repeat(300)} ` })).status).toBe(
      202,
    );
    await until(() => notifications.some((n) => n.token === phone), "the agent push");
    const sent = notifications.find((n) => n.token === phone)!;
    expect((sent.body.aps as { alert: { title: string } }).alert.title).toBe("é".repeat(200));
  });

  it("stays quiet for an approval answered elsewhere, a phone with notifications off, and Otter Mail", async () => {
    const owner = await signIn("agents-quiet@example.com", "agents-quiet-sub");
    const mail = await signIn("agents-quiet@example.com", "agents-quiet-sub");
    const made = await channel(owner.token);
    const phone = "b2".repeat(32);
    const mailPhone = "c3".repeat(32);
    await link(mail.token, "agents-quiet@example.com");
    expect(
      (
        await call(
          "PUT",
          "/v1/push/device",
          mail.token,
          pushRegistration(mailPhone, ["agents-quiet@example.com"]),
        )
      ).status,
    ).toBe(204);
    expect(
      (await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone, "off"))).status,
    ).toBe(204);
    expect((await send(made.token, pointer)).status).toBe(202);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const resolved = { ...pointer, kind: "approval", approvalId: "ap-2", resolved: true };
    expect((await send(made.token, resolved)).status).toBe(202);
    // The one that does arrive comes after the two that mustn't.
    expect(
      (await send(made.token, { ...pointer, kind: "question", questionId: "q-1" })).status,
    ).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "the agent push");
    const got = notifications.filter((n) => n.token === phone || n.token === mailPhone);
    expect(
      got.map((n) => [n.token, (n.body.aps as { alert: { body: string } }).alert.body]),
    ).toEqual([[phone, "Asks a question"]]);
  });

  it("pushes a finished run to the iPhones, and tells no open app", async () => {
    const owner = await signIn("agents-finished@example.com", "agents-finished-sub");
    const made = await channel(owner.token);
    const phone = "f6".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const mac = await connect(owner.token);
    const finished = { ...pointer, kind: "finished" };
    expect((await send(made.token, { ...finished, agentName: "Rowan" })).status).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "the finished push");
    const sent = notifications.find((n) => n.token === phone)!;
    expect(sent.body).toMatchObject({
      aps: {
        alert: { title: "Rowan", body: "Finished" },
        "thread-id": pointer.sessionKey,
      },
      otter: { pointer: finished },
    });
    // The event that is passed on arrives alone: the finished run came before it.
    expect((await send(made.token, pointer)).status).toBe(202);
    await until(() => mac.events.length > 0, "the agent event");
    expect(mac.events).toEqual([
      { type: "agent", email: "", pointer: { ...pointer, channel: made.channel.id } },
    ]);
    mac.socket.close();
  });

  it("stays quiet for a chat one of the account's devices has on screen", async () => {
    const owner = await signIn("agents-watching@example.com", "agents-watching-sub");
    const made = await channel(owner.token);
    const phone = "e5".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const mac = await connect(owner.token);
    const heard = () => new Promise((resolve) => setTimeout(resolve, 500));
    mac.socket.send(JSON.stringify({ type: "watching", session: pointer.sessionKey }));
    await heard();
    expect((await send(made.token, pointer)).status).toBe(202);
    // Another chat isn't on screen: that one is told, and it arrives after the one that mustn't.
    const other = { ...pointer, sessionKey: "agent:main:otter:other" };
    expect((await send(made.token, other)).status).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "the agent push");
    mac.socket.send(JSON.stringify({ type: "watching", session: null }));
    await heard();
    expect(
      (await send(made.token, { ...pointer, kind: "question", questionId: "q-9" })).status,
    ).toBe(202);
    await until(
      () => notifications.filter((n) => n.token === phone).length > 1,
      "the push once nobody looks",
    );
    mac.socket.close();
    const sessions = notifications
      .filter((n) => n.token === phone)
      .map((n) => (n.body.otter as { pointer: { sessionKey: string; kind: string } }).pointer);
    expect(sessions.map((p) => [p.sessionKey, p.kind])).toEqual([
      [other.sessionKey, "message"],
      [pointer.sessionKey, "question"],
    ]);
  });

  it("clears the iPhones' alert once the chat is opened or answered on another device", async () => {
    const owner = await signIn("agents-clear@example.com", "agents-clear-sub");
    const made = await channel(owner.token);
    const phone = "a7".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const clears = (session: string) =>
      notifications.filter(
        (n) =>
          n.token === phone &&
          (n.body.otter as { kind: string; sessionKey?: string }).kind === "agent-clear" &&
          (n.body.otter as { sessionKey: string }).sessionKey === session,
      );
    const heard = () => new Promise((resolve) => setTimeout(resolve, 500));

    // Opened on the Mac: one silent push, and none for another look at it or a chat never pushed.
    expect((await send(made.token, pointer)).status).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "the agent push");
    const mac = await connect(owner.token);
    mac.socket.send(JSON.stringify({ type: "watching", session: "agent:main:otter:never" }));
    mac.socket.send(JSON.stringify({ type: "watching", session: pointer.sessionKey }));
    await until(() => clears(pointer.sessionKey).length > 0, "the clear push");
    mac.socket.send(JSON.stringify({ type: "watching", session: pointer.sessionKey }));
    await heard();
    expect(clears(pointer.sessionKey)).toHaveLength(1);
    expect(clears("agent:main:otter:never")).toHaveLength(0);
    const sent = clears(pointer.sessionKey)[0]!;
    expect(sent.headers["apns-push-type"]).toBe("background");
    expect(sent.headers["apns-priority"]).toBe("5");
    expect(sent.body).toEqual({
      aps: { "content-available": 1 },
      otter: {
        version: 1,
        kind: "agent-clear",
        userId: owner.user.id,
        sessionKey: pointer.sessionKey,
      },
    });
    mac.socket.send(JSON.stringify({ type: "watching", session: null }));
    await heard();

    // Answered elsewhere: an older ask's answer leaves the newer one's alert.
    const asked = { ...pointer, sessionKey: "agent:main:otter:asked" };
    expect(
      (await send(made.token, { ...asked, kind: "approval", approvalId: "ap-old" })).status,
    ).toBe(202);
    expect(
      (await send(made.token, { ...asked, kind: "approval", approvalId: "ap-new" })).status,
    ).toBe(202);
    await until(() => notifications.filter((n) => n.token === phone).length >= 4, "both approvals");
    const answer = (id: string) =>
      send(made.token, { ...asked, kind: "approval", approvalId: id, resolved: true });
    expect((await answer("ap-old")).status).toBe(202);
    await heard();
    expect(clears(asked.sessionKey)).toHaveLength(0);
    expect((await answer("ap-new")).status).toBe(202);
    await until(() => clears(asked.sessionKey).length > 0, "the clear once answered");
    mac.socket.close();
  });

  it("suppresses phone pushes while a computer is active, escalates unresolved asks, and follows phone-origin chats", async () => {
    const owner = await signIn("agents-presence@example.com", "agents-presence-sub");
    const made = await channel(owner.token);
    const phone = "7e".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    const mac = await connect(owner.token);
    const iphone = await connect(owner.token);
    const pause = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

    // Mac is active at the computer (not looking at any chat).
    mac.socket.send(
      JSON.stringify({ type: "watching", session: null, active: true, device: "desktop" }),
    );
    await pause();

    // Non-urgent message & finished stay quiet on the phone while Mac is active.
    const deskSession = "agent:main:otter:from-mac";
    expect(
      (await send(made.token, { ...pointer, sessionKey: deskSession, kind: "message" })).status,
    ).toBe(202);
    expect(
      (await send(made.token, { ...pointer, sessionKey: deskSession, kind: "finished" })).status,
    ).toBe(202);

    // A chat started from the iPhone still notifies the phone immediately even while Mac is active.
    const phoneSession = "agent:main:otter:from-phone";
    iphone.socket.send(JSON.stringify({ type: "sent", session: phoneSession, device: "ios" }));
    await pause();
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: phoneSession,
          kind: "finished",
          agentName: "Rowan",
        })
      ).status,
    ).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "phone-origin finished push");
    expect(
      notifications
        .filter((n) => n.token === phone)
        .map((n) => (n.body.otter as { pointer: { sessionKey: string; kind: string } }).pointer),
    ).toEqual([expect.objectContaining({ sessionKey: phoneSession, kind: "finished" })]);

    // An approval while Mac is active is delayed, and cancelled if resolved before escalation.
    const cancelledSession = "agent:main:otter:cancelled-approval";
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: cancelledSession,
          kind: "approval",
          approvalId: "ap-cancel",
        })
      ).status,
    ).toBe(202);
    // A separate question in the same chat stays queued even when ap-cancel resolves.
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: cancelledSession,
          kind: "question",
          questionId: "q-keep",
        })
      ).status,
    ).toBe(202);
    await pause(120);
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: cancelledSession,
          kind: "approval",
          approvalId: "ap-cancel",
          resolved: true,
        })
      ).status,
    ).toBe(202);

    // Client-reported resolution cancels a queued question escalation too.
    const answeredSession = "agent:main:otter:answered-question";
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: answeredSession,
          kind: "question",
          questionId: "q-answered",
        })
      ).status,
    ).toBe(202);
    await pause(120);
    mac.socket.send(
      JSON.stringify({ type: "resolved", session: answeredSession, id: "question:q-answered" }),
    );

    // A delayed phone retry with an older `at` cannot overwrite a newer desktop send or erase its newer ask.
    const outOfOrderSession = "agent:main:otter:out-of-order";
    const now = Date.now();
    mac.socket.send(
      JSON.stringify({ type: "sent", session: outOfOrderSession, device: "desktop", at: now }),
    );
    await pause(100);
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: outOfOrderSession,
          kind: "approval",
          approvalId: "ap-after-send",
        })
      ).status,
    ).toBe(202);
    iphone.socket.send(
      JSON.stringify({
        type: "sent",
        session: outOfOrderSession,
        device: "ios",
        at: now - 5_000,
      }),
    );
    await pause(100);
    expect(
      (await send(made.token, { ...pointer, sessionKey: outOfOrderSession, kind: "finished" }))
        .status,
    ).toBe(202);

    // An unresolved approval escalates to the phone once the delay expires.
    const escalatedSession = "agent:main:otter:escalated-approval";
    expect(
      (
        await send(made.token, {
          ...pointer,
          sessionKey: escalatedSession,
          kind: "approval",
          approvalId: "ap-escalate",
        })
      ).status,
    ).toBe(202);
    await until(
      () =>
        notifications.some(
          (n) =>
            n.token === phone &&
            (n.body.otter as { pointer: { sessionKey: string } }).pointer.sessionKey ===
              escalatedSession,
        ) &&
        notifications.some(
          (n) =>
            n.token === phone &&
            (n.body.otter as { pointer: { sessionKey: string } }).pointer.sessionKey ===
              cancelledSession,
        ) &&
        notifications.some(
          (n) =>
            n.token === phone &&
            (n.body.otter as { pointer: { sessionKey: string } }).pointer.sessionKey ===
              outOfOrderSession,
        ),
      "escalated approval and remaining question pushes",
    );

    mac.socket.close();
    iphone.socket.close();
    const got = notifications
      .filter((n) => n.token === phone)
      .map((n) => (n.body.otter as { pointer: { sessionKey: string; kind: string } }).pointer);
    expect(got.map((p) => [p.sessionKey, p.kind])).toEqual([
      [phoneSession, "finished"],
      [cancelledSession, "question"],
      [outOfOrderSession, "approval"],
      [escalatedSession, "approval"],
    ]);
  });

  it("respects synced agentNotificationsMode and coalesces finished right after an alert", async () => {
    const owner = await signIn("agents-mode@example.com", "agents-mode-sub");
    const made = await channel(owner.token);
    const phone = "7f".repeat(32);
    expect((await call("PUT", "/v1/push/device", owner.token, agentsDevice(phone))).status).toBe(
      204,
    );
    await setPreference(owner.token, "settings:agentNotificationsMode", "needs-you");
    const s1 = "agent:main:otter:mode-1";
    expect((await send(made.token, { ...pointer, sessionKey: s1, kind: "finished" })).status).toBe(
      202,
    );
    expect(
      (await send(made.token, { ...pointer, sessionKey: s1, kind: "question", questionId: "q-2" }))
        .status,
    ).toBe(202);
    await until(() => notifications.some((n) => n.token === phone), "needs-you question push");
    // Switch back to all; a finished right after the question is still coalesced.
    await setPreference(owner.token, "settings:agentNotificationsMode", "all");
    expect((await send(made.token, { ...pointer, sessionKey: s1, kind: "finished" })).status).toBe(
      202,
    );
    const s2 = "agent:main:otter:mode-2";
    expect((await send(made.token, { ...pointer, sessionKey: s2, kind: "finished" })).status).toBe(
      202,
    );
    await until(
      () =>
        notifications.some(
          (n) =>
            n.token === phone &&
            (n.body.otter as { pointer: { sessionKey: string } }).pointer.sessionKey === s2,
        ),
      "non-coalesced finished push",
    );
    const got = notifications
      .filter((n) => n.token === phone)
      .map((n) => (n.body.otter as { pointer: { sessionKey: string; kind: string } }).pointer);
    expect(got.map((p) => [p.sessionKey, p.kind])).toEqual([
      [s1, "question"],
      [s2, "finished"],
    ]);
  });

  it("takes no mailboxes for Otter Agents, and no topic it wasn't given", async () => {
    const owner = await signIn("agents-topic@example.com", "agents-topic-sub");
    await link(owner.token, "agents-topic@example.com");
    const body = agentsDevice("d4".repeat(32));
    expect(
      (
        await call("PUT", "/v1/push/device", owner.token, {
          ...body,
          mailboxes: ["agents-topic@example.com"],
        })
      ).status,
    ).toBe(400);
    expect(
      (await call("PUT", "/v1/push/device", owner.token, { ...body, environment: "production" }))
        .status,
    ).toBe(400);
    expect(
      (await call("PUT", "/v1/push/device", owner.token, { ...body, topic: "dev.otterware.other" }))
        .status,
    ).toBe(400);
  });

  it("refuses text, unknown tokens and deleted channels", async () => {
    const { token } = await signIn("channels-refused@example.com");
    const made = await channel(token);
    expect((await send(made.token, { ...pointer, text: "Your bank statement" })).status).toBe(400);
    expect((await send(undefined, pointer)).status).toBe(401);
    expect((await send("otter_ch_nope", pointer)).status).toBe(401);
    expect((await send(token, pointer)).status).toBe(401);
    expect((await call("DELETE", `/v1/agent-channels/${made.channel.id}`, token)).status).toBe(204);
    expect((await send(made.token, pointer)).status).toBe(401);
  });

  it("lets only the account see and delete its channels", async () => {
    const { token } = await signIn("channels-a@example.com");
    const { token: other } = await signIn("channels-b@example.com");
    const made = await channel(token);
    await call("DELETE", `/v1/agent-channels/${made.channel.id}`, other);
    expect((await send(made.token, pointer)).status).toBe(202);
    const listed = readChannels(await (await call("GET", "/v1/agent-channels", other)).json());
    expect(listed.channels).toEqual([]);
    expect((await call("GET", "/v1/agent-channels")).status).toBe(401);
  });
});

describe("web app", () => {
  it("lets the web app's origin call with credentials, and nobody else", async () => {
    const preflight = (origin: string) =>
      fetch(`${base}/v1/me`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "GET" },
      });
    const allowed = await preflight(APP_ORIGIN);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    const other = await preflight("https://evil.example");
    expect(other.headers.get("access-control-allow-origin")).not.toBe("https://evil.example");
  });

  it("accepts ID tokens from the web client too", async () => {
    const response = await signInRequest(
      await idToken("webber@example.com", { aud: WEB_CLIENT_ID }),
    );
    expect(response.status).toBe(200);
  });

  async function popupMessage(response: Response) {
    const html = await response.text();
    const json = /const message = (\{.*?\});\n/s.exec(html)?.[1];
    expect(html).toContain('postMessage(message, "http://app.test")');
    expect(json).toBeTruthy();
    return readGooglePopup(JSON.parse(json!));
  }

  async function authorize(token: string) {
    const response = await fetch(`${base}/v1/gmail/authorize?login_hint=x%40example.com`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe(WEB_CLIENT_ID);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("login_hint")).toBe("x@example.com");
    return url.searchParams.get("state")!;
  }

  const callback = (token: string, query: string) =>
    fetch(`${base}/v1/gmail/callback?${query}`, { headers: { authorization: `Bearer ${token}` } });

  it("keeps sign-in response errors readable without including token values", async () => {
    const { token } = await signIn("malformed-owner@example.com");
    const state = await authorize(token);
    const message = await popupMessage(
      await callback(token, `code=code:malformed@example.com&state=${state}`),
    );
    expect(message.error).toBe(
      JSON.stringify(
        [
          {
            expected: "number",
            code: "invalid_type",
            path: ["expires_in"],
            message: "Invalid input: expected number, received string",
          },
        ],
        null,
        2,
      ),
    );
  });

  it("asks Google only for the chosen services", async () => {
    const owner = await signIn("gmail-calendar@example.com");
    const response = await fetch(`${base}/v1/gmail/authorize?services=calendar`, {
      headers: { authorization: `Bearer ${owner.token}` },
      redirect: "manual",
    });
    const scope = new URL(response.headers.get("location")!).searchParams.get("scope")!;
    expect(scope).toContain("calendar.calendarlist.readonly");
    expect(scope).not.toContain("mail.google.com");
    expect(scope).not.toContain("gmail.");
  });

  it("signs in to Gmail by popup, seals the refresh token, and refreshes it for its owner only", async () => {
    const owner = await signIn("popup-owner@example.com");
    const state = await authorize(owner.token);
    const message = await popupMessage(
      await callback(owner.token, `code=code:mail%40example.com&state=${state}`),
    );
    expect(message.type).toBe("otter:gmail-sign-in");
    expect(message.result).toMatchObject({ email: "mail@example.com" });
    expect(message.result!.sealed).not.toContain("rt:");

    const refreshed = await call("POST", "/v1/gmail/token", owner.token, {
      sealed: message.result!.sealed,
    });
    expect(refreshed.status).toBe(200);
    const body = readGoogleToken(await refreshed.json());
    expect(body.accessToken).toMatch(/^at:mail@example.com:/);
    expect(body.idToken).toBeTruthy();

    const link = await call("PUT", "/v1/accounts/mail%40example.com", owner.token, {
      idToken: body.idToken,
    });
    expect(link.status).toBe(204);

    const stranger = await signIn("stranger@example.com");
    const stolen = await call("POST", "/v1/gmail/token", stranger.token, {
      sealed: message.result!.sealed,
    });
    expect(stolen.status).toBe(400);
  });

  it("asks to sign in again for a grant sealed for another client", async () => {
    const owner = await signIn("other-client-owner@example.com");
    const sealed = await new EncryptJWT({
      email: "other-client@example.com",
      refreshToken: "rt:other-client@example.com",
      clientId: "another-client.apps.googleusercontent.com",
    })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(owner.user.id)
      .encrypt(
        await Effect.runPromise(
          derivedKey("test-secret-that-is-long-enough-for-better-auth", "otter-mail gmail seal"),
        ),
      );
    expect((await call("POST", "/v1/gmail/token", owner.token, { sealed })).status).toBe(410);
  });

  it("says when Google revoked the sign-in", async () => {
    const owner = await signIn("revoker-owner@example.com");
    const state = await authorize(owner.token);
    const { result } = await popupMessage(
      await callback(owner.token, `code=code:revoked%40example.com&state=${state}`),
    );
    expect(
      (await call("POST", "/v1/gmail/token", owner.token, { sealed: result!.sealed })).status,
    ).toBe(410);
  });

  it("refuses a sign-in state issued to someone else, and reports declined consent", async () => {
    const alice = await signIn("state-alice@example.com");
    const bob = await signIn("state-bob@example.com");
    const state = await authorize(alice.token);
    const hijacked = await popupMessage(
      await callback(bob.token, `code=code:x%40example.com&state=${state}`),
    );
    expect(hijacked.result).toBeUndefined();
    expect(hijacked.error).toBeTruthy();
    const declined = await popupMessage(await callback(alice.token, "error=access_denied"));
    expect(declined.error).toBe("sign-in-cancelled");
  });
});

describe("web app's Outlook", () => {
  async function popupMessage(response: Response) {
    const html = await response.text();
    expect(html).toContain("#outlook-sign-in=");
    return readOutlookPopup(JSON.parse(/const message = (\{.*?\});\n/s.exec(html)![1]!));
  }

  async function authorize(token: string) {
    const response = await fetch(`${base}/v1/outlook/authorize?login_hint=x%40contoso.test`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(url.searchParams.get("client_id")).toBe(MS_CLIENT_ID);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/v1\/outlook\/callback$/);
    expect(url.searchParams.get("login_hint")).toBe("x@contoso.test");
    return url.searchParams.get("state")!;
  }

  const callback = (token: string, query: string) =>
    fetch(`${base}/v1/outlook/callback?${query}`, {
      headers: { authorization: `Bearer ${token}` },
    });

  it("signs in by popup, seals the rotating refresh token, and refreshes it for its owner only", async () => {
    const owner = await signIn("outlook-popup@example.com");
    const state = await authorize(owner.token);
    const message = await popupMessage(
      await callback(owner.token, `code=mcode:web%40contoso.test&state=${state}`),
    );
    expect(message.type).toBe("otter:outlook-sign-in");
    expect(message.result).toMatchObject({ email: "web@contoso.test", name: "Outlook User" });
    expect(message.result!.accessToken).toMatch(/^mat:web@contoso.test:/);
    expect(message.result!.sealed).not.toContain("mrt:");

    const refresh = async (sealed: string) => {
      const response = await call("POST", "/v1/outlook/token", owner.token, { sealed });
      expect(response.status).toBe(200);
      return readOutlookToken(await response.json());
    };
    const first = await refresh(message.result!.sealed);
    expect(first.accessToken).toMatch(/^mat:web@contoso.test:/);
    expect(first.sealed).not.toBe(message.result!.sealed);
    expect((await refresh(first.sealed)).idToken).toBeTruthy();

    const link = await call("PUT", "/v1/accounts/web%40contoso.test", owner.token, {
      provider: "outlook",
      idToken: first.idToken,
    });
    expect(link.status).toBe(204);

    const stranger = await signIn("outlook-stranger@example.com");
    const stolen = await call("POST", "/v1/outlook/token", stranger.token, {
      sealed: first.sealed,
    });
    expect(stolen.status).toBe(400);
  });

  it("asks only for the chosen services, at sign-in and on every refresh", async () => {
    const owner = await signIn("outlook-calendar@example.com");
    const response = await fetch(`${base}/v1/outlook/authorize?services=calendar`, {
      headers: { authorization: `Bearer ${owner.token}` },
      redirect: "manual",
    });
    const url = new URL(response.headers.get("location")!);
    expect(url.searchParams.get("scope")).toContain("Calendars.ReadWrite");
    expect(url.searchParams.get("scope")).not.toContain("Mail.");
    microsoftScopes.length = 0;
    const { result } = await popupMessage(
      await callback(
        owner.token,
        `code=mcode:cal%40contoso.test&state=${url.searchParams.get("state")}`,
      ),
    );
    await call("POST", "/v1/outlook/token", owner.token, { sealed: result!.sealed });
    expect(microsoftScopes).toHaveLength(2);
    for (const scope of microsoftScopes) {
      expect(scope).toContain("Calendars.ReadWrite");
      expect(scope).not.toContain("Mail.");
    }
  });

  it.each(["address", "directory"])(
    "retains opt-in %s access across Outlook refreshes",
    async (sharedMail) => {
      const owner = await signIn(`outlook-${sharedMail}@example.com`);
      const response = await fetch(
        `${base}/v1/outlook/authorize?services=mail&sharedMail=${sharedMail}`,
        {
          headers: { authorization: `Bearer ${owner.token}` },
          redirect: "manual",
        },
      );
      const url = new URL(response.headers.get("location")!);
      microsoftScopes.length = 0;
      const { result } = await popupMessage(
        await callback(
          owner.token,
          `code=mcode:mail%40contoso.test&state=${url.searchParams.get("state")}`,
        ),
      );
      expect(result?.sharedMail).toBe(sharedMail);
      await call("POST", "/v1/outlook/token", owner.token, { sealed: result!.sealed });
      expect(microsoftScopes).toHaveLength(2);
      for (const scope of [url.searchParams.get("scope")!, ...microsoftScopes]) {
        expect(scope).toContain("Mail.ReadWrite.Shared");
        expect(scope).toContain("Mail.Send.Shared");
        expect(scope.includes("User.ReadBasic.All")).toBe(sharedMail === "directory");
        expect(scope).not.toContain("Calendars.");
      }
    },
  );

  it("says when Microsoft revoked the sign-in", async () => {
    const owner = await signIn("outlook-revoker@example.com");
    const state = await authorize(owner.token);
    const { result } = await popupMessage(
      await callback(owner.token, `code=mcode:revoked%40contoso.test&state=${state}`),
    );
    expect(
      (await call("POST", "/v1/outlook/token", owner.token, { sealed: result!.sealed })).status,
    ).toBe(410);
  });

  it("refuses a sign-in state issued to someone else, and reports declined consent", async () => {
    const alice = await signIn("outlook-state-alice@example.com");
    const bob = await signIn("outlook-state-bob@example.com");
    const state = await authorize(alice.token);
    const hijacked = await popupMessage(
      await callback(bob.token, `code=mcode:x%40contoso.test&state=${state}`),
    );
    expect(hijacked.result).toBeUndefined();
    expect(hijacked.error).toBeTruthy();
    const declined = await popupMessage(await callback(alice.token, "error=access_denied"));
    expect(declined.error).toBe("sign-in-cancelled");
  });
});

describe("realtime", () => {
  it("answers ping with pong", async () => {
    const { token } = await signIn("pinger@example.com");
    const device = await connect(token);
    device.socket.send("ping");
    await until(() => device.events.includes("pong"), "pong");
    device.socket.close();
  });

  it("refuses sockets without a session", async () => {
    await expect(connect("oms_forged")).rejects.toThrow();
  });

  it("forwards Gmail pushes to the devices of everyone who linked the mailbox", async () => {
    const alice = await signIn("alice@example.com");
    const bob = await signIn("bob@example.com");
    await link(alice.token, "inbox@example.com");
    const aliceDevice = await connect(alice.token);
    const bobDevice = await connect(bob.token);

    const response = await push({ emailAddress: "Inbox@Example.com", historyId: 4242 });
    expect(response.status).toBe(204);
    await until(() => aliceDevice.events.length > 0, "the mail event");
    expect(aliceDevice.events).toEqual([
      { type: "mail", email: "inbox@example.com", historyId: "4242" },
    ]);

    expect((await push({ emailAddress: "nobody@example.com", historyId: "1" })).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(bobDevice.events).toEqual([]);
    aliceDevice.socket.close();
    bobDevice.socket.close();
  });

  it("only accepts pushes Pub/Sub signed for this endpoint", async () => {
    const note = { emailAddress: "inbox@example.com", historyId: "1" };
    expect((await push(note)).status).toBe(204);
    expect((await push(note, { email: "someone@example.com" })).status).toBe(401);
    expect((await push(note, { aud: "https://elsewhere/push" })).status).toBe(401);
    expect((await call("POST", "/push/gmail", undefined, {})).status).toBe(401);
  });

  it("acknowledges pushes that aren't Gmail notifications", async () => {
    expect((await push({ hello: "world" })).status).toBe(204);
  });
});

describe("tunnel", () => {
  function upgradeStatus(query: string, headers: Record<string, string> = {}) {
    return new Promise<number>((resolve, reject) => {
      const request = http.get(`${base}/v1/tunnel?${query}`, {
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          ...headers,
        },
      });
      request.on("response", (response) => {
        response.resume();
        resolve(response.statusCode!);
      });
      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        resolve(101);
      });
      request.on("error", reject);
    });
  }

  function tunnel(token: string, target: string) {
    const [host, port] = target.split(":");
    const url = `${base.replace(/^http/, "ws")}/v1/tunnel?host=${host}&port=${port}`;
    const socket = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
    } as unknown as string[]);
    socket.binaryType = "arraybuffer";
    const frames: string[] = [];
    socket.addEventListener("message", (e) =>
      frames.push(
        typeof e.data === "string"
          ? `text:${e.data}`
          : Buffer.from(e.data as ArrayBuffer).toString(),
      ),
    );
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason })),
    );
    return { socket, frames, closed };
  }

  it("needs a session, a WebSocket and the web app's origin", async () => {
    const { token } = await signIn("tunnel-auth@example.com");
    expect(await upgradeStatus("host=imap.example.com&port=993")).toBe(401);
    const bearer = { authorization: `Bearer ${token}` };
    const plain = await fetch(`${base}/v1/tunnel?host=imap.example.com&port=993`, {
      headers: bearer,
    });
    expect(plain.status).toBe(426);
    const origin = "https://evil.example";
    expect(await upgradeStatus("host=imap.example.com&port=993", { ...bearer, origin })).toBe(403);
  });

  it("only reaches mail ports on public hosts", async () => {
    const { token } = await signIn("tunnel-rules@example.com");
    const bearer = { authorization: `Bearer ${token}` };
    for (const query of [
      "host=imap.example.com&port=80",
      "host=imap.example.com&port=22",
      "host=imap.example.com",
      "host=localhost&port=993",
      "host=mail.localhost&port=993",
      "host=127.0.0.1&port=993",
      "host=127.1&port=993",
      "host=2130706433&port=993",
      "host=0x7f.1&port=993",
      "host=10.1.2.3&port=993",
      "host=172.20.0.1&port=993",
      "host=192.168.1.1&port=993",
      "host=169.254.169.254&port=993",
      "host=100.64.0.1&port=993",
      "host=0.0.0.0&port=993",
      "host=%5B%3A%3A1%5D&port=993",
      "host=a%20b&port=993",
    ]) {
      expect(await upgradeStatus(query, bearer), query).toBe(400);
    }
  });

  it("pipes bytes both ways once the server is connected", async () => {
    const { token } = await signIn("tunnel-pipe@example.com");
    const { socket, frames, closed } = tunnel(token, mailTarget);
    await until(() => frames.length >= 2, "the greeting");
    expect(frames).toEqual(["text:open", "* OK hello\r\n"]);

    socket.send(new TextEncoder().encode("a1 NOOP\r\n"));
    await until(() => frames.join("").includes("a1 NOOP"), "the echo");

    socket.send(new TextEncoder().encode("bye\r\n"));
    expect((await closed).code).toBe(1000);
  });

  it("closes the server's connection when the client closes", async () => {
    const { token } = await signIn("tunnel-close@example.com");
    let ended = 0;
    mailServer.once("connection", (connection) => connection.on("close", () => ended++));
    const { socket, frames } = tunnel(token, mailTarget);
    await until(() => frames.length >= 2, "the greeting");
    socket.close();
    await until(() => ended === 1, "the server's connection to close");
  });

  async function linkTestServer(token: string, email: string) {
    const [host, port] = mailTarget.split(":");
    const server = { host: host!, port: Number(port), security: "tls" };
    const response = await call("PUT", `/v1/accounts/${encodeURIComponent(email)}`, token, {
      provider: "imap",
      imap: { username: email, imap: server, smtp: { ...server, host: "smtp.example.com" } },
    });
    expect(response.status).toBe(204);
  }

  async function flood(open: ReturnType<typeof tunnel>, total: number) {
    await until(() => open.frames.length >= 2, "the greeting");
    const frame = new Uint8Array(256 * 1024).fill(120);
    for (let sent = 0; sent < total && open.socket.readyState === WebSocket.OPEN;) {
      open.socket.send(frame);
      sent += frame.byteLength;
    }
  }

  /** Rate limits count per wall-clock minute (locally): start away from its end. */
  async function startOfMinute() {
    const into = Date.now() % 60_000;
    if (into > 40_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - into));
  }

  it("carries 1 MB each way to a host that isn't the user's mailbox's", async () => {
    const { token } = await signIn("tunnel-unlinked@example.com");
    const open = tunnel(token, mailTarget);
    await flood(open, 1.25 * 2 ** 20);
    expect((await open.closed).code).toBe(TUNNEL_CLOSE.limit);
  });

  it("carries more to the servers of the user's IMAP mailboxes", async () => {
    const { token } = await signIn("tunnel-linked@example.com");
    await linkTestServer(token, "linked@tunnel.test");
    const open = tunnel(token, mailTarget);
    await flood(open, 1.25 * 2 ** 20);
    await until(() => open.frames.join("").length > 1.25 * 2 ** 20, "the echo");
    expect(open.socket.readyState).toBe(WebSocket.OPEN);
    open.socket.close();
  });

  it("cuts off a client far ahead of the server", { timeout: 20_000 }, async () => {
    const { token } = await signIn("tunnel-backlog@example.com");
    await linkTestServer(token, "backlog@tunnel.test");
    const open = tunnel(token, mailTarget);
    await until(() => open.frames.length >= 2, "the greeting");
    open.socket.send(new TextEncoder().encode("stall\r\n"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await flood(open, 64 * 2 ** 20);
    expect((await open.closed).code).toBe(TUNNEL_CLOSE.backlog);
  });

  it("limits tunnels a minute per user, fewer to other hosts", { timeout: 90_000 }, async () => {
    await startOfMinute();
    const { token } = await signIn("tunnel-rate@example.com");
    const opened = async () => {
      const open = tunnel(token, mailTarget);
      let code: number | undefined;
      void open.closed.then((closed) => (code = closed.code));
      await until(() => open.frames.length >= 2 || code !== undefined, "the greeting or a close");
      open.socket.close();
      return open.frames[0] === "text:open" ? "open" : code;
    };
    for (let i = 0; i < 6; i++) expect(await opened()).toBe("open");
    expect(await opened()).toBe(TUNNEL_CLOSE.rateLimited);

    await linkTestServer(token, "rate@tunnel.test");
    expect(await opened()).toBe("open");
    const other = await signIn("tunnel-rate-other@example.com");
    const theirs = tunnel(other.token, mailTarget);
    await until(() => theirs.frames.length >= 2, "the greeting");
    theirs.socket.close();
  });

  it("says when it couldn't connect", async () => {
    const { token } = await signIn("tunnel-fail@example.com");
    const { frames, closed } = tunnel(token, "nowhere.invalid:993");
    expect((await closed).code).toBe(TUNNEL_CLOSE.connectFailed);
    expect(frames).toEqual([]);
  });
});

describe("Gmail pushes next to IMAP mailboxes", () => {
  const imap = (username: string) => ({
    provider: "imap",
    imap: {
      username,
      imap: { host: "imap.gmail.test", port: 993, security: "tls" },
      smtp: { host: "smtp.gmail.test", port: 465, security: "tls" },
    },
  });
  const put = (token: string, email: string, body: unknown) =>
    call("PUT", `/v1/accounts/${encodeURIComponent(email)}`, token, body);
  const mailEvents = (events: (ReturnType<typeof readEvent> | string)[]) =>
    events.filter((e) => typeof e !== "string" && e.type === "mail");

  it("reach everyone who linked the address as Gmail, and nobody who linked it over IMAP", async () => {
    const owner = await signIn("push-owner@example.com");
    const partner = await signIn("push-partner@example.com");
    const stranger = await signIn("push-stranger@example.com");
    expect((await link(owner.token, "Shared@Gmail.test")).status).toBe(204);
    expect((await link(partner.token, "shared@gmail.test")).status).toBe(204);
    expect((await put(owner.token, "owner@fastmail.test", imap("owner"))).status).toBe(204);
    expect((await put(stranger.token, "shared@gmail.test", imap("shared"))).status).toBe(204);

    const devices = await Promise.all(
      [owner, owner, partner, stranger].map((user) => connect(user.token)),
    );
    const [ownerMac, ownerWeb, partnerMac, strangerMac] = devices;

    expect((await push({ emailAddress: "SHARED@gmail.test", historyId: "9001" })).status).toBe(204);
    const event = { type: "mail", email: "shared@gmail.test", historyId: "9001" };
    for (const device of [ownerMac, ownerWeb, partnerMac]) {
      await until(() => mailEvents(device.events).length > 0, "the mail event");
    }

    expect((await push({ emailAddress: "owner@fastmail.test", historyId: "1" })).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const device of [ownerMac, ownerWeb, partnerMac]) {
      expect(mailEvents(device.events)).toEqual([event]);
    }
    expect(mailEvents(strangerMac.events)).toEqual([]);

    expect((await listAccounts(owner.token)).map((a) => [a.email, a.provider])).toEqual([
      ["shared@gmail.test", "gmail"],
      ["owner@fastmail.test", "imap"],
    ]);
    for (const device of devices) device.socket.close();
  });

  it("stop with the Gmail link, and don't come back with an IMAP link in its place", async () => {
    const { token } = await signIn("push-relinker@example.com");
    const route = `/v1/accounts/${encodeURIComponent("relinked@gmail.test")}`;
    await link(token, "relinked@gmail.test");
    const device = await connect(token);
    expect((await call("DELETE", route, token)).status).toBe(204);
    expect((await put(token, "relinked@gmail.test", imap("relinked"))).status).toBe(204);
    await push({ emailAddress: "relinked@gmail.test", historyId: "2" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mailEvents(device.events)).toEqual([]);
    device.socket.close();
  });
});

describe("Otter identity provider", () => {
  const callback = "https://drive.otterware.app/api/auth/callback/otter";
  const verifier = "a".repeat(64);
  async function authorize(token: string, overrides: Record<string, string> = {}) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const query = new URLSearchParams({
      client_id: "otter-drive",
      redirect_uri: callback,
      response_type: "code",
      scope: "openid profile email",
      state: "drive-state",
      nonce: "drive-nonce",
      code_challenge: Buffer.from(digest).toString("base64url"),
      code_challenge_method: "S256",
      ...overrides,
    });
    const response = await fetch(`${base}/v1/auth/oauth2/authorize?${query}`, {
      headers: { cookie: `__Secure-better-auth.session_token=${token}`, accept: "text/html" },
      redirect: "manual",
    });
    // Node fetch sends Sec-Fetch-Mode: cors; the provider returns its redirect as JSON.
    if (response.status === 200) {
      const data = readRedirect(await response.json());
      expect(data.redirect).toBe(true);
      return Response.redirect(data.url!, 302);
    }
    return response;
  }
  function exchange(code: string, codeVerifier = verifier) {
    return fetch(`${base}/v1/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "otter-drive",
        grant_type: "authorization_code",
        code,
        redirect_uri: callback,
        code_verifier: codeVerifier,
      }),
    });
  }
  it("publishes discovery and keeps shared sign-in cookies away from content hosts", async () => {
    const response = await call("GET", "/v1/auth/.well-known/openid-configuration");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: "https://relay.mail.otterware.app/v1/auth",
      code_challenge_methods_supported: ["S256"],
    });
    const page = await call("GET", "/otter/sign-in");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await page.text()).toContain("Continue with Google");
  });
  it("issues a verified identity for Drive without moving the Mail user or ending their session", async () => {
    const { token, user } = await signIn("shared-identity@example.com");
    const authorization = await authorize(token);
    expect(authorization.status, await authorization.clone().text()).toBe(302);
    const redirect = new URL(authorization.headers.get("location")!);
    expect(redirect.origin + redirect.pathname).toBe(callback);
    expect(redirect.searchParams.get("state")).toBe("drive-state");
    const code = redirect.searchParams.get("code")!;
    expect(code).toBeTruthy();
    const response = await exchange(code);
    const tokens = readTokens(await response.json());
    expect(response.status, JSON.stringify(tokens)).toBe(200);
    const keys = await (await call("GET", "/v1/auth/jwks")).json();
    const { payload } = await jwtVerify(tokens.id_token, createLocalJWKSet(readKeys(keys)), {
      issuer: "https://relay.mail.otterware.app/v1/auth",
      audience: "otter-drive",
    });
    expect(payload).toMatchObject({
      sub: user.id,
      email: user.email,
      email_verified: true,
      nonce: "drive-nonce",
    });
    expect(payload.sid).toBeTypeOf("string");
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
    expect((await exchange(code)).status).toBe(400);
    // A legacy Mail client's deletion must be rejected before deleting any session.
    const deletion = await call("POST", "/v1/auth/delete-user", token, {});
    expect(deletion.status).toBe(403);
    expect(await deletion.text()).toContain("also signs in to Otter Drive");
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
    // An OAuth access token is not a Mail session and cannot read mail settings.
    expect((await call("GET", "/v1/me", tokens.access_token)).status).toBe(401);
  });
  it("rejects an unregistered redirect and a wrong PKCE verifier", async () => {
    const { token } = await signIn("pkce@example.com");
    const invalid = await authorize(token, {
      redirect_uri: "https://usercontent.otterware.app/callback",
    });
    expect(invalid.headers.get("location") ?? "").not.toContain(
      "https://usercontent.otterware.app",
    );
    expect(invalid.status).toBe(302);
    expect(invalid.headers.get("location")).toContain("/error?");
    const authorization = await authorize(token);
    const code = new URL(authorization.headers.get("location")!).searchParams.get("code")!;
    const rejected = await exchange(code, "b".repeat(64));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: "invalid_grant" });
  });
  it("keeps the legacy deletion response for a null body", async () => {
    const { token } = await signIn("delete-null@example.com");
    const response = await fetch(base + "/otter/delete-account", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: "https://relay.mail.otterware.app",
        "content-type": "application/json",
      },
      body: "null",
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong." });
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
  });

  it("requires an explicit same-origin confirmation for shared deletion", async () => {
    const { token } = await signIn("delete-origin@example.com");
    const response = await call("POST", "/otter/delete-account", token, { confirmation: "DELETE" });
    expect(response.status).toBe(403);
    expect((await call("GET", "/v1/me", token)).status).toBe(200);
  });
});

function pushRows(table: "push_devices" | "push_mailboxes", userId?: string) {
  const file = fs
    .readdirSync(persistDir, { recursive: true })
    .find((file) => String(file).includes("d1/") && String(file).endsWith(".sqlite"));
  if (!file) throw new Error("Test D1 not found");
  const db = new DatabaseSync(path.join(persistDir, String(file)), { readOnly: true });
  try {
    return db
      .prepare(`SELECT * FROM ${table}${userId ? " WHERE user_id=?" : ""}`)
      .all(...(userId ? [userId] : []));
  } finally {
    db.close();
  }
}

const pushRegistration = (token: string, mailboxes: string[]) => ({
  token,
  mailboxes,
  topic: "dev.otterware.mail.dev",
  environment: "sandbox",
  mode: "inbox",
});

describe.concurrent("notification connection failures", () => {
  async function callbackFor(token: string, email: string) {
    const response = await call("POST", "/v1/notification-connections/authorize", token, {
      email,
      returnTo: "native",
    });
    expect(response.status).toBe(200);
    const { url } = readUrl(await response.json());
    const authorization = new URL(url);
    return fetch(
      base +
        new URL(authorization.searchParams.get("redirect_uri")!).pathname +
        "?" +
        new URLSearchParams({
          state: authorization.searchParams.get("state")!,
          code: "code:" + email,
        }),
    );
  }
  async function statusFor(token: string, email: string) {
    const result = readConnections(
      await (await call("GET", "/v1/notification-connections", token)).json(),
    );
    return result.connections.find((c) => c.email === email)?.status;
  }
  it("shows a setup error when the first refreshed grant has broader Gmail permissions", async ({
    expect,
  }) => {
    const owner = await signIn("notification-scope-owner@example.com"),
      email = "notification-scope-mail@example.com";
    await link(owner.token, email);
    notificationRefreshScopes.set(
      email,
      "https://www.googleapis.com/auth/gmail.metadata https://mail.google.com/",
    );
    const result = await callbackFor(owner.token, email);
    expect(await result.text()).toContain("ottermail-notifications://complete?result=error");
    expect(await statusFor(owner.token, email)).toBe("reauthorize");
    expect(notificationReads.filter((r) => r.email === email)).toHaveLength(1);
    notificationRefreshScopes.delete(email);
  });
  it(
    "stops a connected grant if later refresh broadens its scopes",
    { timeout: 10_000 },
    async ({ expect }) => {
      const owner = await signIn("notification-later-scope-owner@example.com"),
        email = "notification-later-scope-mail@example.com";
      await link(owner.token, email);
      await connectNotificationMailbox(owner.token, email);
      const token = "9a".repeat(32);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [email]));
      notificationRefreshScopes.set(email, "https://mail.google.com/");
      await push({ emailAddress: email, historyId: "200" });
      await expect.poll(() => statusFor(owner.token, email), { timeout: 5000 }).toBe("reauthorize");
      expect(notifications.filter((n) => n.token === token)).toHaveLength(0);
      notificationRefreshScopes.delete(email);
    },
  );
  it(
    "starts a reconnected grant from the mailbox's current state",
    { timeout: 35_000 },
    async ({ expect }) => {
      const owner = await signIn("notification-reconnect-owner@example.com"),
        email = "notification-reconnect-mail@example.com",
        token = "5c".repeat(32);
      await link(owner.token, email);
      await connectNotificationMailbox(owner.token, email);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [email]));
      notificationRefreshScopes.set(email, "https://mail.google.com/");
      await push({ emailAddress: email, historyId: "100" });
      await expect.poll(() => statusFor(owner.token, email), { timeout: 5000 }).toBe("reauthorize");
      notificationRefreshScopes.delete(email);
      const old = { id: "0c0001", historyId: "300", labels: ["UNREAD", "INBOX"] };
      notificationMail.set(email, { historyId: "300", added: [old] });
      const result = await callbackFor(owner.token, email);
      expect(await result.text()).toContain("ottermail-notifications://complete?result=success");
      expect(await statusFor(owner.token, email)).toBe("ready");
      await new Promise((resolve) => setTimeout(resolve, 6000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(0);
      const fresh = { id: "0c0002", historyId: "301", labels: ["UNREAD", "INBOX"] };
      notificationMail.set(email, { historyId: "301", added: [old, fresh] });
      await push({ emailAddress: email, historyId: "301" });
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 10_000 })
        .toBe(1);
      expect(notifications.find((n) => n.token === token)!.body.otter).toMatchObject({
        messageId: "0c0002",
      });
    },
  );
  it(
    "retries a Gmail 403 rate limit after its backoff, without requiring new consent",
    { timeout: 40_000 },
    async ({ expect }) => {
      const owner = await signIn("notification-quota-owner@example.com"),
        email = "notification-quota-mail@example.com";
      await link(owner.token, email);
      notificationApiErrors.set(email, { status: 403, reason: "rateLimitExceeded" });
      const result = await callbackFor(owner.token, email);
      expect(await result.text()).toContain("ottermail-notifications://complete?result=success");
      expect(await statusFor(owner.token, email)).toBe("retry");
      await call("PUT", "/v1/push/device", owner.token, pushRegistration("ef".repeat(32), [email]));
      const reads = notificationReads.filter((r) => r.email === email).length;
      for (const historyId of ["101", "102", "103"]) await push({ emailAddress: email, historyId });
      await new Promise((resolve) => setTimeout(resolve, 4000));
      expect(notificationReads.filter((r) => r.email === email)).toHaveLength(reads);
      notificationApiErrors.delete(email);
      await expect.poll(() => statusFor(owner.token, email), { timeout: 30_000 }).toBe("ready");
    },
  );
});

describe.concurrent("iPhone push registration and lifecycle", () => {
  it(
    "watches IMAP via IDLE, verifies unread UIDs and suppresses copied/read messages",
    { timeout: 45_000 },
    async ({ expect }) => {
      notificationImapMessages.length = 0;
      const owner = await signIn("imap-push-owner@example.com"),
        address = "imap-push-mail@example.com",
        token = "78".repeat(32);
      const [host, port] = notificationImapTarget.split(":");
      const settings = {
        username: "synthetic-user",
        imap: { host: host!, port: Number(port), security: "tls" },
        smtp: { host: host!, port: 465, security: "tls" },
      };
      expect(
        (
          await call("PUT", "/v1/accounts/" + address, owner.token, {
            provider: "imap",
            imap: settings,
          })
        ).status,
      ).toBe(204);
      expect(
        (
          await call("PUT", "/v1/notification-connections/imap", owner.token, {
            email: address,
            settings,
            password: "synthetic-password",
          })
        ).status,
      ).toBe(204);
      const state = readConnections(
        await (await call("GET", "/v1/notification-connections", owner.token)).json(),
      );
      expect(state.connections[0]?.status).toBe("ready");
      expect(
        (await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address])))
          .status,
      ).toBe(204);
      await expect.poll(() => notificationImapIdle.size, { timeout: 8000 }).toBeGreaterThan(0);
      notificationImapMessages.push({
        uid: 1,
        seen: false,
        reference: "new-imap-message@fixture.test",
        date: new Date(Date.now() + 1000),
      });
      for (const socket of notificationImapIdle.keys()) socket.write("* 1 EXISTS\r\n");
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(1);
      const message = notifications.find((n) => n.token === token)!;
      expect(message.body.otter).toMatchObject({
        version: 2,
        provider: "imap",
        messageId: "1",
        folder: "INBOX",
        uidValidity: 41,
        userId: owner.user.id,
        email: address,
      });
      expect(JSON.stringify(message.body)).not.toMatch(
        /synthetic-password|reference|subject|preview|attachment|credential/,
      );
      expect(notificationImapCommands).toContain("EXAMINE");
      notificationImapMessages[0]!.seen = true;
      notificationImapMessages.push({
        uid: 2,
        seen: false,
        reference: "new-imap-message@fixture.test",
        date: new Date(),
      });
      for (const socket of notificationImapIdle.keys()) socket.write("* 2 EXISTS\r\n");
      await new Promise((resolve) => setTimeout(resolve, 8000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(1);
      await call("DELETE", "/v1/notification-connections/" + address, owner.token);
    },
  );
  it(
    "never alerts from an unverified change marker or a mailbox with no server grant",
    { timeout: 10_000 },
    async ({ expect }) => {
      const owner = await signIn("push-unverified@example.com"),
        address = "push-unverified-mail@example.com",
        token = "12".repeat(32);
      await link(owner.token, address);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address]));
      await push({ emailAddress: address, historyId: "9999999999999999999" });
      await push({ emailAddress: address, historyId: "9999999999999999999" });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(0);
      expect(notificationReads.filter((read) => read.email === address)).toHaveLength(0);
    },
  );

  it(
    "rechecks unread state before submission and never fetches content on the server",
    { timeout: 20_000 },
    async ({ expect }) => {
      const owner = await signIn("push-read-race@example.com"),
        address = "push-read-race-mail@example.com",
        token = "34".repeat(32);
      await link(owner.token, address);
      await connectNotificationMailbox(owner.token, address);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address]));
      const message = { id: "abcdef44", historyId: "200", labels: ["UNREAD", "INBOX"] };
      notificationMail.set(address, { historyId: "200", added: [message] });
      await push({ emailAddress: address, historyId: "200" });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      message.labels = ["INBOX"];
      notificationMail.set(address, { historyId: "201", added: [message] });
      await push({ emailAddress: address, historyId: "201" });
      await new Promise((resolve) => setTimeout(resolve, 6000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(0);
      const reads = notificationReads.filter(
        (read) => read.email === address && read.path.includes("/messages/"),
      );
      expect(reads.length).toBeGreaterThanOrEqual(2);
      expect(
        reads.every((read) => read.fields === "id,labelIds" && read.format === "minimal"),
      ).toBe(true);
    },
  );

  it(
    "routes confirmed Outlook arrivals through APNs with only basic mail permission",
    { timeout: 20_000 },
    async ({ expect }) => {
      const owner = await signIn("outlook-push-owner@example.com"),
        address = "outlook-push-mail@contoso.test",
        token = "56".repeat(32);
      expect(
        (
          await call("PUT", "/v1/accounts/" + encodeURIComponent(address), owner.token, {
            provider: "outlook",
            idToken: await msIdToken(address),
          })
        ).status,
      ).toBe(204);
      await connectNotificationMailbox(owner.token, address, "outlook");
      expect(
        (await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address])))
          .status,
      ).toBe(204);
      notificationOutlookMail.set(address, [
        {
          id: "immutable-new-message",
          receivedDateTime: new Date(Date.now() + 100).toISOString(),
          isRead: false,
          isDraft: false,
          parentFolderId: "folder-inbox",
        },
      ]);
      const target = readOutlookWatch(
        await (await call("POST", "/v1/outlook/watch", owner.token, { email: address })).json(),
      );
      await fetch(base + new URL(target.notificationUrl).pathname, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          value: [
            {
              clientState: target.clientState,
              changeType: "created",
              resourceData: { id: "immutable-new-message" },
            },
          ],
        }),
      });
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(1);
      const delivered = notifications.find((n) => n.token === token)!;
      expect(delivered.body.otter).toMatchObject({
        version: 2,
        userId: owner.user.id,
        email: address,
        provider: "outlook",
        messageId: "immutable-new-message",
        mode: "inbox",
      });
      expect(JSON.stringify(delivered.body)).not.toMatch(
        /subject|bodyPreview|attachments|refresh_token|access_token/,
      );
      expect(
        outlookNotificationReads.every(
          (read) => !/subject|from|body|attachment/i.test(read.select ?? ""),
        ),
      ).toBe(true);
      await call(
        "DELETE",
        "/v1/notification-connections/" + encodeURIComponent(address),
        owner.token,
      );
      expect(
        readConnections(
          await (await call("GET", "/v1/notification-connections", owner.token)).json(),
        ).connections,
      ).toHaveLength(0);
    },
  );
  it(
    "clears a Gmail alert on the iPhone it went to once the mail is read elsewhere",
    { timeout: 30_000 },
    async ({ expect }) => {
      const owner = await signIn("push-clear@example.com"),
        address = "push-clear-mail@example.com",
        token = "9a".repeat(32);
      await link(owner.token, address);
      await connectNotificationMailbox(owner.token, address);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address]));
      const message = { id: "c1ea01", historyId: "200", labels: ["UNREAD", "INBOX"] };
      notificationMail.set(address, { historyId: "200", added: [message] });
      await push({ emailAddress: address, historyId: "200" });
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(1);
      message.labels = ["INBOX"];
      notificationMail.set(address, { historyId: "201", added: [message] });
      await push({ emailAddress: address, historyId: "201" });
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(2);
      const clear = notifications.filter((n) => n.token === token)[1]!;
      expect(clear.body).toEqual({
        aps: { "content-available": 1 },
        otter: {
          version: 2,
          kind: "mail-clear",
          userId: owner.user.id,
          email: address,
          messageIds: ["c1ea01"],
        },
      });
      expect(clear.headers["apns-push-type"]).toBe("background");
      expect(Number(clear.headers["apns-expiration"])).toBeGreaterThan(Date.now() / 1000);
      notificationMail.set(address, { historyId: "202", added: [message] });
      await push({ emailAddress: address, historyId: "202" });
      await new Promise((resolve) => setTimeout(resolve, 4000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(2);
    },
  );

  it(
    "clears an Outlook alert once Graph says the message was read",
    { timeout: 30_000 },
    async ({ expect }) => {
      const owner = await signIn("outlook-clear-owner@example.com"),
        address = "outlook-clear-mail@contoso.test",
        token = "9c".repeat(32);
      await call("PUT", "/v1/accounts/" + encodeURIComponent(address), owner.token, {
        provider: "outlook",
        idToken: await msIdToken(address),
      });
      await connectNotificationMailbox(owner.token, address, "outlook");
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [address]));
      const message = {
        id: "immutable-read-later",
        receivedDateTime: new Date(Date.now() + 100).toISOString(),
        isRead: false,
        isDraft: false,
        parentFolderId: "folder-inbox",
      };
      notificationOutlookMail.set(address, [message]);
      const target = readOutlookWatch(
        await (await call("POST", "/v1/outlook/watch", owner.token, { email: address })).json(),
      );
      const notify = (changeType: string) =>
        fetch(base + new URL(target.notificationUrl).pathname, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            value: [
              { clientState: target.clientState, changeType, resourceData: { id: message.id } },
            ],
          }),
        });
      await notify("created");
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(1);
      message.isRead = true;
      await notify("updated");
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 12_000 })
        .toBe(2);
      expect(notifications.filter((n) => n.token === token)[1]!.body.otter).toEqual({
        version: 2,
        kind: "mail-clear",
        userId: owner.user.id,
        email: address,
        messageIds: ["immutable-read-later"],
      });
    },
  );

  it("requires a session, linked Gmail ownership, allowed topic/environment and metadata-only input", async ({
    expect,
  }) => {
    const owner = await signIn("native-push-owner@example.com");
    const stranger = await signIn("native-push-stranger@example.com");
    await link(owner.token, "native-inbox@example.com");
    const body = pushRegistration("a".repeat(64), ["native-inbox@example.com"]);
    expect((await call("PUT", "/v1/push/device", undefined, body)).status).toBe(401);
    expect((await call("PUT", "/v1/push/device", stranger.token, body)).status).toBe(403);
    expect(
      (await call("PUT", "/v1/push/device", owner.token, { ...body, environment: "production" }))
        .status,
    ).toBe(400);
    expect(
      (await call("PUT", "/v1/push/device", owner.token, { ...body, subject: "private" })).status,
    ).toBe(400);
    expect((await call("PUT", "/v1/push/device", owner.token, body)).status).toBe(204);
    expect(pushRows("push_devices", owner.user.id)).toHaveLength(1);
    await call("DELETE", "/v1/push/device", stranger.token);
    expect(pushRows("push_devices", owner.user.id)).toHaveLength(1);
    await call("DELETE", "/v1/push/device", owner.token);
    expect(pushRows("push_devices", owner.user.id)).toHaveLength(0);
    expect(pushRows("push_mailboxes", owner.user.id)).toHaveLength(0);
  });

  it("rotates tokens and transfers a phone to another account without retaining the old owner's routes", async ({
    expect,
  }) => {
    const first = await signIn("push-transfer-first@example.com");
    const second = await signIn("push-transfer-second@example.com");
    await link(first.token, "push-transfer-a@example.com");
    await link(second.token, "push-transfer-b@example.com");
    const token = "b".repeat(64),
      rotated = "c".repeat(64);
    await call(
      "PUT",
      "/v1/push/device",
      first.token,
      pushRegistration(token, ["push-transfer-a@example.com"]),
    );
    await call(
      "PUT",
      "/v1/push/device",
      first.token,
      pushRegistration(rotated, ["push-transfer-a@example.com"]),
    );
    expect(pushRows("push_devices", first.user.id).map((row) => row.token)).toEqual([rotated]);
    await call(
      "PUT",
      "/v1/push/device",
      second.token,
      pushRegistration(rotated, ["push-transfer-b@example.com"]),
    );
    expect(pushRows("push_devices", first.user.id)).toHaveLength(0);
    expect(pushRows("push_mailboxes", first.user.id)).toHaveLength(0);
    expect(pushRows("push_devices", second.user.id)).toHaveLength(1);
  });

  it(
    "unlinks routes and removes registrations on sign-out, remote revocation, and account deletion",
    { timeout: 15_000 },
    async ({ expect }) => {
      const owner = await signIn("push-cleanup@example.com", "push-cleanup-sub");
      const other = await signIn("push-cleanup@example.com", "push-cleanup-sub");
      await link(owner.token, "push-cleanup-mail@example.com");
      await call(
        "PUT",
        "/v1/push/device",
        other.token,
        pushRegistration("d".repeat(64), ["push-cleanup-mail@example.com"]),
      );
      await call("DELETE", "/v1/accounts/push-cleanup-mail@example.com", owner.token);
      expect(pushRows("push_mailboxes", owner.user.id)).toHaveLength(0);
      await link(owner.token, "push-cleanup-mail@example.com");
      await call(
        "PUT",
        "/v1/push/device",
        other.token,
        pushRegistration("d".repeat(64), ["push-cleanup-mail@example.com"]),
      );
      const sessions = readSessions(
        await (await call("GET", "/v1/auth/list-sessions", owner.token)).json(),
      );
      const target = sessions.find((s) => s.token !== owner.token.split(".")[0])!;
      expect(
        (await call("POST", "/v1/auth/revoke-session", owner.token, { token: target.token }))
          .status,
      ).toBe(200);
      expect(pushRows("push_devices", owner.user.id)).toHaveLength(0);
      expect(
        (await call("PUT", "/v1/push/device", other.token, pushRegistration("d".repeat(64), [])))
          .status,
      ).toBe(401);
      await call(
        "PUT",
        "/v1/push/device",
        owner.token,
        pushRegistration("e".repeat(64), ["push-cleanup-mail@example.com"]),
      );
      await call("POST", "/v1/auth/sign-out", owner.token, {});
      expect(pushRows("push_devices", owner.user.id)).toHaveLength(0);
      const deleting = await signIn("push-deletion@example.com");
      await link(deleting.token, "push-deletion-mail@example.com");
      await call(
        "PUT",
        "/v1/push/device",
        deleting.token,
        pushRegistration("f".repeat(64), ["push-deletion-mail@example.com"]),
      );
      await call("POST", "/v1/auth/delete-user", deleting.token, {});
      expect(pushRows("push_devices", deleting.user.id)).toHaveLength(0);
      expect(pushRows("push_mailboxes", deleting.user.id)).toHaveLength(0);
    },
  );

  it(
    "coalesces bursts/repeated deliveries in the real UserHub and obeys Off before delivery",
    { timeout: 40_000 },
    async ({ expect }) => {
      const owner = await signIn("push-delivery@example.com");
      const email = "push-delivery-mail@example.com",
        token = "ab".repeat(32);
      apnsDelays.set(token, 1500);
      await link(owner.token, email);
      await connectNotificationMailbox(owner.token, email);
      await call("PUT", "/v1/push/device", owner.token, pushRegistration(token, [email]));
      notificationMail.set(email, {
        historyId: "200",
        added: [{ id: "abc123", historyId: "200", labels: ["UNREAD", "INBOX"] }],
      });
      await push({ emailAddress: email, historyId: "9007199254740993" });
      await push({ emailAddress: email, historyId: "9007199254740994" });
      await push({ emailAddress: email, historyId: "9007199254740994" });
      await push({ emailAddress: email, historyId: "9007199254740992" });
      await expect
        .poll(() => notifications.filter((n) => n.token === token).length, { timeout: 10_000 })
        .toBe(1);
      await push({ emailAddress: email, historyId: "9007199254740995" });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(notifications.filter((n) => n.token === token)).toHaveLength(1);
      apnsDelays.delete(token);
      const delivered = notifications.find((n) => n.token === token)!;
      expect(delivered.body.otter).toMatchObject({
        version: 2,
        userId: owner.user.id,
        email,
        mode: "inbox",
        provider: "gmail",
        messageId: "abc123",
      });
      expect(delivered.headers["apns-topic"]).toBe("dev.otterware.mail.dev");
      expect(JSON.stringify(delivered.body)).not.toMatch(
        /subject|snippet|access_token|refresh_token|badge/,
      );
      const off = await signIn("push-off@example.com");
      const offEmail = "push-off-mail@example.com",
        offToken = "cd".repeat(32);
      await link(off.token, offEmail);
      await connectNotificationMailbox(off.token, offEmail);
      await call("PUT", "/v1/push/device", off.token, pushRegistration(offToken, [offEmail]));
      notificationMail.set(offEmail, {
        historyId: "200",
        added: [{ id: "def123", historyId: "200", labels: ["UNREAD", "INBOX"] }],
      });
      await push({ emailAddress: offEmail, historyId: "10" });
      await setPreference(off.token, "settings:notificationsMode", "off");
      // Without Off this arrives in about 7 seconds: the mailbox's 2s check, then 5s of coalescing.
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      expect(notifications.filter((n) => n.token === offToken)).toHaveLength(0);
    },
  );
});

describe("Otter Drive's changes", () => {
  async function drivePush(
    claims: Record<string, unknown>,
    { issuer = driveOrigin, audience = "otter-relay" } = {},
  ) {
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1m")
      .sign(signingKey);
    return call("POST", "/push/drive", token);
  }

  it("tells each device of the accounts Drive names, and no one else", async () => {
    const named = await signIn("drive-named@example.com", "drive-named-sub");
    const other = await signIn("drive-other@example.com", "drive-other-sub");
    const device = await connect(named.token);
    const bystander = await connect(other.token);
    const response = await drivePush({ event: "otter.drive.changed", users: [named.user.id] });
    expect(response.status).toBe(204);
    await until(() => device.events.length > 0, "the drive event");
    expect(device.events).toEqual([{ type: "drive", email: "" }]);
    expect(bystander.events).toEqual([]);
    device.socket.close();
    bystander.socket.close();
  });

  it("refuses what Drive didn't sign for the relay", async () => {
    const claims = { event: "otter.drive.changed", users: ["someone"] };
    expect((await call("POST", "/push/drive")).status).toBe(401);
    expect((await drivePush(claims, { audience: driveOrigin })).status).toBe(401);
    expect((await drivePush(claims, { issuer: "https://elsewhere.test" })).status).toBe(401);
    expect((await drivePush({ event: "otter.drive.other", users: ["someone"] })).status).toBe(400);
  });
});
