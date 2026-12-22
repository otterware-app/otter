import { createServer, type Server } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { getAuthStateVerificationIdentifier } from "better-auth";
import * as S from "effect/Schema";
import { idToken, keySet } from "./mail.ts";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, jwtVerify } from "jose";
import { beforeAll, afterAll, it, expect } from "vite-plus/test";
import { MICROSOFT_CONSUMER_TENANT } from "@otter/contracts";

const readUrl = S.decodeUnknownSync(S.Struct({ url: S.String }));
const readToken = S.decodeUnknownSync(S.Struct({ token: S.String }));
const readSignIn = S.decodeUnknownSync(
  S.Struct({
    token: S.String,
    user: S.Struct({ id: S.String, email: S.String }),
  }),
);
const readSession = S.decodeUnknownSync(
  S.NullOr(
    S.Struct({
      user: S.Struct({ id: S.String, emailVerified: S.Boolean }),
    }),
  ),
);
const readMailSession = S.decodeUnknownSync(
  S.NullOr(
    S.Struct({
      user: S.Struct({ id: S.String, signInMethods: S.Array(S.String) }),
    }),
  ),
);
const readIdToken = S.decodeUnknownSync(idToken);
const readKeySet = S.decodeUnknownSync(keySet);
const readLifecycle = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      user: S.optional(S.String),
      drive: S.optional(S.String),
      path: S.optional(S.String),
    }),
  ),
);
const readEmail = S.decodeUnknownSync(
  S.Struct({
    to: S.mutable(S.Array(S.String)),
    subject: S.String,
    text: S.String,
    html: S.String,
  }),
);

const accounts = "https://accounts.otterware.app";
const mail = "https://relay.mail.otterware.app";
const app = "https://mail.otterware.app";
const otterRelay = "https://relay.otterware.app";
const otterApp = "https://otter.otterware.app";
const secret = "test-secret-that-is-long-enough-for-better-auth";
let runtime: Miniflare;
let google: Server;
let privateKey: CryptoKey;
let microsoftKey: CryptoKey;
let sequence = 0;
const lifecycle: string[] = [];
const googleCodes = new Map<string, string>();
const microsoftCodes = new Map<string, string>();
const emails: { to: string[]; subject: string; text: string; html: string }[] = [];

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "google", alg: "RS256" };
  const microsoftPair = await generateKeyPair("RS256");
  microsoftKey = microsoftPair.privateKey;
  const microsoftJwk = {
    ...(await exportJWK(microsoftPair.publicKey)),
    kid: "microsoft",
    alg: "RS256",
  };
  google = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const googlePort = (google.address() as { port: number }).port;
  const accountsWorker = (
    name: string,
    extra: Record<string, string>,
    db: object = { d1Databases: { DB: "identity" } },
  ) => ({
    name,
    modules: true,
    script: bundle.outputFiles[0]!.text,
    compatibilityDate: "2026-09-01",
    compatibilityFlags: ["nodejs_compat"],
    ...db,
    serviceBindings: {
      MAIL: { name: "mail", entrypoint: "Lifecycle" },
      ...("serviceBindings" in db ? (db.serviceBindings as object) : {}),
    },
    outboundService: async (request: Request) => {
      if (request.url === "https://www.googleapis.com/oauth2/v3/certs")
        return Response.json({ keys: [jwk] });
      if (request.url === "https://oauth2.googleapis.com/token") {
        const body = new URLSearchParams(await request.text());
        const token = googleCodes.get(body.get("code") ?? "");
        expect(body.get("client_id")).toBe("new-google-web");
        expect(body.get("client_secret")).toBe("new-test-secret");
        expect(body.get("redirect_uri")).toBe(`${mail}/v1/auth/callback/google`);
        expect(body.get("code_verifier")).toBeTruthy();
        return token
          ? Response.json({
              access_token: "fake-google-access",
              token_type: "Bearer",
              expires_in: 3600,
              id_token: token,
            })
          : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (request.url === "https://login.microsoftonline.com/common/discovery/v2.0/keys")
        return Response.json({ keys: [microsoftJwk] });
      if (request.url === "https://login.microsoftonline.com/common/oauth2/v2.0/token") {
        const body = new URLSearchParams(await request.text());
        const token = microsoftCodes.get(body.get("code") ?? "");
        expect(body.get("client_id")).toBe("microsoft-test");
        expect(body.get("client_secret")).toBe("microsoft-secret");
        expect(body.get("redirect_uri")).toBe(`${accounts}/v1/auth/callback/microsoft`);
        return token
          ? Response.json({
              access_token: "fake-microsoft-access",
              token_type: "Bearer",
              expires_in: 3600,
              id_token: token,
            })
          : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (request.url === "https://api.resend.com/emails") {
        expect(request.headers.get("authorization")).toBe("Bearer re_test");
        emails.push(readEmail(await request.json()));
        return Response.json({ id: `email-${emails.length}` });
      }
      if (new URL(request.url).origin === "https://drive.otterware.app") {
        lifecycle.push(
          JSON.stringify({ drive: await request.text(), path: new URL(request.url).pathname }),
        );
        return new Response(null, { status: 204 });
      }
      return fetch(request.url, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: request.body ? await request.arrayBuffer() : undefined,
      });
    },
    bindings: {
      BETTER_AUTH_URL: accounts,
      MAIL_AUTH_URL: mail,
      APP_ORIGIN: app,
      DRIVE_ORIGIN: "https://drive.otterware.app",
      SITE_ORIGIN: "https://otterware.app",
      COOKIE_DOMAIN: "mail.otterware.app",
      MAIL_HOSTS: JSON.stringify({ [otterRelay]: { app: otterApp } }),
      BETTER_AUTH_SECRET: secret,
      GOOGLE_CLIENT_ID: "google-test",
      GOOGLE_WEB_CLIENT_ID: "google-test",
      GOOGLE_WEB_CLIENT_SECRET: "test",
      GOOGLE_AUTH_CLIENT_ID: "new-google-web",
      GOOGLE_AUTH_CLIENT_SECRET: "new-test-secret",
      GOOGLE_LEGACY_CLIENT_IDS: "legacy-google-native",
      GOOGLE_CALENDAR_CLIENT_ID: "calendar-google",
      GOOGLE_OTTERWARE_CLIENT_ID: "suite-google",
      GOOGLE_JWKS_URL: `http://127.0.0.1:${googlePort}/jwks`,
      ...extra,
    },
  });
  const bundle = await build({
    entryPoints: ["src/worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "es2023",
    external: ["cloudflare:workers", "node:*"],
    conditions: ["workerd", "worker", "browser"],
  });
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "test",
          modules: true,
          compatibilityDate: "2026-09-01",
          serviceBindings: { ACCOUNTS: "accounts", MAIL: "mail", PLAIN: "plain" },
          script: `export default { fetch(request, env) {
            const headers = new Headers(request.headers);
            const origin = headers.get('x-test-origin');
            if (origin) headers.set('origin', origin);
            headers.delete('x-test-origin');
            if (headers.has('x-test-mode')) headers.set('sec-fetch-mode', headers.get('x-test-mode'));
            headers.delete('x-test-mode');
            const target = headers.get('x-test-legacy') ? env.MAIL : headers.get('x-test-plain') ? env.PLAIN : env.ACCOUNTS;
            headers.delete('x-test-legacy');
            headers.delete('x-test-plain');
            return target.fetch(new Request(request, { headers }));
          } };`,
        },
        accountsWorker("accounts", {
          MICROSOFT_CLIENT_ID: "microsoft-test",
          MICROSOFT_CLIENT_SECRET: "microsoft-secret",
          RESEND_API_KEY: "re_test",
          EMAIL_FROM: "Otterware <noreply@otterware.app>",
        }),
        // The same Worker without Microsoft or email configured.
        accountsWorker("plain", {}),
        // An isolate that hasn't started Better Auth yet, whose first database read is slow.
        accountsWorker(
          "fresh",
          {},
          { serviceBindings: { DB: { name: "slow-db", entrypoint: "SlowD1" } } },
        ),
        {
          name: "slow-db",
          modules: true,
          compatibilityDate: "2026-09-01",
          d1Databases: { DB: "identity" },
          script: `
      import { WorkerEntrypoint, RpcTarget } from 'cloudflare:workers';
      let slow = true;
      const wait = () => slow && ((slow = false), scheduler.wait(500));
      class Statement extends RpcTarget {
        constructor(db, sql, params = []) { super(); this.db = db; this.sql = sql; this.params = params; }
        bind(...params) { return new Statement(this.db, this.sql, params); }
        statement() { return this.db.prepare(this.sql).bind(...this.params); }
        async all() { await wait(); return this.statement().all(); }
        async raw(options) { await wait(); return this.statement().raw(options); }
        async run() { await wait(); return this.statement().run(); }
      }
      export class SlowD1 extends WorkerEntrypoint {
        prepare(sql) { return new Statement(this.env.DB, sql); }
      }
      export default { fetch: () => new Response(null) };
    `,
        },
        {
          name: "mail",
          modules: true,
          compatibilityDate: "2026-09-01",
          serviceBindings: {
            ACCOUNTS: { name: "accounts", entrypoint: "MailIdentity" },
            FRESH: { name: "fresh", entrypoint: "MailIdentity" },
            RECORD: async (req) => {
              lifecycle.push(await req.text());
              return new Response(null);
            },
          },
          script: `
      import { WorkerEntrypoint } from 'cloudflare:workers';
      export class Lifecycle extends WorkerEntrypoint {
        async disconnect(user, session) { await this.env.RECORD.fetch('http://record/', { method: 'POST', body: JSON.stringify({ user, session }) }); }
        async deleteUser(user) { await this.disconnect(user); }
      }
      export default { async fetch(request, env) {
        const path = new URL(request.url).pathname;
        if (path === '/session') return Response.json(await env.ACCOUNTS.getSession(Object.fromEntries(request.headers)));
        if (path === '/fresh/session') return Response.json(await env.FRESH.getSession(Object.fromEntries(request.headers)));
        // A client that hangs up: the request ends while its session check is still running.
        if (path === '/fresh/abandon') { env.FRESH.getSession(Object.fromEntries(request.headers)).catch(() => {}); await scheduler.wait(100); return new Response(null, { status: 202 }); }
        return env.ACCOUNTS.fetch(request);
      } };
    `,
        },
      ],
    }),
  );
  const db = await runtime.getD1Database("DB", "accounts");
  for (const name of readdirSync("migrations").sort()) {
    const statements = readFileSync(`migrations/${name}`, "utf8")
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}, 60_000);

afterAll(async () => {
  await runtime?.dispose();
  google?.close();
});

async function request(path: string, init?: RequestInit, legacy: boolean | string = false) {
  const worker = await runtime.getWorker("test");
  const headers = new Headers(init?.headers);
  if (headers.has("origin")) {
    headers.set("x-test-origin", headers.get("origin")!);
    headers.delete("origin");
  }
  if (headers.has("sec-fetch-mode")) headers.set("x-test-mode", headers.get("sec-fetch-mode")!);
  if (legacy) headers.set("x-test-legacy", "1");
  const host = typeof legacy === "string" ? legacy : legacy ? mail : accounts;
  return worker.fetch(`${host}${path}`, {
    redirect: "manual",
    ...init,
    headers: Object.fromEntries(headers),
  } as Parameters<typeof worker.fetch>[1]);
}
function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}
type TestResponse = Awaited<ReturnType<typeof request>>;
function cookies(response: TestResponse) {
  return response.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
}
async function signIn(
  legacy: boolean | string = false,
  email = `test-${++sequence}@otter.example`,
  audience = "google-test",
) {
  const token = await new SignJWT({ email, email_verified: true, name: "Example" })
    .setProtectedHeader({ alg: "RS256", kid: "google" })
    .setIssuer("https://accounts.google.com")
    .setAudience(audience)
    .setSubject(email)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
  const response = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", idToken: { token } }),
    legacy,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return {
    response,
    cookie: cookies(response),
    ...readSignIn(await response.json()),
  };
}
async function redirect(response: TestResponse) {
  if (response.status === 200) return readUrl(await response.json()).url;
  expect(response.status, await response.clone().text()).toBe(302);
  return response.headers.get("location")!;
}

it("preserves the account and existing sessions across Google OAuth projects", async () => {
  const original = await signIn(true, "project-migration@otter.example", "legacy-google-native");
  const current = await signIn(false, original.user.email, "new-google-web");
  expect(current.user.id).toBe(original.user.id);
  const calendar = await signIn(false, original.user.email, "calendar-google");
  expect(calendar.user.id).toBe(original.user.id);
  const session = await request(
    "/session",
    { headers: { authorization: `Bearer ${original.token}` } },
    true,
  );
  expect(await session.json()).toMatchObject({ user: { id: original.user.id } });
});

it("publishes the neutral issuer without public RPC routes", async () => {
  const config = await (await request("/v1/auth/.well-known/openid-configuration")).json();
  expect(config).toMatchObject({
    issuer: `${accounts}/v1/auth`,
    code_challenge_methods_supported: ["S256"],
  });
  expect((await request("/mail/start", json({}))).status).toBe(404);
});

it.each([
  [accounts, "__Host-otter-accounts.session_token", undefined],
  [mail, "__Secure-better-auth.session_token", "Domain=mail.otterware.app"],
  [otterRelay, "__Secure-better-auth.session_token", undefined],
] as const)("keeps the session cookie scoped to %s for 90 days", async (host, name, domain) => {
  const { response } = await signIn(host === accounts ? false : host);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(name + "="));
  const attributes = cookie?.split("; ").slice(1);
  expect(attributes).toEqual(
    expect.arrayContaining(["Max-Age=7776000", "Path=/", "HttpOnly", "Secure", "SameSite=Lax"]),
  );
  expect(attributes?.find((value) => value.startsWith("Domain="))).toBe(domain);
});

it("keeps native Mail credentials and user IDs compatible", async () => {
  const native = await signIn(true, "existing@otter.example");
  const session = await request(
    "/session",
    { headers: { authorization: `Bearer ${native.token}` } },
    true,
  );
  expect(await session.json()).toMatchObject({ user: { id: native.user.id } });
  const browser = await signIn(false, "existing@otter.example");
  expect(browser.user.id).toBe(native.user.id);
  expect(
    await (await request("/session", { headers: { cookie: native.cookie } }, true)).json(),
  ).toMatchObject({ user: { id: native.user.id } });
});

it("checks a Mail session without reading the OAuth resource table each time", async () => {
  const native = await signIn(true, "resource-free@otter.example");
  const session = () =>
    request("/session", { headers: { authorization: `Bearer ${native.token}` } }, true);
  expect(await (await session()).json()).toMatchObject({ user: { id: native.user.id } });
  const db = await runtime.getD1Database("DB", "accounts");
  await db.exec("ALTER TABLE oauth_resource RENAME COLUMN identifier TO identifier_hidden");
  try {
    expect(await (await session()).json()).toMatchObject({ user: { id: native.user.id } });
  } finally {
    await db.exec("ALTER TABLE oauth_resource RENAME COLUMN identifier_hidden TO identifier");
  }
});

it("checks a Mail session after an earlier check's request ended mid-check", async () => {
  const native = await signIn(true, "abandoned-check@otter.example");
  const headers = { authorization: `Bearer ${native.token}` };
  expect((await request("/fresh/abandon", { headers }, true)).status).toBe(202);
  const session = await Promise.race([
    request("/fresh/session", { headers }, true).then((r) => r.json()),
    new Promise((resolve) => setTimeout(resolve, 2000, "never settled")),
  ]);
  expect(session).toMatchObject({ user: { id: native.user.id } });
});

it("uses central OIDC for Mail browser sign-in and validates state before issuing a Mail cookie", async () => {
  const signed = await signIn();
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/app` }, { origin: app }),
    true,
  );
  expect(started.status, await started.clone().text()).toBe(200);
  const stateCookies = cookies(started);
  const url = new URL(readUrl(await started.json()).url);
  expect(url.origin).toBe(accounts);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const authorized = await request(`${url.pathname}${url.search}`, {
    headers: { cookie: signed.cookie, accept: "text/html" },
  });
  const callback = new URL(await redirect(authorized));
  const rejected = await request(`${callback.pathname}${callback.search}`, undefined, true);
  expect(rejected.status).toBe(400);
  const completed = await request(
    `${callback.pathname}${callback.search}`,
    { headers: { cookie: stateCookies } },
    true,
  );
  expect(completed.status, await completed.clone().text()).toBe(302);
  expect(completed.headers.get("location")).toBe(`${app}/app`);
  expect(completed.headers.get("set-cookie")).toContain("Domain=mail.otterware.app");
  const mailSession = await request("/session", { headers: { cookie: cookies(completed) } }, true);
  expect(await mailSession.json()).toMatchObject({ user: { id: signed.user.id } });
  expect(
    (
      await request(
        `${callback.pathname}${callback.search}`,
        { headers: { cookie: stateCookies } },
        true,
      )
    ).status,
  ).toBe(400);
});

it("signs Mail in on Otter's relay host, back to its own web app with a host-only cookie", async () => {
  const signed = await signIn();
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${otterApp}/mail` }, { origin: otterApp }),
    otterRelay,
  );
  expect(started.status, await started.clone().text()).toBe(200);
  const url = new URL(readUrl(await started.json()).url);
  expect(url.searchParams.get("redirect_uri")).toBe(`${otterRelay}/v1/auth/callback/otter`);
  const authorized = await request(`${url.pathname}${url.search}`, {
    headers: { cookie: signed.cookie, accept: "text/html" },
  });
  const callback = new URL(await redirect(authorized));
  expect(callback.origin).toBe(otterRelay);
  const completed = await request(
    `${callback.pathname}${callback.search}`,
    { headers: { cookie: cookies(started) } },
    otterRelay,
  );
  expect(completed.status, await completed.clone().text()).toBe(302);
  expect(completed.headers.get("location")).toBe(`${otterApp}/mail`);
  expect(completed.headers.get("set-cookie")).not.toContain("Domain=");
  const session = await request("/session", { headers: { cookie: cookies(completed) } }, true);
  expect(await session.json()).toMatchObject({ user: { id: signed.user.id } });
  const elsewhere = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/app` }, { origin: app }),
    otterRelay,
  );
  expect(elsewhere.status).not.toBe(200);
});

it("keeps Google's registered callback while returning new flows to their state cookie", async () => {
  const started = await request(
    "/v1/auth/sign-in/social",
    json(
      { provider: "google", callbackURL: `${accounts}/otter/account`, disableRedirect: true },
      { origin: accounts },
    ),
  );
  const url = new URL(readUrl(await started.json()).url);
  expect(url.searchParams.get("redirect_uri")).toBe(`${mail}/v1/auth/callback/google`);
  const route = `/v1/auth/callback/google?state=${url.searchParams.get("state")}&error=access_denied`;
  const returned = await request(route, undefined, true);
  expect(returned.headers.get("location")).toBe(`${accounts}${route}`);
  const failed = await request(route, { headers: { cookie: cookies(started) } });
  expect(failed.headers.get("location")).toContain("error=access_denied");
});

it("only returns a pending Google callback to Accounts for an explicit stored marker", async () => {
  const db = await runtime.getD1Database("DB", "accounts");
  for (const [value, expired, expected] of [
    [{ otterAccounts: true, future: { keep: true } }, false, true],
    [{ otterAccounts: true }, true, false],
    [{ otterAccounts: "true" }, false, false],
    [{}, false, false],
    [null, false, false],
  ] as const) {
    const state = crypto.randomUUID();
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(
        state,
        getAuthStateVerificationIdentifier(state),
        JSON.stringify(value),
        now + (expired ? -60000 : 60000),
        now,
        now,
      )
      .run();
    const route = `/v1/auth/callback/google?state=${state}&error=access_denied`;
    const response = await request(route, undefined, true);
    expect(response.headers.get("location") === `${accounts}${route}`).toBe(expected);
  }
});

it("issues Drive tokens under the central issuer and rejects invalid redirects and PKCE", async () => {
  const signed = await signIn();
  const verifier = "x".repeat(64);
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  const query = new URLSearchParams({
    client_id: "otter-drive",
    redirect_uri: "https://drive.otterware.app/api/auth/callback/otter",
    response_type: "code",
    scope: "openid profile email",
    state: "state",
    nonce: "nonce",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorization = await request(`/v1/auth/oauth2/authorize?${query}`, {
    headers: { cookie: signed.cookie },
  });
  const callback = new URL(await redirect(authorization));
  const keys = readKeySet(await (await request("/v1/auth/jwks")).json());
  const response = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-test-plain": "1" },
    body: new URLSearchParams({
      client_id: "otter-drive",
      redirect_uri: query.get("redirect_uri")!,
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const { id_token } = readIdToken(await response.json());
  expect(
    (
      await jwtVerify(id_token, createLocalJWKSet(keys), {
        issuer: `${accounts}/v1/auth`,
        audience: "otter-drive",
      })
    ).payload,
  ).toMatchObject({
    sub: signed.user.id,
    nonce: "nonce",
    email: signed.user.email,
    email_verified: true,
    name: "Example",
    sid: expect.any(String),
  });
  const oldDelete = await request(
    "/v1/auth/delete-user",
    json({}, { authorization: `Bearer ${signed.token}` }),
    true,
  );
  expect(oldDelete.status).toBe(403);
  query.set("redirect_uri", "https://usercontent.otterware.app/callback");
  expect(
    await redirect(
      await request(`/v1/auth/oauth2/authorize?${query}`, { headers: { cookie: signed.cookie } }),
    ),
  ).not.toContain("https://usercontent.otterware.app");
  // Exercise the actual Worker fetch implementation, not a Node-only mock.
  // Cloudflare rejects redirect: "error" before dispatching the notification.
  const before = lifecycle.length;
  expect(
    (await request("/v1/auth/sign-out", json({}, { cookie: signed.cookie, origin: accounts })))
      .status,
  ).toBe(200);
  const notification = lifecycle
    .slice(before)
    .map((event) => readLifecycle(event))
    .find((value) => value.drive);
  expect(notification).toBeDefined();
  const logoutToken = new URLSearchParams(notification!.drive).get("logout_token")!;
  const { payload } = await jwtVerify(logoutToken, createLocalJWKSet(keys), {
    issuer: `${accounts}/v1/auth`,
    audience: "otter-drive",
  });
  expect(payload.sub).toBe(signed.user.id);
  expect(payload.sid).toBeTypeOf("string");
  expect(payload.events).toEqual({ "http://schemas.openid.net/event/backchannel-logout": {} });
});

it("keeps malformed social requests on the original validation and callback paths", async () => {
  for (const path of ["/v1/auth/sign-in/social", "/v1/auth/link-social"]) {
    const invalid = await request(path, json([], { origin: accounts }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  }
  const start = await request(
    "/v1/auth/sign-in/social",
    json({ callbackURL: false }, { origin: app }),
    true,
  );
  expect(start.status).toBe(200);
  expect(cookies(start)).toContain("__Host-otter-mail-login=");
  const rejected = await request(
    "/v1/auth/sign-in/social",
    json({ callbackURL: ["https://other.example"] }, { origin: app }),
    true,
  );
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toEqual({ error: "Invalid Mail callback." });
});

it("rejects untrusted Mail callbacks and content-origin sign-in", async () => {
  expect(
    (
      await request(
        "/v1/auth/sign-in/social",
        json({ provider: "google", callbackURL: "https://evil.example" }, { origin: app }),
        true,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await request(
        "/v1/auth/sign-in/social",
        json({ provider: "google" }, { origin: "https://usercontent.otterware.app" }),
        true,
      )
    ).status,
  ).toBe(403);
});

it("revokes existing Mail sessions and notifies Mail's private lifecycle endpoint", async () => {
  const signed = await signIn(true);
  const response = await request(
    "/v1/auth/sign-out",
    json({}, { authorization: `Bearer ${signed.token}` }),
    true,
  );
  expect(response.status).toBe(200);
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${signed.token}` } }, true)
    ).json(),
  ).toBeNull();
  expect(lifecycle.some((event) => readLifecycle(event).user === signed.user.id)).toBe(true);
});

it("requires same-origin confirmation and deletes the identity and Mail sessions together", async () => {
  const signed = await signIn();
  const native = await signIn(true, signed.user.email);
  const malformed = await request(
    "/otter/delete-account",
    json(null, { cookie: signed.cookie, origin: accounts }),
  );
  expect(malformed.status).toBe(500);
  expect(await malformed.json()).toEqual({ error: "Something went wrong." });
  expect(
    (
      await request(
        "/otter/delete-account",
        json({ confirmation: "DELETE" }, { cookie: signed.cookie }),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await request(
        "/otter/delete-account",
        json({ confirmation: "wrong" }, { cookie: signed.cookie, origin: accounts }),
      )
    ).status,
  ).toBe(400);
  const deleted = await request(
    "/otter/delete-account",
    json({ confirmation: "DELETE" }, { cookie: signed.cookie, origin: accounts }),
  );
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${native.token}` } }, true)
    ).json(),
  ).toBeNull();
  const db = await runtime.getD1Database("DB", "accounts");
  expect(
    await db.prepare("SELECT id FROM user WHERE id=?").bind(signed.user.id).first(),
  ).toBeNull();
  expect(lifecycle.some((event) => readLifecycle(event).user === signed.user.id)).toBe(true);
});

function form(app: string, origin: string, cookie = "", authorization?: string): RequestInit {
  return {
    method: "POST",
    headers: {
      origin,
      cookie,
      ...(authorization ? { authorization } : {}),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ app }),
  };
}

it("only tells trusted app origins whether the browser has an Accounts session", async () => {
  const signed = await signIn();
  for (const origin of [app, "https://drive.otterware.app", "https://otterware.app"]) {
    const response = await request("/otter/session", {
      headers: { origin, cookie: signed.cookie },
    });
    expect(await response.json()).toEqual({ signedIn: true });
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await (await request("/otter/session", { headers: { origin } })).json()).toEqual({
      signedIn: false,
    });
  }
  for (const origin of ["https://usercontent.otterware.app", "https://evil.example", ""]) {
    const response = await request("/otter/session", {
      headers: { origin, cookie: signed.cookie },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});

it("ends current Accounts and legacy Mail browser sessions while preserving other devices", async () => {
  const signed = await signIn();
  const legacy = await signIn(true, signed.user.email);
  const native = await signIn(true, signed.user.email);
  const start = await request(
    "/v1/auth/browser-sign-out/start",
    form("mail", app, legacy.cookie),
    true,
  );
  expect(start.status).toBe(200);
  expect(start.headers.get("referrer-policy")).toBe("strict-origin");
  expect(await start.text()).toContain(`action="${accounts}/otter/sign-out"`);
  const central = await request(
    "/otter/sign-out",
    form("mail", mail, signed.cookie, `Bearer ${native.token}`),
  );
  expect(central.status).toBe(200);
  expect(central.headers.get("referrer-policy")).toBe("strict-origin");
  expect(central.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await central.text()).toContain(`action="${otterRelay}/v1/auth/browser-sign-out"`);
  expect(
    await (
      await request("/otter/session", { headers: { origin: app, cookie: signed.cookie } })
    ).json(),
  ).toEqual({ signedIn: false });
  // Each Mail relay host clears its own cookie; the configured one last, before Drive.
  const hop = await request("/v1/auth/browser-sign-out", form("mail", accounts), otterRelay);
  expect(hop.status).toBe(200);
  expect(await hop.text()).toContain(`action="${mail}/v1/auth/browser-sign-out"`);
  const finish = await request(
    "/v1/auth/browser-sign-out",
    form("mail", otterRelay, legacy.cookie),
    true,
  );
  expect(finish.status).toBe(200);
  expect(finish.headers.get("referrer-policy")).toBe("strict-origin");
  expect(finish.headers.get("content-security-policy")).toContain(
    `form-action https://drive.otterware.app ${app};`,
  );
  expect(await finish.text()).toContain(
    'action="https://drive.otterware.app/api/auth/browser-sign-out"',
  );
  expect(
    await (await request("/session", { headers: { cookie: legacy.cookie } }, true)).json(),
  ).toBeNull();
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${native.token}` } }, true)
    ).json(),
  ).toMatchObject({ user: { id: signed.user.id } });
  // Idempotent hops also clear cookies when the user was not signed into an app.
  expect(
    (await request("/otter/sign-out", form("drive", "https://drive.otterware.app"))).status,
  ).toBe(200);
  expect((await request("/v1/auth/browser-sign-out", form("drive", accounts), true)).status).toBe(
    200,
  );
});

it("signs out on Otter's relay host, clearing its cookie on the way", async () => {
  const signed = await signIn();
  const otter = await signIn(otterRelay, signed.user.email);
  const start = await request(
    "/v1/auth/browser-sign-out/start",
    form("mail", otterApp, otter.cookie),
    otterRelay,
  );
  expect(start.status).toBe(200);
  expect(await start.text()).toContain(`action="${accounts}/otter/sign-out"`);
  const central = await request("/otter/sign-out", form("mail", otterRelay, signed.cookie));
  expect(central.status).toBe(200);
  expect(await central.text()).toContain(`action="${otterRelay}/v1/auth/browser-sign-out"`);
  const hop = await request(
    "/v1/auth/browser-sign-out",
    form("mail", accounts, otter.cookie),
    otterRelay,
  );
  expect(hop.status).toBe(200);
  expect(hop.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await hop.text()).toContain(`action="${mail}/v1/auth/browser-sign-out"`);
  expect(
    await (await request("/session", { headers: { cookie: otter.cookie } }, true)).json(),
  ).toBeNull();
  const forged = await request(
    "/v1/auth/browser-sign-out/start",
    form("mail", app, otter.cookie),
    otterRelay,
  );
  expect(forged.status).toBe(403);
});

it("rejects forged browser logout, unknown destinations and GET without ending sessions", async () => {
  const signed = await signIn();
  for (const origin of ["https://usercontent.otterware.app", "https://evil.example", ""]) {
    expect((await request("/otter/sign-out", form("drive", origin, signed.cookie))).status).toBe(
      403,
    );
    expect(
      (await request("/v1/auth/browser-sign-out/start", form("mail", origin), true)).status,
    ).toBe(403);
    expect((await request("/v1/auth/browser-sign-out", form("mail", origin), true)).status).toBe(
      403,
    );
  }
  expect(
    (await request("/otter/sign-out", form("https://evil.example", app, signed.cookie))).status,
  ).toBe(400);
  expect((await request("/otter/sign-out", { headers: { cookie: signed.cookie } })).status).toBe(
    404,
  );
  expect(
    await (
      await request("/otter/session", { headers: { origin: app, cookie: signed.cookie } })
    ).json(),
  ).toEqual({ signedIn: true });
});

it("returns a new Google browser sign-in to the original Mail deep link", async () => {
  const destination = `${app}/all/inbox?from=login#message`;
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: destination }, { origin: app }),
    true,
  );
  const authorize = new URL(readUrl(await started.json()).url);
  const login = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, { headers: { accept: "text/html" } }),
    ),
  );
  expect(login.pathname).toBe("/otter/sign-in");
  const beginGoogle = await request(
    "/v1/auth/sign-in/social",
    json(
      {
        provider: "google",
        callbackURL: `${accounts}/otter/account`,
        errorCallbackURL: login.href,
        disableRedirect: true,
        oauth_query: login.search.slice(1),
      },
      { origin: accounts },
    ),
  );
  expect(beginGoogle.status, await beginGoogle.clone().text()).toBe(200);
  const googleUrl = new URL(readUrl(await beginGoogle.json()).url);
  const code = `fake-google-code-${++sequence}`;
  const email = `browser-${sequence}@otter.example`;
  googleCodes.set(
    code,
    await new SignJWT({ email, email_verified: true, name: "Browser Example" })
      .setProtectedHeader({ alg: "RS256", kid: "google" })
      .setIssuer("https://accounts.google.com")
      .setAudience("google-test")
      .setSubject(email)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey),
  );
  const googleCallback = `/v1/auth/callback/google?state=${googleUrl.searchParams.get("state")}&code=${code}`;
  const relayCallback = await request(googleCallback, undefined, true);
  expect(relayCallback.headers.get("location")).toBe(accounts + googleCallback);
  const signed = await request(googleCallback, {
    headers: { cookie: cookies(beginGoogle), accept: "text/html", "sec-fetch-mode": "navigate" },
  });
  const mailCallback = new URL(await redirect(signed));
  expect(mailCallback.origin, mailCallback.href).toBe(mail);
  expect(mailCallback.searchParams.has("code")).toBe(true);
  const completed = await request(
    mailCallback.pathname + mailCallback.search,
    { headers: { cookie: cookies(started) } },
    true,
  );
  expect(completed.headers.get("location")).toBe(destination);
  const identity = await (
    await request("/session", { headers: { cookie: cookies(completed) } }, true)
  ).json();
  expect(identity).toMatchObject({ user: { email } });
  const status = await request("/otter/session", {
    headers: { origin: app, cookie: cookies(signed) },
  });
  expect(await status.json()).toEqual({ signedIn: true });
  const welcome = await request("/otter/sign-in", { headers: { cookie: cookies(signed) } });
  expect(welcome.headers.get("location")).toBe("/otter/account");
});

it("returns Google cancellation to the branded page with a retryable app request", async () => {
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/app` }, { origin: app }),
    true,
  );
  const authorize = new URL(readUrl(await started.json()).url);
  const login = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, { headers: { accept: "text/html" } }),
    ),
  );
  const body = {
    provider: "google",
    callbackURL: `${accounts}/otter/account`,
    errorCallbackURL: login.href,
    disableRedirect: true,
    oauth_query: login.search.slice(1),
  };
  const begun = await request("/v1/auth/sign-in/social", json(body, { origin: accounts }));
  const googleUrl = new URL(readUrl(await begun.json()).url);
  const cancelled = await request(
    `/v1/auth/callback/google?state=${googleUrl.searchParams.get("state")}&error=access_denied`,
    { headers: { cookie: cookies(begun) } },
  );
  const retry = new URL(cancelled.headers.get("location")!);
  expect(retry.origin).toBe(accounts);
  expect(retry.pathname).toBe("/otter/sign-in");
  expect(retry.searchParams.get("client_id")).toBe("otter-mail");
  const page = await request(retry.pathname + retry.search);
  expect(await page.text()).toContain("Sign-in was cancelled.");
  const second = await request("/v1/auth/sign-in/social", json(body, { origin: accounts }));
  expect(second.status, await second.clone().text()).toBe(200);
});

it("accepts Otterware's Google client without changing the standalone clients", async () => {
  await signIn(true, "suite-google@otter.example", "suite-google");
});

it("fans account deletion out to Mail and Drive", async () => {
  const signed = await signIn();
  const db = await runtime.getD1Database("DB", "accounts");
  await db
    .prepare("INSERT INTO identity_apps (user_id, app_id, linked_at) VALUES (?, 'otter-drive', ?)")
    .bind(signed.user.id, Date.now())
    .run();
  const before = lifecycle.length;
  const deleted = await request(
    "/otter/delete-account",
    json({ confirmation: "DELETE" }, { cookie: signed.cookie, origin: accounts }),
  );
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  const events = lifecycle.slice(before).map((event) => readLifecycle(event));
  expect(events.some((event) => event.user === signed.user.id)).toBe(true);
  expect(
    events.some((event) => event.drive !== undefined && event.path === "/api/identity/delete"),
  ).toBe(true);
});

let client = 0;
/** A distinct client address, so each test has its own password rate limits. */
const ip = () => `192.0.2.${++client}`;

async function microsoftToken(claims: Record<string, unknown>) {
  const tid = (claims.tid as string | undefined) ?? "work-tenant";
  const oid = (claims.oid as string | undefined) ?? crypto.randomUUID();
  return new SignJWT({ name: "Microsoft Example", ...claims, tid, oid })
    .setProtectedHeader({ alg: "RS256", kid: "microsoft" })
    .setIssuer(`https://login.microsoftonline.com/${tid}/v2.0`)
    .setAudience("microsoft-test")
    .setSubject(`pairwise-${oid}`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(microsoftKey);
}

/** The browser redirect flow, from the sign-in page to Microsoft's callback. */
async function microsoftRedirect(claims: Record<string, unknown>, cookie = "", link = false) {
  const started = await request(
    link ? "/v1/auth/link-social" : "/v1/auth/sign-in/social",
    json(
      {
        provider: "microsoft",
        callbackURL: `${accounts}/otter/account`,
        errorCallbackURL: `${accounts}/otter/sign-in`,
        disableRedirect: true,
      },
      { origin: accounts, cookie },
    ),
  );
  expect(started.status, await started.clone().text()).toBe(200);
  const url = new URL(readUrl(await started.json()).url);
  expect(url.origin + url.pathname).toBe(
    "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  );
  expect(url.searchParams.get("redirect_uri")).toBe(`${accounts}/v1/auth/callback/microsoft`);
  expect(url.searchParams.get("scope")).toBe("openid email profile");
  const code = `fake-microsoft-code-${++sequence}`;
  microsoftCodes.set(code, await microsoftToken(claims));
  const callback = await request(
    `/v1/auth/callback/microsoft?state=${url.searchParams.get("state")}&code=${code}`,
    { headers: { cookie: [cookie, cookies(started)].filter(Boolean).join("; ") } },
  );
  expect(callback.status, await callback.clone().text()).toBe(302);
  return { location: new URL(callback.headers.get("location")!), cookie: cookies(callback) };
}

async function sessionUser(cookie: string) {
  const response = await request("/v1/auth/get-session", { headers: { cookie } });
  return readSession(await response.json())?.user;
}
async function mailSession(token: string) {
  const response = await request(
    "/session",
    { headers: { authorization: `Bearer ${token}` } },
    true,
  );
  return readMailSession(await response.json());
}
async function userCount(email: string) {
  const db = await runtime.getD1Database("DB", "accounts");
  return (await db.prepare("SELECT count(*) AS n FROM user WHERE email = ?").bind(email).first<{
    n: number;
  }>())!.n;
}
function emailedLink(to: string) {
  const sent = emails.findLast((email) => email.to.includes(to));
  expect(sent, `no email to ${to}`).toBeDefined();
  expect(sent!.html).toContain("Otterware");
  return new URL(sent!.text.match(/https?:\/\/\S+/)![0]);
}
const password = (email: string, secret: string, client: string, path = "/v1/auth/sign-in/email") =>
  request(
    path,
    json({ email, password: secret }, { origin: accounts, "cf-connecting-ip": client }),
  );
async function choosePassword(email: string, secret: string) {
  const link = emailedLink(email);
  expect(link.pathname).toMatch(/^\/v1\/auth\/reset-password\//);
  const landed = new URL((await request(link.pathname + link.search)).headers.get("location")!);
  expect(landed.pathname).toBe("/otter/reset-password");
  const page = await request(landed.pathname + landed.search);
  expect(await page.text()).toContain("Choose a password");
  const reset = await request(
    "/v1/auth/reset-password",
    json(
      { token: landed.searchParams.get("token"), newPassword: secret },
      { origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  expect(reset.status, await reset.clone().text()).toBe(200);
}

it("signs up and back in with Microsoft as one stable account", async () => {
  const email = `personal-${++sequence}@outlook.example`;
  const claims = { tid: MICROSOFT_CONSUMER_TENANT, oid: crypto.randomUUID(), email };
  const first = await microsoftRedirect(claims);
  expect(first.location.href).toBe(`${accounts}/otter/account`);
  const user = await sessionUser(first.cookie);
  expect(user).toMatchObject({ emailVerified: true });
  const again = await microsoftRedirect(claims);
  expect((await sessionUser(again.cookie))?.id).toBe(user!.id);
  const account = await request("/otter/account", { headers: { cookie: again.cookie } });
  expect(await account.text()).toContain("Microsoft");
  // Mail's apps may also hand over a Microsoft ID token, like Google's.
  const native = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "microsoft", idToken: { token: await microsoftToken(claims) } }),
    true,
  );
  expect(native.status, await native.clone().text()).toBe(200);
  const { token } = readToken(await native.json());
  expect(await mailSession(token)).toMatchObject({
    user: { id: user!.id, signInMethods: ["microsoft"] },
  });
});

it("never lets an unverified Microsoft work address claim or join an account (nOAuth)", async () => {
  const google = await signIn();
  const victim = google.user.email;
  // Another tenant names the victim's address in `email`; its UPN is its own.
  const forged = {
    tid: "attacker-tenant",
    email: victim,
    preferred_username: "mallory@attacker.onmicrosoft.com",
  };
  const linked = await microsoftRedirect(forged);
  expect(linked.location.pathname).toBe("/otter/sign-in");
  expect(linked.location.searchParams.get("error")).toBe("account_not_linked");
  expect(linked.cookie).not.toContain("session_token");
  expect((await mailSession(google.token))?.user.signInMethods).toEqual(["google"]);
  expect(
    (
      await request(
        "/v1/auth/sign-in/social",
        json({ provider: "microsoft", idToken: { token: await microsoftToken(forged) } }),
        true,
      )
    ).status,
  ).toBe(401);
  // Nor may it create an account on an address nobody has used yet.
  const unclaimed = `unclaimed-${++sequence}@gmail.example`;
  const created = await microsoftRedirect({ ...forged, email: unclaimed });
  expect(created.location.searchParams.get("error")).toBe("microsoft_email_unverified");
  expect(await userCount(unclaimed)).toBe(0);
  const page = await request(created.location.pathname + created.location.search);
  expect(await page.text()).toContain("Microsoft hasn’t verified the email address");
});

it("links verified Microsoft work identities to the Google account with the same address", async () => {
  const upn = await signIn(false, `upn-${++sequence}@contoso.example`);
  const byUpn = await microsoftRedirect({
    tid: "contoso",
    email: upn.user.email,
    preferred_username: upn.user.email.toUpperCase(),
  });
  expect((await sessionUser(byUpn.cookie))?.id).toBe(upn.user.id);
  expect((await mailSession(upn.token))?.user.signInMethods).toEqual(["google", "microsoft"]);
  const domain = await signIn(false, `edov-${++sequence}@fabrikam.example`);
  const byDomain = await microsoftRedirect({
    tid: "fabrikam",
    email: domain.user.email,
    preferred_username: "someone@fabrikam.onmicrosoft.com",
    xms_edov: true,
  });
  expect((await sessionUser(byDomain.cookie))?.id).toBe(domain.user.id);
  // Connecting from the account page needs the same address.
  const other = await signIn();
  const mismatched = await microsoftRedirect(
    { tid: MICROSOFT_CONSUMER_TENANT, email: `someone-else-${++sequence}@outlook.example` },
    other.cookie,
    true,
  );
  expect(mismatched.location.searchParams.get("error")).toBe("email_does_not_match");
  const connected = await microsoftRedirect(
    { tid: MICROSOFT_CONSUMER_TENANT, email: other.user.email },
    other.cookie,
    true,
  );
  expect(connected.location.href).toBe(`${accounts}/otter/account`);
  expect((await mailSession(other.token))?.user.signInMethods).toEqual(["google", "microsoft"]);
});

it("signs in with a password only after the emailed confirmation", async () => {
  const email = `password-${++sequence}@otter.example`;
  const client = ip();
  const signUp = await request(
    "/v1/auth/sign-up/email",
    json(
      {
        name: "Password Example",
        email,
        password: "correct horse battery",
        callbackURL: `${accounts}/otter/verified`,
      },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  expect(signUp.status, await signUp.clone().text()).toBe(200);
  expect(await signUp.json()).toMatchObject({ token: null });
  expect(cookies(signUp)).not.toContain("session_token");
  expect(emails.findLast((sent) => sent.to.includes(email))?.subject).toBe(
    "Confirm your email for Otterware",
  );
  const link = emailedLink(email);
  const sent = emails.length;
  const unconfirmed = await password(email, "correct horse battery", client);
  expect(unconfirmed.status).toBe(403);
  expect(await unconfirmed.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  expect(emails.length).toBe(sent + 1); // A new link, in case the first went missing.
  expect(link.origin + link.pathname).toBe(`${accounts}/v1/auth/verify-email`);
  const verified = await request(link.pathname + link.search);
  expect(verified.headers.get("location")).toBe(`${accounts}/otter/verified`);
  const landing = await request("/otter/verified", { headers: { cookie: cookies(verified) } });
  expect(await landing.text()).toContain("Your email is confirmed");
  expect(await sessionUser(cookies(verified))).toMatchObject({ emailVerified: true });
  expect((await password(email, "wrong password!", client)).status).toBe(401);
  const signedIn = await password(email, "correct horse battery", client);
  expect(signedIn.status, await signedIn.clone().text()).toBe(200);
  const { token } = readToken(await signedIn.json());
  expect((await mailSession(token))?.user.signInMethods).toEqual(["password"]);
  const expired = await request(`/otter/verified?error=INVALID_TOKEN`);
  expect(await expired.text()).toContain("This link has expired");
});

it("continues an app's sign-in after the address is confirmed", async () => {
  const email = `drive-${++sequence}@otter.example`;
  const query = new URLSearchParams({
    client_id: "otter-drive",
    redirect_uri: "https://drive.otterware.app/api/auth/callback/otter",
    response_type: "code",
    scope: "openid profile email",
    state: "drive-state",
    code_challenge: "x".repeat(43),
    code_challenge_method: "S256",
    exp: "1",
    sig: "signed",
  });
  await request(
    "/v1/auth/sign-up/email",
    json(
      {
        name: "",
        email,
        password: "a long enough password",
        callbackURL: `${accounts}/otter/verified?${query}`,
      },
      { origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  const link = emailedLink(email);
  const verified = await request(link.pathname + link.search);
  const landing = new URL(verified.headers.get("location")!);
  const continued = await request(landing.pathname + landing.search, {
    headers: { cookie: cookies(verified) },
  });
  const authorize = new URL(continued.headers.get("location")!, accounts);
  expect(authorize.pathname).toBe("/v1/auth/oauth2/authorize");
  expect(authorize.searchParams.get("client_id")).toBe("otter-drive");
  expect(authorize.searchParams.has("sig")).toBe(false);
  const callback = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, {
        headers: { cookie: cookies(verified) },
      }),
    ),
  );
  expect(callback.origin).toBe("https://drive.otterware.app");
  expect(callback.searchParams.get("code")).toBeTruthy();
});

it("updates the user timestamp when a password reset verifies the address", async () => {
  const email = `unverified-reset-${++sequence}@otter.example`;
  const client = ip();
  await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "", email, password: "first password!" },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  const db = await runtime.getD1Database("DB", "accounts");
  await db
    .prepare("UPDATE user SET updated_at=1 WHERE email=? AND email_verified=0")
    .bind(email)
    .run();
  const asked = await request(
    "/v1/auth/request-password-reset",
    json(
      { email, redirectTo: `${accounts}/otter/reset-password` },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  expect(asked.status).toBe(200);
  await choosePassword(email, "second password!");
  const user = await db
    .prepare("SELECT email_verified,updated_at FROM user WHERE email=?")
    .bind(email)
    .first();
  expect(user?.email_verified).toBe(1);
  expect(user?.updated_at).toBeGreaterThan(1);
});

it("resets a forgotten password through the emailed link", async () => {
  const email = `forgot-${++sequence}@otter.example`;
  const client = ip();
  await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "", email, password: "first password!" },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  await request(emailedLink(email).pathname + emailedLink(email).search);
  const asked = await request(
    "/v1/auth/request-password-reset",
    json(
      { email, redirectTo: `${accounts}/otter/reset-password` },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  expect(asked.status, await asked.clone().text()).toBe(200);
  await choosePassword(email, "second password!");
  expect((await password(email, "first password!", client)).status).toBe(401);
  expect((await password(email, "second password!", client)).status).toBe(200);
  const expired = await request("/otter/reset-password?error=INVALID_TOKEN");
  expect(await expired.text()).toContain("This link has expired");
});

it("adds a password to a Google account through its address, keeping one user", async () => {
  const google = await signIn();
  const email = google.user.email;
  // Signing up with a taken address answers like any sign-up, and emails the owner a link.
  const signUp = await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "Someone", email, password: "not their password" },
      { origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  expect(signUp.status).toBe(200);
  expect(await signUp.json()).toMatchObject({ token: null, user: { email } });
  expect(emails.findLast((sent) => sent.to.includes(email))?.subject).toBe(
    "Choose a password for Otterware",
  );
  expect((await password(email, "not their password", ip())).status).toBe(401);
  await choosePassword(email, "their own password");
  const signedIn = await password(email, "their own password", ip());
  expect(signedIn.status, await signedIn.clone().text()).toBe(200);
  expect(await signedIn.json()).toMatchObject({ user: { id: google.user.id } });
  expect((await mailSession(google.token))?.user.signInMethods).toEqual(["google", "password"]);
});

it("lets a verified sign-in take back an address from an unconfirmed password sign-up", async () => {
  const email = `squatted-${++sequence}@otter.example`;
  const client = ip();
  await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "Mallory", email, password: "mallory's password" },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  const google = await signIn(false, email);
  expect(await userCount(email)).toBe(1);
  expect((await mailSession(google.token))?.user.signInMethods).toEqual(["google"]);
  expect((await password(email, "mallory's password", client)).status).toBe(401);
  // The confirmation link sent for the abandoned sign-up no longer signs anyone in.
  const stale = await request(emailedLink(email).pathname + emailedLink(email).search);
  expect(cookies(stale)).not.toContain("session_token");
  const microsoft = `squatted-${++sequence}@outlook.example`;
  await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "Mallory", email: microsoft, password: "mallory's password" },
      { origin: accounts, "cf-connecting-ip": client },
    ),
  );
  const owner = await microsoftRedirect({ tid: MICROSOFT_CONSUMER_TENANT, email: microsoft });
  expect(await sessionUser(owner.cookie)).toMatchObject({ emailVerified: true });
  expect((await password(microsoft, "mallory's password", client)).status).toBe(401);
});

it("rate limits password attempts per client address", async () => {
  const email = `limited-${++sequence}@otter.example`;
  const client = ip();
  for (let attempt = 0; attempt < 5; attempt++)
    expect((await password(email, "guessing password", client)).status).toBe(401);
  expect((await password(email, "guessing password", client)).status).toBe(429);
  expect((await password(email, "guessing password", ip())).status).toBe(401);
  // Google sign-in from Mail's shared servers is not limited.
  for (let attempt = 0; attempt < 5; attempt++) await signIn(true);
});

it("offers Microsoft and email sign-in only when configured", async () => {
  const configured = await (await request("/otter/sign-in")).text();
  expect(configured).toContain("Continue with Microsoft");
  expect(configured).toContain('id="email-form"');
  const plain = { "x-test-plain": "1" };
  const page = await (await request("/otter/sign-in", { headers: plain })).text();
  expect(page).toContain("Continue with Google");
  expect(page).not.toContain("Microsoft");
  expect(page).not.toContain('id="email-form"');
  const signUp = await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "", email: `off-${++sequence}@otter.example`, password: "long enough password" },
      { ...plain, origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  expect(signUp.status).toBe(400);
  const social = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "microsoft", disableRedirect: true }, { ...plain, origin: accounts }),
  );
  expect(social.status).toBe(404);
  const google = await signIn();
  const account = await (
    await request("/otter/account", { headers: { ...plain, cookie: google.cookie } })
  ).text();
  expect(account).toContain("Sign-in methods");
  expect(account).not.toContain("<h2>Microsoft</h2>");
  expect(account).not.toContain("<h2>Password</h2>");
});

it("returns a password sign-in to the Mail browser flow that asked for it", async () => {
  const google = await signIn();
  await request(
    "/v1/auth/sign-up/email",
    json(
      { name: "", email: google.user.email, password: "mail password!" },
      { origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  await choosePassword(google.user.email, "mail password!");
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/inbox` }, { origin: app }),
    true,
  );
  const authorize = new URL(readUrl(await started.json()).url);
  const login = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, { headers: { accept: "text/html" } }),
    ),
  );
  expect(login.pathname).toBe("/otter/sign-in");
  const signedIn = await request(
    "/v1/auth/sign-in/email",
    json(
      {
        email: google.user.email,
        password: "mail password!",
        callbackURL: `${accounts}/otter/verified?${login.search.slice(1)}`,
        oauth_query: login.search.slice(1),
      },
      { origin: accounts, "cf-connecting-ip": ip() },
    ),
  );
  const mailCallback = new URL(await redirect(signedIn));
  expect(mailCallback.origin).toBe(mail);
  const completed = await request(
    mailCallback.pathname + mailCallback.search,
    { headers: { cookie: cookies(started) } },
    true,
  );
  expect(completed.headers.get("location")).toBe(`${app}/inbox`);
  const identity = await (
    await request("/session", { headers: { cookie: cookies(completed) } }, true)
  ).json();
  expect(identity).toMatchObject({
    user: { id: google.user.id, signInMethods: ["google", "password"] },
  });
});
