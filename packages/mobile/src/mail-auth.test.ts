import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { outlookScopes } from "@otter/contracts";
import * as accountStore from "@otter/runtime/connections/account-store";
import { SignInCancelledError } from "@otter/runtime/identity/google";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const bridge = vi.hoisted(() => ({
  mailSignIn: vi.fn(),
  cancelGoogleSignIn: vi.fn(async () => {}),
  googleIdToken: vi.fn(),
  mailForget: vi.fn(async () => {}),
  mailSignedInAddresses: vi.fn(),
  mailToken: vi.fn(),
  prepareMailSignIn: vi.fn(),
  commitMailSignIn: vi.fn(async () => {}),
  finishMailSignIn: vi.fn(async () => {}),
}));
vi.mock("./native.ts", () => ({ native: bridge }));
import { mailGoogleAuth, mailMicrosoftAuth } from "./mail-auth.ts";

const email = "mail@example.test";
const profile = { email, name: "Owner" };
const staged = { ...profile, ticket: "opaque" };
const write = vi.fn(async () => {});
const broadcast = vi.fn();

function install() {
  setTestHost({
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
    const result = await Effect.runPromise(auth.addAccount(" " + email + " "));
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
    await expect(Effect.runPromise(auth.addAccount())).rejects.toThrow("Otter account changed");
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
    await expect(Effect.runPromise(auth.addAccount())).rejects.toThrow();
    expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
    expect(await Effect.runPromise(accountStore.getAccount(email))).toMatchObject({
      name: "Replacement",
    });
  });

  it("undoes a grant if the host closes while the keychain is locked", async () => {
    bridge.commitMailSignIn.mockImplementationOnce(async () => install());
    await expect(Effect.runPromise(auth.addAccount(email))).rejects.toThrow(
      "Otter account changed",
    );
    expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
    expect(bridge.mailForget).not.toHaveBeenCalled();
    expect(auth.isSignedIn(email)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("never revokes or returns a token from a replaced host", async () => {
    await Effect.runPromise(auth.load());
    bridge.mailToken.mockImplementationOnce(async () => {
      install();
      await Effect.runPromise(auth.load());
      return null;
    });
    await expect(Effect.runPromise(auth.getAccessToken(email))).rejects.toThrow(
      "Otter account changed",
    );
    expect(broadcast).not.toHaveBeenCalled();
    expect(auth.isSignedIn(email)).toBe(true);
  });

  it("shares a forced refresh only while the same grant is active", async () => {
    await Effect.runPromise(auth.load());
    bridge.mailToken.mockResolvedValueOnce("new");
    const reload = () => auth.getAccessToken(email, { forceRefresh: true });
    await expect(
      Effect.runPromise(Effect.all([reload(), reload()], { concurrency: "unbounded" })),
    ).resolves.toEqual(["new", "new"]);
    expect(bridge.mailToken).toHaveBeenCalledTimes(1);
    bridge.mailToken.mockResolvedValueOnce(null);
    await expect(Effect.runPromise(reload())).rejects.toThrow("Signed out");
    expect(auth.isSignedIn(email)).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it("keeps a legacy native build working without the staging API", async () => {
    bridge.mailSignIn.mockResolvedValueOnce(profile);
    const prepare = bridge.prepareMailSignIn;
    Reflect.deleteProperty(bridge, "prepareMailSignIn");
    try {
      await expect(Effect.runPromise(auth.addAccount(email))).resolves.toMatchObject(profile);
      expect(bridge.mailSignIn).toHaveBeenCalledWith(provider, email);
      expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
      expect(bridge.finishMailSignIn).not.toHaveBeenCalled();
    } finally {
      bridge.prepareMailSignIn = prepare;
    }
  });

  it("cancels the native chooser and discards a late ticket on interruption", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const waiting = yield* Deferred.make<(profile: typeof staged) => void>();
        const finished = yield* Deferred.make<void>();
        bridge.prepareMailSignIn.mockImplementationOnce(
          () =>
            new Promise<typeof staged>((resolve) => {
              Deferred.doneUnsafe(waiting, Effect.succeed(resolve));
            }),
        );
        bridge.finishMailSignIn.mockImplementationOnce(async () => {
          Deferred.doneUnsafe(finished, Effect.void);
        });
        const adding = yield* Effect.forkChild(auth.addAccount());
        const choose = yield* Deferred.await(waiting);
        yield* Fiber.interrupt(adding);
        expect(bridge.cancelGoogleSignIn).toHaveBeenCalledTimes(1);
        choose(staged);
        yield* Deferred.await(finished);
        expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
        expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
        expect(auth.isSignedIn(email)).toBe(false);
      }),
    );
  });

  it("finishes an accepted keychain write when the caller stops waiting", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const waiting = yield* Deferred.make<() => void>();
        bridge.commitMailSignIn.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              Deferred.doneUnsafe(waiting, Effect.succeed(resolve));
            }),
        );
        const adding = yield* Effect.forkChild(auth.addAccount());
        const commit = yield* Deferred.await(waiting);
        const stopping = yield* Effect.forkChild(Fiber.interrupt(adding), {
          startImmediately: true,
        });
        expect(bridge.finishMailSignIn).not.toHaveBeenCalled();
        commit();
        yield* Fiber.join(stopping);
        expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", true);
        expect(auth.isSignedIn(email)).toBe(true);
      }),
    );
  });

  it("propagates cancellation without committing anything", async () => {
    bridge.prepareMailSignIn.mockResolvedValueOnce(null);
    await expect(Effect.runPromise(auth.addAccount())).rejects.toThrow(SignInCancelledError);
    expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
    expect(bridge.finishMailSignIn).not.toHaveBeenCalled();
  });
});

it("restores the previous iPhone Google grant if metadata cannot be saved", async () => {
  const auth = mailGoogleAuth();
  await Effect.runPromise(auth.load());
  write.mockRejectedValueOnce(new Error("storage full"));
  await expect(Effect.runPromise(auth.addAccount(email))).rejects.toThrow("storage full");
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
    await expect(
      Effect.runPromise(auth.addAccount(email, ["mail"], undefined, access)),
    ).resolves.toMatchObject({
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
  await Effect.runPromise(auth.load());
  bridge.prepareMailSignIn.mockResolvedValueOnce({
    ...staged,
    scope: "Mail.ReadWrite.Shared Mail.Send.Shared",
  });
  await expect(
    Effect.runPromise(auth.addAccount(email, ["mail"], undefined, "directory")),
  ).rejects.toThrow("directory access");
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
  await expect(Effect.runPromise(mailMicrosoftAuth().addAccount())).rejects.toThrow(
    "already added",
  );
  expect(bridge.commitMailSignIn).not.toHaveBeenCalled();
  expect(bridge.finishMailSignIn).toHaveBeenCalledExactlyOnceWith("opaque", false);
});

it("rejects shared access on an older native build before opening a chooser", async () => {
  const prepare = bridge.prepareMailSignIn;
  Reflect.deleteProperty(bridge, "prepareMailSignIn");
  try {
    await expect(
      Effect.runPromise(mailMicrosoftAuth().addAccount(email, ["mail"], undefined, "address")),
    ).rejects.toThrow("Update Otter Mail");
    expect(bridge.mailSignIn).not.toHaveBeenCalled();
  } finally {
    bridge.prepareMailSignIn = prepare;
  }
});

it("only returns a Google identity token after a completed native sign-in", async () => {
  const auth = mailGoogleAuth();
  bridge.googleIdToken.mockResolvedValueOnce(null).mockResolvedValueOnce("id");
  await expect(Effect.runPromise(auth.signInForIdToken!())).rejects.toThrow(SignInCancelledError);
  await expect(Effect.runPromise(auth.signInForIdToken!())).resolves.toBe("id");
});

it.each([
  ["Couldn't refresh the Google sign-in. Try again.", "OperationFailed", "sign_in_refresh"],
  ["Couldn't reach Google to refresh the sign-in: network error -1001.", "ProviderOffline"],
])("says a token failed in the sign-in refresh: %s", async (message, _tag, reason?: string) => {
  const auth = mailGoogleAuth();
  await Effect.runPromise(auth.load());
  for (const forceRefresh of [false, true]) {
    bridge.mailToken.mockRejectedValueOnce(new Error(message));
    const error = await Effect.runPromise(
      Effect.flip(auth.getAccessToken(email, { forceRefresh })),
    );
    expect(error).toMatchObject({ _tag, message, ...(reason ? { reason } : {}) });
  }
});
