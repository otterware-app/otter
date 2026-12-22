import * as Effect from "effect/Effect";
import { outlookScopes } from "@otter/contracts";
import * as accountStore from "@otter/runtime/connections/account-store";
import { SignInCancelledError } from "@otter/runtime/identity/google";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const bridge = vi.hoisted(() => ({
  mailSignIn: vi.fn(),
  mailForget: vi.fn(async () => {}),
  mailSignedInAddresses: vi.fn(),
  mailToken: vi.fn(),
  prepareMailSignIn: vi.fn(),
  commitMailSignIn: vi.fn(async () => {}),
  finishMailSignIn: vi.fn(),
}));
vi.mock("./native.ts", () => ({ native: bridge }));
import { mailGoogleAuth, mailMicrosoftAuth } from "./mail-auth.ts";

const email = "mail@example.test";
const profile = { email, name: "Owner" };
const staged = { ...profile, ticket: "opaque" };
const write = vi.fn(async () => {});
const broadcast = vi.fn();

function install() {
  setPlatform({
    files: { read: async () => null, write },
    broadcast,
    log: vi.fn(),
  } as unknown as Platform);
}

beforeEach(() => {
  vi.resetAllMocks();
  install();
  bridge.prepareMailSignIn.mockResolvedValue(staged);
  bridge.mailSignedInAddresses.mockResolvedValue([email]);
});

describe.each(["gmail", "outlook"])("iPhone %s", (provider) => {
  const auth = provider === "gmail" ? mailGoogleAuth() : mailMicrosoftAuth();

  it("only commits a prepared grant for the active mailbox", async () => {
    const result = await auth.addAccount(" " + email + " ");
    expect(result).toMatchObject(profile);
    expect(result).not.toHaveProperty("ticket");
    expect(bridge.prepareMailSignIn).toHaveBeenCalledWith(
      provider,
      email,
      provider === "gmail" ? null : outlookScopes(),
    );
    expect(bridge.commitMailSignIn).toHaveBeenCalledWith("opaque");
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", true);
    expect(bridge.mailSignIn).not.toHaveBeenCalled();
    expect(auth.isSignedIn(email)).toBe(true);
    expect(JSON.stringify(write.mock.calls)).not.toContain("opaque");
  });

  it("discards a delayed chooser result when the backend restarts", async () => {
    bridge.prepareMailSignIn.mockImplementationOnce(async () => {
      install();
      return staged;
    });
    await expect(auth.addAccount()).rejects.toThrow("Otter account changed");
    expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
    expect(auth.isSignedIn(email)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects a grant returned for a removed and re-added address", async () => {
    await Effect.runPromise(accountStore.addAccount({ ...profile, id: email }));
    bridge.prepareMailSignIn.mockImplementationOnce(async () => {
      await Effect.runPromise(accountStore.removeAccount(email));
      await Effect.runPromise(
        accountStore.addAccount({ ...profile, id: email, name: "Replacement" }),
      );
      return staged;
    });
    await expect(auth.addAccount()).rejects.toThrow();
    expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
    expect(await Effect.runPromise(accountStore.getAccount(email))).toMatchObject({
      name: "Replacement",
    });
  });

  it("undoes a grant if the host closes while the keychain is locked", async () => {
    bridge.commitMailSignIn.mockImplementationOnce(async () => install());
    await expect(auth.addAccount(email)).rejects.toThrow("Otter account changed");
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
    expect(bridge.mailForget).not.toHaveBeenCalled();
    expect(auth.isSignedIn(email)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("never revokes or returns a token from a replaced host", async () => {
    await auth.load();
    bridge.mailToken.mockImplementationOnce(async () => {
      install();
      await auth.load();
      return null;
    });
    await expect(auth.getAccessToken(email)).rejects.toThrow("Otter account changed");
    expect(broadcast).not.toHaveBeenCalled();
    expect(auth.isSignedIn(email)).toBe(true);
  });

  it("shares a forced refresh only while the same grant is active", async () => {
    await auth.load();
    bridge.mailToken.mockResolvedValueOnce("new");
    const reload = () => auth.getAccessToken(email, { forceRefresh: true });
    await expect(Promise.all([reload(), reload()])).resolves.toEqual(["new", "new"]);
    expect(bridge.mailToken).toHaveBeenCalledTimes(1);
    bridge.mailToken.mockResolvedValueOnce(null);
    await expect(reload()).rejects.toThrow("Signed out");
    expect(auth.isSignedIn(email)).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it("keeps a legacy native build working without the staging API", async () => {
    bridge.mailSignIn.mockResolvedValueOnce(profile);
    const prepare = bridge.prepareMailSignIn;
    Reflect.deleteProperty(bridge, "prepareMailSignIn");
    try {
      await expect(auth.addAccount(email)).resolves.toMatchObject(profile);
      expect(bridge.mailSignIn).toHaveBeenCalledWith(provider, email);
      expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
      expect(bridge.finishMailSignIn).not.toHaveBeenCalled();
    } finally {
      bridge.prepareMailSignIn = prepare;
    }
  });

  it("propagates cancellation without committing anything", async () => {
    bridge.prepareMailSignIn.mockResolvedValueOnce(null);
    await expect(auth.addAccount()).rejects.toThrow(SignInCancelledError);
    expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
    expect(bridge.finishMailSignIn).not.toHaveBeenCalled();
  });
});

it("restores the previous iPhone Google grant if metadata cannot be saved", async () => {
  const auth = mailGoogleAuth();
  await auth.load();
  write.mockRejectedValueOnce(new Error("storage full"));
  await expect(auth.addAccount(email)).rejects.toThrow("storage full");
  expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
  expect(bridge.mailForget).not.toHaveBeenCalled();
  expect(auth.isSignedIn(email)).toBe(true);
  expect(await Effect.runPromise(accountStore.getAccount(email))).toBeNull();
});

it.each(["address", "directory"] as const)(
  "stages Microsoft %s access only when requested",
  async (access) => {
    const auth = mailMicrosoftAuth();
    const scopes = outlookScopes(["mail"], access);
    bridge.prepareMailSignIn.mockResolvedValueOnce({ ...staged, scope: scopes.join(" ") });
    await expect(auth.addAccount(email, ["mail"], undefined, access)).resolves.toMatchObject({
      email,
      sharedMail: access,
    });
    expect(bridge.prepareMailSignIn).toHaveBeenCalledExactlyOnceWith("outlook", email, scopes);
    expect(scopes.some((scope) => scope.endsWith("User.ReadBasic.All"))).toBe(
      access === "directory",
    );
    expect(scopes.some((scope) => scope.endsWith("Mail.ReadWrite.Shared"))).toBe(true);
    expect(scopes.some((scope) => scope.endsWith("Calendars.ReadWrite"))).toBe(false);
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", true);
  },
);

it("discards incomplete Microsoft consent without replacing the existing sign-in", async () => {
  const auth = mailMicrosoftAuth();
  await auth.load();
  bridge.prepareMailSignIn.mockResolvedValueOnce({
    ...staged,
    scope: "Mail.ReadWrite.Shared Mail.Send.Shared",
  });
  await expect(auth.addAccount(email, ["mail"], undefined, "directory")).rejects.toThrow(
    "directory access",
  );
  expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
  expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
  expect(auth.isSignedIn(email)).toBe(true);
});

it("never commits an independent sign-in for a shared address", async () => {
  await Effect.runPromise(
    accountStore.addAccount({
      ...profile,
      provider: "outlook",
      id: email,
      sharedVia: "owner@example.test",
    }),
  );
  await expect(mailMicrosoftAuth().addAccount()).rejects.toThrow("already added");
  expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
  expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
});
