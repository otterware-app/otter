import {
  attempt,
  activeAccountDataId,
  accountDataId,
  canImportLocalPreferences,
  captureAccount,
  runCommit,
  backendCache,
  broadcast,
  interactionsFor,
  platform,
  type Platform,
} from "@otter/core/extension-kit";
import * as Semaphore from "effect/Semaphore";

const AUTH = "todoist-oauth";
const TOKEN = "todoist-token";
type Session = { clientId: string; accessToken: string; refreshToken?: string; expiresAt: number };

type Connection = {
  current(): boolean;
  suffix: string;
  expired: boolean;
  refreshing?: Promise<string>;
  signingIn?: boolean;
};
const backend = backendCache(() => ({
  connection: undefined as Connection | undefined,
  secrets: platform().secrets,
  lock: Semaphore.makeUnsafe(1),
}));

export function connection(): Connection {
  const host = backend();
  if (!host.connection?.current()) {
    const owner = accountDataId();
    host.connection = {
      current: captureAccount(),
      // Existing device credentials belong to the original profile. After the first
      // switch, every local copy has its own keychain namespace.
      suffix: canImportLocalPreferences() ? "" : ":" + (owner ?? "standalone"),
      expired: owner !== activeAccountDataId(),
    };
  }
  return host.connection;
}

export function assertConnection(owner: Connection) {
  if (owner.expired || !owner.current() || owner !== connection())
    throw new Error("Todoist connection changed. Please try again.");
}

function withSecrets<T>(
  owner: Connection | undefined,
  run: (secrets: Platform["secrets"]) => Promise<T>,
) {
  const host = backend();
  const session = owner ?? connection();
  const key = (name: string) => name + session.suffix;
  const check = () => {
    if (session.expired || !session.current() || host !== backend())
      throw new Error("Todoist connection changed. Please try again.");
  };
  return runCommit(
    Semaphore.withPermit(
      host.lock,
      attempt(async () => {
        if (owner) assertConnection(owner);
        check();
        const result = await run({
          get: (name) => host.secrets.get(key(name)),
          set: (name, value) => host.secrets.set(key(name), value),
          delete: (name) => host.secrets.delete(key(name)),
        });
        check();
        return result;
      }),
    ),
  );
}

function readCredential(owner: Connection) {
  return withSecrets(owner, async (secrets) => {
    const saved = await secrets.get(AUTH);
    return saved ? (JSON.parse(saved) as Session) : secrets.get(TOKEN);
  });
}

export async function todoistStatus() {
  const owner = connection();
  if (owner.expired) return { connected: false };
  const saved = await readCredential(owner);
  assertConnection(owner);
  return { connected: Boolean(saved) };
}

// Disconnect also supersedes a connection already being written. Delayed sign-ins and
// refreshes must still own the connection they started with to change credentials.
export function replaceCredential(value: Session | string | null, owner?: Connection) {
  const host = backend();
  const current = captureAccount();
  return withSecrets(owner, async (secrets) => {
    const replacing = typeof value === "string" ? TOKEN : AUTH;
    const retiring = replacing === TOKEN ? AUTH : TOKEN;
    const invalidate = () => {
      if (!current() || host !== backend()) return;
      host.connection = undefined;
      broadcast("todoist:changed");
      broadcast("connections:changed");
    };
    if (value === null) {
      try {
        try {
          await secrets.delete(TOKEN);
        } finally {
          await secrets.delete(AUTH);
        }
      } finally {
        invalidate();
      }
      return;
    }
    const previous = await secrets.get(replacing);
    await secrets.set(replacing, typeof value === "string" ? value : JSON.stringify(value));
    try {
      await secrets.delete(retiring);
    } catch (error) {
      // A failure removing the other sign-in method cannot silently switch the account.
      try {
        if (previous === null) await secrets.delete(replacing);
        else await secrets.set(replacing, previous);
      } catch (rollback) {
        invalidate();
        throw new AggregateError(
          [error, rollback],
          "Todoist connection changed. Please try again.",
          { cause: rollback },
        );
      }
      throw error;
    }
    invalidate();
  });
}

async function oauth<T>(path: string, body: URLSearchParams | Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`https://api.todoist.com/oauth/${path}`, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        "Content-Type":
          body instanceof URLSearchParams
            ? "application/x-www-form-urlencoded"
            : "application/json",
      },
      body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    });
  } catch {
    throw new Error("Could not reach Todoist for sign-in. Check your connection and try again.");
  }
  if (!response.ok)
    throw new Error(
      response.status === 429
        ? "Too many Todoist sign-in attempts. Try again later."
        : "Todoist sign-in expired or was rejected. Please connect again.",
    );
  return response.json() as Promise<T>;
}
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

async function exchange(
  clientId: string,
  params: Record<string, string>,
  owner: Connection,
): Promise<string> {
  assertConnection(owner);
  const result = await oauth<{ access_token: string; refresh_token?: string; expires_in?: number }>(
    "access_token",
    new URLSearchParams({ client_id: clientId, ...params }),
  );
  assertConnection(owner);
  const refresh = params.grant_type === "refresh_token";
  if (!result.access_token || (refresh && !result.refresh_token)) {
    // A grace-window retry cannot recover a consumed refresh token.
    if (refresh) await replaceCredential(null, owner);
    throw new Error("Please reconnect Todoist to renew your sign-in.");
  }
  const session: Session = {
    clientId,
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + (result.expires_in ?? 3600) * 1000,
  };
  if (refresh) await withSecrets(owner, (secrets) => secrets.set(AUTH, JSON.stringify(session)));
  else await replaceCredential(session, owner);
  return result.access_token;
}

export async function todoistAccessToken(
  rejectedToken?: string,
  owner = connection(),
): Promise<string | null> {
  const session = await readCredential(owner);
  assertConnection(owner);
  if (!session || typeof session === "string") return rejectedToken ? null : session;
  if (session.accessToken !== rejectedToken && session.expiresAt > Date.now() + 60000)
    return session.accessToken;
  if (!session.refreshToken)
    throw new Error("Your Todoist sign-in expired. Connect again in Settings → Accounts.");
  owner.refreshing ??= exchange(
    session.clientId,
    { grant_type: "refresh_token", refresh_token: session.refreshToken },
    owner,
  ).finally(() => {
    delete owner.refreshing;
  });
  return owner.refreshing;
}

export async function signInTodoist(origin?: number): Promise<void> {
  const owner = connection();
  if (owner.signingIn) throw new Error("A Todoist sign-in is already in progress.");
  const authorize = interactionsFor(origin).todoistSignIn;
  if (!authorize) throw new Error("Todoist browser sign-in is not available here.");
  owner.signingIn = true;
  try {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    let clientId = "",
      redirectUri = "";
    assertConnection(owner);
    const callback = new URL(
      await authorize(async (uri) => {
        redirectUri = uri;
        const saved = await withSecrets(owner, (secrets) => secrets.get("todoist-client"));
        const client = saved
          ? (JSON.parse(saved) as { clientId: string; redirectUri: string })
          : null;
        if (client?.redirectUri === uri) clientId = client.clientId;
        else {
          const registered = await oauth<{ client_id: string }>("register", {
            client_name: "Otter",
            client_uri: "https://otter.otterware.app",
            redirect_uris: [uri],
            scope: "data:read_write data:delete",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          });
          if (!registered.client_id)
            throw new Error("Todoist could not register this device. Try again.");
          clientId = registered.client_id;
          await withSecrets(owner, (secrets) =>
            secrets.set("todoist-client", JSON.stringify({ clientId, redirectUri: uri })),
          );
        }
        return `https://app.todoist.com/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: uri, scope: "data:read_write,data:delete", state, response_type: "code", code_challenge: challenge, code_challenge_method: "S256" })}`;
      }),
    );
    if (
      callback.origin + callback.pathname !== redirectUri ||
      callback.searchParams.get("state") !== state
    )
      throw new Error("Todoist sign-in could not be verified. Try again.");
    const code = callback.searchParams.get("code");
    if (callback.searchParams.has("error") || !code)
      throw new Error("Todoist sign-in was cancelled or denied.");
    await exchange(
      clientId,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      owner,
    );
  } finally {
    delete owner.signingIn;
  }
}
