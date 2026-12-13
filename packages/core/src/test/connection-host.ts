import { DatabaseSync } from "node:sqlite";
import type { ConnectionSummary, ResourceKind } from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { saveGoogleProfile } from "@otter/runtime/connections/account-store";
import { startCore } from "../index.ts";
import type { CoreExtension } from "@otter/runtime/extensions";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import { onTestFinished, vi } from "vite-plus/test";
import type { ConnectionProvider } from "@otter/runtime/connections/registry";

export const personal: MailAccount = {
  id: "one@example.test",
  email: "one@example.test",
  name: "One",
  services: ["calendar"],
};
export const work: MailAccount = {
  id: "two@example.test",
  email: "two@example.test",
  name: "Two",
  provider: "outlook",
  services: ["mail"],
};

export async function boot(
  accounts: MailAccount[],
  providers: ConnectionProvider[] = [],
  preferences: Record<string, string> = {},
  modules: ("mail" | "calendar")[] = accounts.length ? ["calendar"] : [],
) {
  const db = new DatabaseSync(":memory:");
  const files = new Map<string, Uint8Array>([
    ["ui-preferences.json", new TextEncoder().encode(JSON.stringify(preferences))],
    ["accounts.json", new TextEncoder().encode(JSON.stringify(accounts))],
  ]);
  const secrets = new Map<string, string>();
  const unexpected = () => {
    throw new Error("Unexpected host call.");
  };
  const authorized = new Set(accounts.map(({ id }) => id));
  const grants = new Map<string, ResourceKind[]>();
  const auth = {
    load: vi.fn(async () => {}),
    cancelSignIn: vi.fn(),
    isSignedIn: (id: string) => authorized.has(id),
    getAccessToken: async (id: string) => "fixture:" + id,
    getIdToken: unexpected,
    removeTokens: vi.fn(async (id: string) => {
      authorized.delete(id);
    }),
  };
  const google = vi.fn(async (email = personal.email, services?: ResourceKind[]) => {
    authorized.add(email);
    const profile = await saveGoogleProfile({ email, name: "One" }, () => {});
    return { ...profile, granted: grants.get(email) ?? services };
  });
  const microsoft = vi.fn(async (email = work.email, services?: ResourceKind[]) => {
    authorized.add(email);
    return { email, name: "Two", granted: grants.get(email) ?? services };
  });
  const resumes = new Set<() => void>();
  const platform: Platform = {
    kind: "desktop",
    appVersion: "test",
    log: () => {},
    database: () => db as unknown as SqlDatabase,
    files: {
      read: async (path) => files.get(path) ?? null,
      write: async (path, data) => {
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      remove: async (path) => {
        files.delete(path);
      },
      list: async () => [],
    },
    secrets: {
      get: async (name) => secrets.get(name) ?? null,
      set: async (name, value) => {
        secrets.set(name, value);
      },
      delete: async (name) => {
        secrets.delete(name);
      },
    },
    userFiles: { open: unexpected, save: unexpected, pick: unexpected },
    google: { ...auth, addAccount: google },
    microsoft: {
      ...auth,
      load: vi.fn(async () => {}),
      available: async () => true,
      addAccount: microsoft,
    },
    connect: unexpected,
    relayUrl: "https://relay.example.test",
    relaySession: "bearer",
    broadcast: vi.fn(),
    notify: () => {},
    setUnreadCount: () => {},
    onResume(listener) {
      resumes.add(listener);
      return () => resumes.delete(listener);
    },
    showUpcoming: vi.fn(),
    asyncContext: () => ({ run: (_, fn) => fn(), get: () => undefined }),
    offlineDownloads: false,
  };
  const network: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    network.push(pathname);
    if (pathname.endsWith("/userinfo")) return Response.json({});
    if (pathname.endsWith("/calendarList"))
      return Response.json({
        items: [{ id: "primary", summary: "Calendar", primary: true, accessRole: "owner" }],
      });
    if (pathname.endsWith("/events"))
      return Response.json({
        items: [
          {
            id: "event",
            summary: "Lunch",
            status: "confirmed",
            start: { dateTime: new Date(Date.now() + 3600000).toISOString() },
            end: { dateTime: new Date(Date.now() + 7200000).toISOString() },
          },
        ],
        nextSyncToken: "first",
      });
    if (pathname.endsWith("/me/calendars"))
      return Response.json({
        value: [{ id: "primary", name: "Calendar", isDefaultCalendar: true, canEdit: true }],
      });
    if (pathname.endsWith("/calendarView/delta"))
      return Response.json({
        value: [],
        "@odata.deltaLink":
          "https://graph.microsoft.com/v1.0/me/calendars/primary/calendarView/delta",
      });
    throw new Error("Unexpected request to " + pathname);
  });
  const extensions: CoreExtension[] = providers.map((provider) => ({
    manifest: {
      id: provider.id,
      name: provider.title,
      apiVersion: 1,
      description: "Test",
      dataUse: "Test",
      contributes: { connectionProviders: [{ id: provider.id, title: provider.title }] },
    },
    activate: ({ registerConnectionProvider }) => registerConnectionProvider(provider),
  }));
  const backend = await startCore(platform, extensions, {
    modules,
  });
  onTestFinished(async () => {
    await backend.shutdown();
    db.close();
  });
  const list = async () =>
    (await backend.invoke("connections:list", { owner: null })) as ConnectionSummary[];
  return { backend, list, db, network, platform, google, microsoft, grants, auth, resumes };
}
