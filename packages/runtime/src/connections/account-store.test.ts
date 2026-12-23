import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { utf8Decode, utf8Encode } from "@otter/shared/bytes";
import { type Platform } from "../platform.ts";
import { setTestHost } from "../test-host.ts";

const { addAccount, getAccount, grantsService, servicesToAsk, setGrantedServices, updateAccount } =
  await import("./account-store.ts");

const files = new Map<string, string>();
const slowly = () => new Promise((resolve) => setTimeout(resolve, 5));

setTestHost({
  files: {
    read: async (path) => {
      await slowly();
      return files.has(path) ? utf8Encode(files.get(path)!) : null;
    },
    write: async (path, data) => {
      await slowly();
      files.set(path, typeof data === "string" ? data : utf8Decode(data));
    },
  },
} as Partial<Platform> as Platform);

describe("account-store", () => {
  it("keeps every change made at once", async () => {
    await Effect.runPromise(addAccount({ id: "a", email: "a@x.com", name: "A" }));
    await Promise.all([
      Effect.runPromise(updateAccount("a", { signature: "<div>A</div>", signatureInGmail: true })),
      Effect.runPromise(updateAccount("a", { name: "Ada", picture: "https://example.com/a.png" })),
      Effect.runPromise(addAccount({ id: "b", email: "b@x.com", name: "B" })),
    ]);
    expect(await Effect.runPromise(getAccount("a"))).toMatchObject({
      name: "Ada",
      picture: "https://example.com/a.png",
      signature: "<div>A</div>",
      signatureInGmail: true,
    });
    expect(await Effect.runPromise(getAccount("b"))).toMatchObject({ email: "b@x.com" });
  });

  it('keeps a chosen picture through Google\'s refresh; "" removes it', async () => {
    const picture = "data:image/webp;base64,UklGRg==";
    await Effect.runPromise(updateAccount("a", { customPicture: picture }));
    expect(
      await Effect.runPromise(
        updateAccount("a", { name: "Ada L", picture: "https://example.com/new.png" }),
      ),
    ).toMatchObject({ picture: "https://example.com/new.png", customPicture: picture });
    expect(
      (await Effect.runPromise(updateAccount("a", { customPicture: "" }))).customPicture,
    ).toBeUndefined();
  });

  it("goes on after a change that fails", async () => {
    await expect(Effect.runPromise(updateAccount("missing", { name: "M" }))).rejects.toThrow(
      "Account not found",
    );
    expect(await Effect.runPromise(updateAccount("a", { color: "#f00" }))).toMatchObject({
      color: "#f00",
    });
  });

  it("asks a sign-in for the services chosen, keeping those an account already has", async () => {
    expect(await Effect.runPromise(servicesToAsk(undefined, undefined))).toBeUndefined();
    expect(await Effect.runPromise(servicesToAsk(undefined, ["calendar"]))).toEqual(["calendar"]);
    expect(await Effect.runPromise(servicesToAsk(undefined, ["mail", "calendar"]))).toBeUndefined();

    await Effect.runPromise(addAccount({ id: "cal@x.com", email: "cal@x.com", name: "Cal" }));
    await Effect.runPromise(setGrantedServices("cal@x.com", ["calendar"]));
    expect(grantsService("cal@x.com", "mail")).toBe(false);
    expect(grantsService("cal@x.com", "calendar")).toBe(true);
    // Signing in again without a choice, or to allow mail too: never fewer than it has.
    expect(await Effect.runPromise(servicesToAsk("cal@x.com", undefined))).toEqual(["calendar"]);
    expect(await Effect.runPromise(servicesToAsk("Cal@x.com", ["mail"]))).toBeUndefined();

    // What consent granted wins over what was asked: here Calendar was unticked.
    await Effect.runPromise(setGrantedServices("cal@x.com", undefined, ["mail"]));
    expect(grantsService("cal@x.com", "calendar")).toBe(false);

    await Effect.runPromise(setGrantedServices("cal@x.com", ["calendar"], ["mail", "calendar"]));
    expect(await Effect.runPromise(getAccount("cal@x.com"))).not.toHaveProperty("services");
    expect(grantsService("cal@x.com", "mail")).toBe(true);
    // An account that has every service keeps them, whatever is asked.
    expect(await Effect.runPromise(servicesToAsk("cal@x.com", ["calendar"]))).toBeUndefined();
  });
});
