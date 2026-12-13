import { afterEach, expect, it, vi } from "vite-plus/test";

const relay = "https://relay.example.test";
vi.mock("./relay", () => ({ RELAY_URL: relay }));

function popup() {
  const target = {
    closed: false,
    location: { href: "about:blank" },
    document: { title: "", body: { textContent: "" } },
    close: () => {
      target.closed = true;
    },
  };
  return target;
}

async function setup(hash = "") {
  const target = popup();
  const open = vi.fn<() => typeof target | null>(() => target);
  const frame = Object.assign(new EventTarget(), { open });
  const location = {
    hash,
    pathname: "/",
    search: "",
    origin: "https://web.example.test",
    assign: vi.fn(),
  };
  const storage = new Map<string, string>();
  vi.stubGlobal("window", frame);
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("sessionStorage", {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  });
  const signIn = await import("./connection-sign-in");
  return { ...signIn, frame, target, open, location, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ["connections:connect", "google", "gmail"],
  ["connections:reauthorize", "microsoft", "outlook"],
  ["gmail:addAccount", "google", "gmail"],
  ["gmail:addOutlookAccount", "microsoft", "outlook"],
])(
  "opens a blank popup immediately for %s and navigates with core's grants",
  async (channel, provider, service) => {
    const { frame, open, target, prepareSignIn } = await setup();
    const pending = prepareSignIn(channel, { provider, services: ["calendar"] })!;
    expect(open).toHaveBeenCalledOnce();
    expect(target.location.href).toBe("about:blank");
    const { kind, result } = pending.action;
    if ((kind !== "googleSignIn" && kind !== "outlookSignIn") || typeof result !== "function")
      throw new Error("Missing consent action");
    const consent = result({ loginHint: "user@example.test", services: ["mail", "calendar"] });
    const url = new URL(target.location.href);
    expect(url.pathname).toBe("/v1/" + service + "/authorize");
    expect(url.searchParams.get("login_hint")).toBe("user@example.test");
    expect(url.searchParams.get("services")).toBe("mail,calendar");
    for (const source of [popup(), target])
      frame.dispatchEvent(
        Object.assign(new Event("message"), {
          origin: relay,
          source,
          data: {
            type: "otter:" + service + "-sign-in",
            result: { email: source === target ? "right" : "wrong" },
          },
        }),
      );
    await expect(consent).resolves.toEqual({ email: "right" });
    pending.close();
    expect(target.closed).toBe(true);
  },
);

it("closes a rejected request's popup without cancelling its replacement", async () => {
  const { prepareSignIn, open, target } = await setup();
  const first = prepareSignIn("connections:connect", { provider: "google" })!;
  const replacement = popup();
  open.mockReturnValue(replacement);
  const second = prepareSignIn("connections:connect", { provider: "microsoft" })!;
  first.close();
  expect(target.closed).toBe(true);
  expect(replacement.closed).toBe(false);
  const { kind, result } = first.action;
  if (kind !== "googleSignIn" || typeof result !== "function")
    throw new Error("Missing consent action");
  await expect(result({})).rejects.toThrow();
  expect(replacement.location.href).toBe("about:blank");
  second.close();
  expect(replacement.closed).toBe(true);
});

it("ignores a delayed cancellation from a different account", async () => {
  const { prepareSignIn, cancelSignIn, target } = await setup();
  const next = prepareSignIn("connections:connect", { provider: "google", owner: "next" })!;
  cancelSignIn("previous");
  expect(target.closed).toBe(false);
  cancelSignIn("next");
  expect(target.closed).toBe(true);
  next.close();
});

it("consumes a full-page return once, without starting another popup", async () => {
  const result = { email: "first@example.test" };
  const { prepareSignIn, redirectedConnection, open, storage } = await setup(
    "#gmail-sign-in=" + encodeURIComponent(JSON.stringify({ result })),
  );
  storage.set("otter:connectionOwner", "first");
  const returned = redirectedConnection("first");
  expect(returned).toEqual({ owner: "first", provider: "google", email: result.email });
  const pending = prepareSignIn("connections:connect", returned)!;
  const action = pending.action;
  if (action.kind !== "googleSignIn" || typeof action.result !== "function")
    throw new Error("Missing consent action");
  await expect(action.result({})).resolves.toEqual(result);
  pending.close();
  expect(redirectedConnection("first")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("discards a full-page return if the signed-in profile changed", async () => {
  const { redirectedConnection, storage, open, prepareSignIn } = await setup(
    "#gmail-sign-in=" +
      encodeURIComponent(JSON.stringify({ result: { email: "first@example.test" } })),
  );
  storage.set("otter:connectionOwner", "first");
  expect(redirectedConnection("second")).toBeNull();
  const pending = prepareSignIn("connections:connect", { provider: "google", owner: "second" })!;
  expect(open).toHaveBeenCalledOnce();
  pending.close();
});

it("does not start consent for other providers or actions", async () => {
  const { prepareSignIn, open } = await setup();
  expect(prepareSignIn("connections:connect", { provider: "imap" })).toBeUndefined();
  expect(prepareSignIn("connections:disconnect", { provider: "google" })).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
});

it("closes only the Todoist popup belonging to the failed invocation", async () => {
  const { prepareSignIn, target, open } = await setup();
  const first = prepareSignIn("todoist:signIn", {})!;
  const replacement = popup();
  open.mockReturnValue(replacement);
  const second = prepareSignIn("connections:reauthorize", { provider: "todoist" })!;
  first.close();
  expect(target.closed).toBe(true);
  expect(replacement.closed).toBe(false);
  expect(second.action.kind).toBe("todoistSignIn");
  second.close();
  expect(replacement.closed).toBe(true);
});
