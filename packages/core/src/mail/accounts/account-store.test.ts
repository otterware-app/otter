import { describe, expect, it } from "vite-plus/test";

import { utf8Decode, utf8Encode } from "../../runtime/bytes.ts";
import { setPlatform, type Platform } from "../../runtime/platform.ts";

const { addAccount, getAccount, grantsService, servicesToAsk, setGrantedServices, updateAccount } =
  await import("./account-store.ts");

const files = new Map<string, string>();
const slowly = () => new Promise((resolve) => setTimeout(resolve, 5));

setPlatform({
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
    await addAccount({ id: "a", email: "a@x.com", name: "A" });
    await Promise.all([
      updateAccount("a", { signature: "<div>A</div>", signatureInGmail: true }),
      updateAccount("a", { name: "Ada", picture: "https://example.com/a.png" }),
      addAccount({ id: "b", email: "b@x.com", name: "B" }),
    ]);
    expect(await getAccount("a")).toMatchObject({
      name: "Ada",
      picture: "https://example.com/a.png",
      signature: "<div>A</div>",
      signatureInGmail: true,
    });
    expect(await getAccount("b")).toMatchObject({ email: "b@x.com" });
  });

  it('keeps a chosen picture through Google\'s refresh; "" removes it', async () => {
    const picture = "data:image/webp;base64,UklGRg==";
    await updateAccount("a", { customPicture: picture });
    expect(
      await updateAccount("a", { name: "Ada L", picture: "https://example.com/new.png" }),
    ).toMatchObject({ picture: "https://example.com/new.png", customPicture: picture });
    expect((await updateAccount("a", { customPicture: "" })).customPicture).toBeUndefined();
  });

  it("goes on after a change that fails", async () => {
    await expect(updateAccount("missing", { name: "M" })).rejects.toThrow("Account not found");
    expect(await updateAccount("a", { color: "#f00" })).toMatchObject({ color: "#f00" });
  });

  it("asks a sign-in for the services chosen, keeping those an account already has", async () => {
    expect(await servicesToAsk(undefined, undefined)).toBeUndefined();
    expect(await servicesToAsk(undefined, ["calendar"])).toEqual(["calendar"]);
    expect(await servicesToAsk(undefined, ["mail", "calendar"])).toBeUndefined();

    await addAccount({ id: "cal@x.com", email: "cal@x.com", name: "Cal" });
    await setGrantedServices("cal@x.com", ["calendar"]);
    expect(grantsService("cal@x.com", "mail")).toBe(false);
    expect(grantsService("cal@x.com", "calendar")).toBe(true);
    // Signing in again without a choice, or to allow mail too: never fewer than it has.
    expect(await servicesToAsk("cal@x.com", undefined)).toEqual(["calendar"]);
    expect(await servicesToAsk("Cal@x.com", ["mail"])).toBeUndefined();

    // What consent granted wins over what was asked: here Calendar was unticked.
    await setGrantedServices("cal@x.com", undefined, ["mail"]);
    expect(grantsService("cal@x.com", "calendar")).toBe(false);

    await setGrantedServices("cal@x.com", ["calendar"], ["mail", "calendar"]);
    expect(await getAccount("cal@x.com")).not.toHaveProperty("services");
    expect(grantsService("cal@x.com", "mail")).toBe(true);
    // An account that has every service keeps them, whatever is asked.
    expect(await servicesToAsk("cal@x.com", ["calendar"])).toBeUndefined();
  });
});
