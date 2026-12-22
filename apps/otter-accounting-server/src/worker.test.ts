import { readFileSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type {
  ConnectBankResponse,
  Entry,
  Feed,
  Import,
  Overview,
  Proof,
  Workspace,
} from "@otter/contracts/accounting";

const origin = "https://accounting.otterware.app";
const accounts = "https://accounts.otterware.app/v1/auth";
const DAY = 86_400_000;

/** Otter sessions, as Otter Accounts would answer for them. */
const otterSessions: Record<string, { id: string; name: string; expiresIn: number }> = {
  "otter-robin": { id: "user-robin", name: "Robin", expiresIn: 30 * DAY },
  "otter-sam": { id: "user-sam", name: "Sam", expiresIn: 30 * DAY },
  "otter-lapsed": { id: "user-lapsed", name: "Lapsed", expiresIn: -1 },
};

let runtime: Miniflare;
/** The key of the Enable Banking application Robin brings. */
let pem: string;

/** Enable Banking, as this server asks it: what the bank holds, and what was asked of it. */
const bank = {
  transactions: [] as object[],
  asked: [] as string[],
  expired: false,
};

function enableBankingAnswer(request: Request): Response {
  const { pathname, search } = new URL(request.url);
  bank.asked.push(`${request.method} ${pathname}${search}`);
  if (!request.headers.get("authorization")?.startsWith("Bearer ey"))
    return Response.json({ message: "No token", error: "UNAUTHORIZED_ACCESS" }, { status: 401 });
  if (pathname === "/aspsps")
    return Response.json({
      aspsps: [{ name: "Belfius", country: "BE", logo: "", maximum_consent_validity: 7776000 }],
    });
  if (pathname === "/auth") return Response.json({ url: "https://bank.example/consent" });
  if (pathname === "/sessions")
    return Response.json({
      session_id: "session-1",
      access: { valid_until: new Date(Date.now() + 90 * DAY).toISOString() },
      accounts: [
        {
          uid: "uid-1",
          identification_hash: "hash-1",
          account_id: { iban: "BE68539007547034" },
          name: "Zichtrekening",
          currency: "EUR",
          cash_account_type: "CACC",
        },
      ],
    });
  if (pathname === "/accounts/uid-1/transactions")
    return bank.expired
      ? Response.json({ message: "Expired", error: "EXPIRED_SESSION" }, { status: 401 })
      : Response.json({ transactions: bank.transactions });
  return Response.json({ message: "Not found" }, { status: 404 });
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const key = Buffer.from(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  ).toString("base64");
  pem = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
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
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: "2026-09-01",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { DB: "directory" },
      r2Buckets: { PROOF: "proof" },
      durableObjects: { WORKSPACE: { className: "WorkspaceLedger", useSQLite: true } },
      bindings: {
        OTTER_AUTH_URL: accounts,
        PUBLIC_URL: origin,
        SECRETS_KEY: "a-long-random-secret-for-tests",
      },
      outboundService: (request: Request) => {
        if (new URL(request.url).origin === "https://api.enablebanking.com")
          return enableBankingAnswer(request);
        if (request.url !== `${accounts}/get-session`) return new Response(null, { status: 404 });
        const found = otterSessions[request.headers.get("authorization")?.slice(7) ?? ""];
        if (!found) return new Response(null, { status: 401 });
        return Response.json({
          user: {
            id: found.id,
            name: found.name,
            email: `${found.name.toLowerCase()}@example.com`,
            emailVerified: true,
          },
          session: { expiresAt: new Date(Date.now() + found.expiresIn).toISOString() },
        });
      },
    }),
  );
  const db = await runtime.getD1Database("DB");
  for (const name of readdirSync("migrations").sort()) {
    const statements = readFileSync(`migrations/${name}`, "utf8")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}, 60_000);

afterAll(() => runtime.dispose());

async function call<T>(
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T; header: (name: string) => string | null }> {
  const response = await runtime.dispatchFetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    body: parsed as T,
    header: (name) => response.headers.get(name),
  };
}

async function signIn(otterToken: string): Promise<string> {
  const answer = await call<{ token: string; expiresAt: number }>(
    otterToken,
    "POST",
    "/api/auth/suite-session",
    {},
  );
  expect(answer.status).toBe(200);
  expect(answer.body.expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
  return answer.body.token;
}

const api = "/api/v1";

describe("signing in", () => {
  it("takes only what Otter Accounts vouches for", async () => {
    expect((await call("nobody", "POST", "/api/auth/suite-session", {})).status).toBe(401);
    expect((await call("otter-lapsed", "POST", "/api/auth/suite-session", {})).status).toBe(401);
    expect((await call(null, "POST", "/api/auth/suite-session", {})).status).toBe(401);
  });

  it("answers nothing without a session, and never to an Otter token itself", async () => {
    expect((await call(null, "GET", `${api}/workspaces`)).status).toBe(401);
    expect((await call("otter-robin", "GET", `${api}/workspaces`)).status).toBe(401);
  });
});

describe("workspaces", () => {
  it("start someone new with one Personal workspace, however often they ask at once", async () => {
    const robin = await signIn("otter-robin");
    const lists = await Promise.all(
      [1, 2, 3].map(() => call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)),
    );
    for (const list of lists)
      expect(list.body.data).toMatchObject([{ name: "Personal", kind: "personal", role: "owner" }]);
    expect(new Set(lists.map((l) => l.body.data[0]!.id)).size).toBe(1);
  });

  it("keep each workspace's ledger apart, and from everyone who isn't a member", async () => {
    const robin = await signIn("otter-robin");
    const sam = await signIn("otter-sam");
    const [personal] = (await call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)).body
      .data;
    const holding = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Holding",
        kind: "holding",
      })
    ).body.data;
    expect(holding).toMatchObject({ kind: "holding", currency: "EUR", role: "owner" });

    const account = async (workspace: string, name: string) =>
      (
        await call<{ data: { id: string } }>(
          robin,
          "POST",
          `${api}/workspaces/${workspace}/accounts`,
          {
            name,
            kind: "bank",
            currency: "EUR",
          },
        )
      ).body.data.id;
    const personalAccount = await account(personal!.id, "N26");
    await account(holding.id, "KBC");

    const imported = await call<{ data: Import; batch: string }>(
      robin,
      "POST",
      `${api}/workspaces/${personal!.id}/imports`,
      {
        accountId: personalAccount,
        name: "january.csv",
        format: "csv",
        key: "import-january",
        lines: [
          { bookedOn: "2026-01-05", amountMinor: -6210, description: "DELHAIZE" },
          { bookedOn: "2026-01-28", amountMinor: 320000, description: "Salary" },
        ],
      },
    );
    expect(imported.status).toBe(201);
    expect(imported.body.data).toMatchObject({ added: 2, actor: { name: "Robin" } });

    const overview = async (workspace: string) =>
      (await call<{ data: Overview }>(robin, "GET", `${api}/workspaces/${workspace}/overview`)).body
        .data;
    expect((await overview(personal!.id)).balances).toEqual([
      { currency: "EUR", balanceMinor: 313790 },
    ]);
    expect((await overview(holding.id)).accounts.map((a) => a.name)).toEqual(["KBC"]);
    expect((await overview(holding.id)).balances).toEqual([{ currency: "EUR", balanceMinor: 0 }]);

    // Sam has a workspace of their own, and Robin's read as not there.
    expect((await call(sam, "GET", `${api}/workspaces/${personal!.id}/overview`)).status).toBe(404);
    expect((await call(sam, "DELETE", `${api}/workspaces/${personal!.id}`)).status).toBe(404);

    const entries = await call<{ data: Entry[] }>(
      robin,
      "GET",
      `${api}/workspaces/${personal!.id}/entries?q=delhaize`,
    );
    expect(entries.body.data.map((e) => e.amountMinor)).toEqual([-6210]);

    const undone = await call(robin, "POST", `${api}/workspaces/${personal!.id}/undo`, {
      batch: imported.body.batch,
    });
    expect(undone.status).toBe(200);
    expect((await overview(personal!.id)).balances[0]!.balanceMinor).toBe(0);
  });

  it("export as a file, rename, and delete with their ledger", async () => {
    const robin = await signIn("otter-robin");
    const made = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Side project",
        kind: "personal",
      })
    ).body.data;
    const at = `${api}/workspaces/${made.id}`;
    await call(robin, "POST", `${at}/accounts`, { name: "Cash", kind: "cash", currency: "EUR" });

    expect(
      (await call<{ data: Workspace }>(robin, "PATCH", at, { name: "Flat" })).body.data.name,
    ).toBe("Flat");
    const file = await call<string>(robin, "GET", `${at}/export?format=csv`);
    expect(file.header("content-disposition")).toBe('attachment; filename="flat.csv"');
    expect(file.body.startsWith("Date,Account,")).toBe(true);

    expect((await call(robin, "DELETE", at)).status).toBe(200);
    expect((await call(robin, "GET", `${at}/overview`)).status).toBe(404);
    const left = (await call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)).body.data;
    expect(left.some((w) => w.id === made.id)).toBe(false);
  });

  it("say what was wrong with a request", async () => {
    const robin = await signIn("otter-robin");
    const bad = await call<{ error: { code: string } }>(robin, "POST", `${api}/workspaces`, {
      name: "",
      kind: "holding",
    });
    expect(bad).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
    expect((await call(robin, "GET", `${api}/nope`)).status).toBe(404);
  });
});

describe("a bank connection", () => {
  const booked = (day: string, amount: string, text: string, reference: string) => ({
    transaction_amount: { currency: "EUR", amount },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: day,
    remittance_information: [text],
    entry_reference: reference,
  });

  it("is made at the bank, brings its lines, and is kept in step by the schedule", async () => {
    const robin = await signIn("otter-robin");
    const made = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Banked",
        kind: "personal",
      })
    ).body.data;
    const at = `${api}/workspaces/${made.id}`;
    // No application of the server's stands in: the workspace's owner brings their own.
    expect((await call(robin, "GET", `${at}/banks?country=BE`)).status).toBe(409);
    expect((await call<{ data: unknown }>(robin, "GET", `${api}/bank`)).body.data).toEqual({
      appId: null,
      redirectUrl: `${origin}/api/feeds/callback`,
    });
    const brought = await call<{ data: unknown }>(robin, "PUT", `${api}/bank`, {
      appId: "app-of-robin",
      privateKey: pem,
    });
    expect(brought).toMatchObject({ status: 200, body: { data: { appId: "app-of-robin" } } });
    expect(JSON.stringify(brought.body)).not.toContain("PRIVATE KEY");
    expect(
      (await call<{ data: { name: string }[] }>(robin, "GET", `${at}/banks?country=BE`)).body.data,
    ).toMatchObject([{ name: "Belfius" }]);

    const started = await call<{ data: ConnectBankResponse }>(robin, "POST", `${at}/feeds`, {
      bank: { name: "Belfius", country: "BE" },
    });
    expect(started.body.data).toEqual({ url: "https://bank.example/consent", feeds: [] });

    // Only this server completes a consent, and only for the state it kept.
    expect((await call(robin, "POST", `${at}/feeds/complete`, { code: "x" })).status).toBe(404);
    expect(
      (await call<string>(null, "GET", "/api/feeds/callback?code=c&state=nope")).body,
    ).toContain("run out");

    bank.transactions = [booked("2026-11-30", "42.10", "DELHAIZE", "ref-1")];
    const db = await runtime.getD1Database("DB");
    const kept = await db.prepare("SELECT state FROM consent").first<{ state: string }>();
    const back = await call<string>(
      null,
      "GET",
      `/api/feeds/callback?code=the-code&state=${kept!.state}`,
    );
    expect(back.body).toContain("Your bank is connected");
    // The state is taken once.
    expect(
      (await call<string>(null, "GET", `/api/feeds/callback?code=the-code&state=${kept!.state}`))
        .body,
    ).toContain("run out");

    const feeds = async () => (await call<{ data: Feed[] }>(robin, "GET", `${at}/feeds`)).body.data;
    expect(await feeds()).toMatchObject([
      { bank: { name: "Belfius", country: "BE" }, status: "connected", historyFrom: "2026-11-30" },
    ]);
    const overview = async () =>
      (await call<{ data: Overview }>(robin, "GET", `${at}/overview`)).body.data;
    expect((await overview()).accounts).toMatchObject([
      {
        name: "Zichtrekening",
        institution: "Belfius",
        number: "BE68539007547034",
        balanceMinor: -4210,
      },
    ]);

    bank.transactions.push(booked("2026-12-02", "3.50", "Coffee", "ref-2"));
    const worker = await runtime.getWorker();
    await worker.scheduled({ cron: "0 */6 * * *" });
    await expect.poll(async () => (await overview()).accounts[0]!.entryCount).toBe(2);

    bank.expired = true;
    const synced = await call<{ data: Feed[] }>(robin, "POST", `${at}/feeds/sync`, {});
    expect(synced.body.data[0]).toMatchObject({
      status: "expired",
      error: "Your bank's permission has ended. Connect it again.",
    });

    // Brought once, it is the account's: another workspace Robin owns needs no setup, and
    // someone else's has none.
    const [personal] = (await call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)).body
      .data;
    expect((await call(robin, "GET", `${api}/workspaces/${personal!.id}/banks`)).status).toBe(200);
    const sam = await signIn("otter-sam");
    const [sams] = (await call<{ data: Workspace[] }>(sam, "GET", `${api}/workspaces`)).body.data;
    expect((await call(sam, "GET", `${api}/workspaces/${sams!.id}/banks`)).status).toBe(409);

    // Taking it away ends every connection made with it, wherever Robin owns one.
    const removed = await call<{ data: { appId: string | null } }>(robin, "DELETE", `${api}/bank`);
    expect(removed.body.data.appId).toBeNull();
    expect((await feeds()).length).toBe(0);
    expect((await call(robin, "GET", `${at}/banks?country=BE`)).status).toBe(409);
    expect(bank.asked).toContain("DELETE /sessions/session-1");
    expect((await overview()).accounts[0]!.entryCount).toBe(2);
    expect(
      await db.prepare("SELECT feeds FROM workspace WHERE id = ?").bind(made.id).first(),
    ).toEqual({
      feeds: 0,
    });
  });
});

describe("proof", () => {
  async function send(token: string, path: string, bytes: Uint8Array, type = "application/pdf") {
    const response = await runtime.dispatchFetch(`${origin}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": type },
      body: bytes,
    });
    return { status: response.status, body: (await response.json()) as { data: Proof } };
  }

  it("keeps a file once, gives it back to members only, and goes with its workspace", async () => {
    const robin = await signIn("otter-robin");
    const sam = await signIn("otter-sam");
    const made = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Proofed",
        kind: "personal",
      })
    ).body.data;
    const at = `${api}/workspaces/${made.id}`;
    const bytes = new TextEncoder().encode("%PDF-1.7 a receipt");
    const first = await send(robin, `${at}/proofs?name=${encodeURIComponent("reçu.pdf")}`, bytes);
    expect(first).toMatchObject({
      status: 201,
      body: {
        data: { name: "reçu.pdf", contentType: "application/pdf", size: bytes.length, entries: 0 },
      },
    });
    const again = await send(robin, `${at}/proofs?name=again.pdf&source=mail`, bytes);
    expect(again.body.data.id).toBe(first.body.data.id);
    const bucket = await runtime.getR2Bucket("PROOF");
    expect((await bucket.list({ prefix: `${made.id}/` })).objects).toHaveLength(1);

    const content = await runtime.dispatchFetch(
      `${origin}${at}/proofs/${first.body.data.id}/content`,
      { headers: { authorization: `Bearer ${robin}` } },
    );
    expect(await content.text()).toBe("%PDF-1.7 a receipt");
    expect(content.headers.get("content-disposition")).toContain("attachment");
    expect((await call(sam, "GET", `${at}/proofs/${first.body.data.id}/content`)).status).toBe(404);
    expect((await send(robin, `${at}/proofs?name=empty.pdf`, new Uint8Array())).status).toBe(400);

    await call(robin, "DELETE", at);
    expect((await bucket.list({ prefix: `${made.id}/` })).objects).toHaveLength(0);
  });
});

describe("the web app", () => {
  it("is answered across origins, and only it", async () => {
    const robin = await signIn("otter-robin");
    const from = (o: string) => call(robin, "GET", `${api}/workspaces`, undefined, { origin: o });
    expect((await from("https://otter.otterware.app")).header("access-control-allow-origin")).toBe(
      "https://otter.otterware.app",
    );
    expect((await from("https://evil.example")).header("access-control-allow-origin")).toBeNull();
    const preflight = await call(null, "OPTIONS", `${api}/workspaces`, undefined, {
      origin: "https://otter.otterware.app",
      "access-control-request-method": "GET",
    });
    expect(preflight.status).toBe(204);
    // Every method the app uses: saving the bank application is a PUT.
    expect(preflight.header("access-control-allow-methods")!.split(", ")).toEqual(
      expect.arrayContaining(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    );
  });
});

it("serializes concurrent imports and undo requests in one workspace", async () => {
  const robin = await signIn("otter-robin");
  const workspace = await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
    name: "Joint",
    kind: "personal",
  });
  const at = `${api}/workspaces/${workspace.body.data.id}`;
  const account = await call<{ data: { id: string } }>(robin, "POST", `${at}/accounts`, {
    name: "Joint",
    kind: "bank",
    currency: "EUR",
  });
  const submit = (key: string) =>
    call<{ batch: string | null }>(robin, "POST", `${at}/imports`, {
      accountId: account.body.data.id,
      name: "january.csv",
      format: "csv",
      key,
      lines: [{ bookedOn: "2026-01-05", amountMinor: -6210, description: "DELHAIZE" }],
    });
  const imports = await Promise.all([submit("import-first"), submit("import-second")]);
  expect(imports.map((r) => r.status).sort()).toEqual([200, 201]);
  const batch = imports.find((r) => r.body.batch)!.body.batch;
  const undo = () => call(robin, "POST", `${at}/undo`, { batch });
  const replies = await Promise.all([undo(), undo()]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(
    (await call<{ data: Overview }>(robin, "GET", `${at}/overview`)).body.data.accounts[0]!
      .entryCount,
  ).toBe(0);
});

it("returns balances and totals above the safe integer range", async () => {
  const robin = await signIn("otter-robin");
  const workspace = await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
    name: "Large",
    kind: "personal",
  });
  const at = `${api}/workspaces/${workspace.body.data.id}`;
  const account = await call<{ data: { id: string } }>(robin, "POST", `${at}/accounts`, {
    name: "Main",
    kind: "bank",
    currency: "EUR",
  });
  const lines = Array.from({ length: 1000 }, (_, i) => ({
    bookedOn: "2026-01-02",
    amountMinor: 1e13,
    description: `line ${i}`,
  }));
  const imported = await call(robin, "POST", `${at}/imports`, {
    accountId: account.body.data.id,
    name: "large.csv",
    format: "csv",
    key: "large-import",
    lines,
  });
  expect(imported.status).toBe(201);
  for (const [path, body] of [
    ["accounts", { data: [{ balanceMinor: 1e16 }] }],
    ["overview", { data: { balances: [{ balanceMinor: 1e16 }] } }],
    ["entries", { totals: [{ inMinor: 1e16 }] }],
  ] as const) {
    const result = await call(robin, "GET", `${at}/${path}`);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject(body);
  }
});
