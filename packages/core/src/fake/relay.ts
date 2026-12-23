import { captureContext } from "@otter/runtime/scope";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { mutationSchema } from "@otter/runtime/identity/outbox";
import * as Effect from "effect/Effect";
import {
  AGENT_SYNC_PAGE,
  applyMutation,
  prefixEnd,
  type AgentChange,
  type AgentMutation,
  type AgentStore,
  type AgentSyncRequest,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import type {
  AccountingSessionResponse,
  DriveSessionResponse,
  ListAccountsResponse,
  MeResponse,
  CalendarWatchResponse,
  OutlookWatchResponse,
  RelayUser,
} from "@otter/contracts/relay";

import type { Platform, RelaySocket } from "@otter/runtime/platform";
import * as accountStore from "@otter/runtime/connections/account-store";
import type { MailAccount } from "@otter/contracts/mail-model";
import { seedAgents } from "./chats.ts";

export const FAKE_RELAY_URL = "https://relay.demo.invalid";

export const DRIVE_TOKEN = "demo-drive";
const ACCOUNTING_TOKEN = "demo-accounting";

export const DEMO_USER: RelayUser = {
  id: "demo-user",
  email: "demo@otter.example",
  name: "Robin Otter",
  picture: null,
};

export const DEMO_ID_TOKEN = "demo-otter-id-token";
const SESSION_TOKEN = "demo";

const STATE_FILE = "demo-relay.json";
const STATE_VERSION = 5;

const SEED_PREFERENCES: AgentMutation[] = [
  {
    op: "pref.set",
    name: "mail:custom-mailboxes",
    value: JSON.stringify([
      { id: "c_demo_combined", name: "Combined", mailboxes: "all" },
      {
        id: "c_demo_office",
        name: "Office",
        color: "#5856d6",
        mailboxes: ["sam@acme.example", "jordan.lee@contoso.example"],
      },
    ]),
  },
];

type State = {
  version: number;
  head: number;
  entries: Record<string, { value: unknown; version: number }>;
  clients: Record<string, number>;
  signedOut?: boolean;
};
const isState = S.is(
  S.Struct({
    version: S.Literal(STATE_VERSION),
    head: S.Finite,
    entries: S.Record(recordKey, S.Unknown),
    clients: S.Record(recordKey, S.Finite),
  }),
);
const readState = S.decodeUnknownOption(S.declare((value): value is State => isState(value)));

const MINUTE = 60_000;

const session = (device: { token: string; userAgent: string; updatedAt: number }) => ({
  id: `session-${device.token}`,
  userId: DEMO_USER.id,
  createdAt: new Date(device.updatedAt - 30 * 24 * 60 * MINUTE).toISOString(),
  expiresAt: new Date(device.updatedAt + 30 * 24 * 60 * MINUTE).toISOString(),
  ...device,
  updatedAt: new Date(device.updatedAt).toISOString(),
});

const authUser = {
  id: DEMO_USER.id,
  email: DEMO_USER.email,
  name: DEMO_USER.name,
  image: DEMO_USER.picture,
  emailVerified: true,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

export const readSyncRequest = S.decodeUnknownSync(
  S.Struct({
    client: S.String,
    since: S.Finite,
    mutations: S.mutable(S.Array(S.Struct({ id: S.Finite, mutation: mutationSchema }))),
  }),
);
const readAuth = S.decodeUnknownSync(
  S.Struct({ idToken: S.optional(S.Unknown), token: S.optional(S.Unknown) }),
);
const hasToken = S.is(S.Struct({ token: S.String }));

const relayAccount = (account: MailAccount) => ({
  email: account.email,
  provider: account.provider ?? "gmail",
  imap: account.imap ?? null,
});

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export class FakeRelaySocket extends EventTarget implements RelaySocket {
  readyState: number = WebSocket.CONNECTING;

  constructor() {
    super();
    setTimeout(() => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.readyState = WebSocket.OPEN;
      this.dispatchEvent(new Event("open"));
    }, 50);
  }

  send(data: string): void {
    if (data === "ping") {
      setTimeout(
        () => this.dispatchEvent(Object.assign(new Event("message"), { data: "pong" })),
        20,
      );
    }
  }

  close(code = 1000): void {
    if (this.readyState >= WebSocket.CLOSING) return;
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}

export async function installFakeRelay(
  {
    files,
    appVersion,
    deviceName,
    relaySession,
  }: Pick<Platform, "files" | "deviceName" | "appVersion" | "relaySession">,
  next: typeof globalThis.fetch = globalThis.fetch,
): Promise<typeof globalThis.fetch> {
  let otherDevices = [
    {
      token: "demo-mac",
      userAgent: `Otter Mail/0.13.53 (${encodeURIComponent("Robin's MacBook Pro")})`,
      updatedAt: Date.now() - 12 * MINUTE,
    },
    {
      token: "demo-iphone",
      userAgent: `Otter Mail/1.8.0 (${encodeURIComponent("Robin's iPhone")})`,
      updatedAt: Date.now() - 26 * 60 * MINUTE,
    },
  ];
  const bytes = await files.read(STATE_FILE);
  const saved = bytes
    ? Option.getOrNull(readState(JSON.parse(new TextDecoder().decode(bytes))))
    : null;
  const state: State = saved ?? {
    version: STATE_VERSION,
    head: 0,
    entries: {},
    clients: {},
  };
  if (!saved) {
    const seeded = store();
    for (const mutation of [...SEED_PREFERENCES, ...seedAgents(Date.now())])
      Effect.runSync(applyMutation(seeded, mutation));
    await files.write(STATE_FILE, JSON.stringify(state));
  }

  function thisDevice() {
    return {
      token: SESSION_TOKEN,
      userAgent: deviceName
        ? `Otter Mail/${appVersion} (${encodeURIComponent(deviceName)})`
        : (globalThis.navigator?.userAgent ?? ""),
      updatedAt: Date.now(),
    };
  }

  async function answerAuth(
    route: string,
    body: Record<string, unknown>,
  ): Promise<Response | null> {
    const signedIn = () => (state.signedOut ? json({ message: "Unauthorized" }, 401) : null);
    const setSignedOut = (out: boolean) => {
      state.signedOut = out;
      return files.write(STATE_FILE, JSON.stringify(state));
    };
    switch (route) {
      case "POST /v1/auth/sign-in/social": {
        const idToken = hasToken(body.idToken) ? body.idToken.token : undefined;
        if (idToken !== DEMO_ID_TOKEN) return json({ message: "Invalid ID token" }, 401);
        await setSignedOut(false);
        return new Response(
          JSON.stringify({ redirect: false, token: SESSION_TOKEN, user: authUser }),
          { headers: { "Content-Type": "application/json", "set-auth-token": SESSION_TOKEN } },
        );
      }
      case "POST /v1/auth/sign-out":
        await setSignedOut(true);
        return json({ success: true });
      case "GET /v1/auth/get-session":
        return signedIn() ?? json({ session: session(thisDevice()), user: authUser });
      case "GET /v1/auth/list-sessions":
        return signedIn() ?? json([thisDevice(), ...otherDevices].map(session));
      case "POST /v1/auth/revoke-session":
        otherDevices = otherDevices.filter((d) => d.token !== body.token);
        if (body.token === SESSION_TOKEN) await setSignedOut(true);
        return signedIn() ?? json({ status: true });
      case "POST /v1/auth/delete-user":
        await setSignedOut(true);
        return json({ success: true, message: "User deleted" });
      default:
        return null;
    }
  }

  let saving: ReturnType<typeof setTimeout> | null = null;

  function save(): void {
    saving ??= setTimeout(() => {
      saving = null;
      void files.write(STATE_FILE, JSON.stringify(state));
    }, 200);
  }

  function store(): AgentStore {
    const keysIn = (prefix: string) =>
      Object.keys(state.entries).filter((key) => key >= prefix && key < prefixEnd(prefix));
    return {
      get: (key) => Effect.sync(() => state.entries[key]?.value),
      set: (key, value) =>
        Effect.sync(() => {
          state.entries[key] = { value, version: ++state.head };
        }),
      turns: (chat) =>
        Effect.sync(() => keysIn(`turn/${chat}/`).map((key) => state.entries[key]!.value)),
      removeTurns: (chat) =>
        Effect.sync(() => {
          for (const key of keysIn(`turn/${chat}/`)) delete state.entries[key];
        }),
      deviceKeys: (agent) => Effect.sync(() => keysIn(`agent-device/${agent}/`)),
      secretKeys: (agent) => Effect.sync(() => keysIn(`secret/${agent}/`)),
    };
  }
  function sync(request: AgentSyncRequest): AgentSyncResponse {
    const last = state.clients[request.client] ?? 0;
    const agents = store();
    for (const { id, mutation } of request.mutations) {
      if (id > last) Effect.runSync(applyMutation(agents, mutation));
    }
    state.clients[request.client] = Math.max(last, ...request.mutations.map((m) => m.id));
    if (request.mutations.length > 0) save();
    const rows = Object.entries(state.entries)
      .filter(([, entry]) => entry.version > request.since)
      .sort(([, a], [, b]) => a.version - b.version);
    const page = rows.slice(0, AGENT_SYNC_PAGE);
    const changes: AgentChange[] = page.map(([key, { value }]) => ({ key, value }));
    const more = rows.length > page.length;
    return {
      version: more ? page.at(-1)![1].version : state.head,
      lastMutationId: state.clients[request.client]!,
      changes,
      more,
    };
  }

  async function answerRelay(url: URL, method: string, rawBody: unknown): Promise<Response> {
    const body: unknown = typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : {};
    const route = `${method} ${url.pathname}`;
    if (url.pathname.startsWith("/v1/auth/"))
      return (await answerAuth(route, readAuth(body))) ?? json({}, 404);
    if (route === "GET /v1/me") {
      if (state.signedOut) return json({ error: "Not signed in." }, 401);
      return json({
        user: DEMO_USER,
        pushTopic: "projects/otter-demo/topics/gmail",
      } satisfies MeResponse);
    }
    if (route === "POST /v1/drive/session") {
      if (state.signedOut) return json({ error: "Not signed in." }, 401);
      return json({
        token: DRIVE_TOKEN,
        expiresAt: Date.now() + 30 * 24 * 3_600_000,
      } satisfies DriveSessionResponse);
    }
    if (route === "POST /v1/accounting/session") {
      if (state.signedOut) return json({ error: "Not signed in." }, 401);
      return json({
        token: ACCOUNTING_TOKEN,
        expiresAt: Date.now() + 3_600_000,
      } satisfies AccountingSessionResponse);
    }
    if (route === "GET /v1/accounts") {
      const accounts = (
        await Effect.runPromiseWith(captureContext())(accountStore.listSignIns())
      ).map(relayAccount);
      return json({ accounts } satisfies ListAccountsResponse);
    }
    if (url.pathname.startsWith("/v1/accounts/") && (method === "PUT" || method === "DELETE")) {
      return json(null, 204);
    }
    if (route === "POST /v1/agent-sync") return json(sync(readSyncRequest(body)));
    if (route === "GET /v1/agent-channels") return json({ channels: [] });
    if (route === "POST /v1/outlook/watch") {
      return json({
        notificationUrl: `${FAKE_RELAY_URL}/v1/outlook/notify`,
        clientState: "demo",
      } satisfies OutlookWatchResponse);
    }
    if (route === "POST /v1/calendar/watch") {
      return json({
        notificationUrl: `${FAKE_RELAY_URL}/push/calendar`,
        token: "demo",
      } satisfies CalendarWatchResponse);
    }
    return json({ error: "The made-up relay doesn't do that." }, 404);
  }

  if (relaySession !== "cookie") state.signedOut = false;
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    if (url.origin !== FAKE_RELAY_URL) return next(input, init);
    const response = await answerRelay(
      url,
      (init?.method ?? request?.method ?? "GET").toUpperCase(),
      init?.body,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    return response;
  };
}
