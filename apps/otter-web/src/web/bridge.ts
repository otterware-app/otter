import { prepareTodoistPopup, closeTodoistPopup, authorizeTodoistPopup } from "./todoist-auth";
/**
 * `window.desktopBridge` in a browser: the same API the desktop's preload
 * gives the renderer, backed by the mail backend (backend.ts: a Web Worker
 * shared by every open tab). The renderer can't tell the difference, except
 * through `features`, which switch off what only the Mac app has.
 *
 * A few things belong to the page itself: window-level channels (settings
 * navigation, ⌘W), and whatever needs the user's click to be allowed (file
 * pickers, Google's and Microsoft's sign-in popups). Those start right when the renderer
 * invokes the channel, and the backend's request picks up what they return.
 */

import type { MeResponse, OutlookSignInResult } from "@otter/contracts/relay";
import type { DesktopBridge, NativeThemeInfo, ThemeSource } from "@otter/contracts";

import { connectBackend, type StartedAction } from "./backend";
import { detectLanguage, hasBuiltInTranslator, translate } from "./translator";
import { webUpdates } from "./updates";
import {
  SIGN_IN_CANCELLED,
  type GoogleSignInResult,
  type PageEffect,
  type PageRequests,
} from "./protocol";
import { RELAY_URL } from "./relay";

const THEME_SOURCE_KEY = "otter:theme-source";
const TITLE = __DEMO__ ? "Otter (demo)" : "Otter";
if (__DEMO__) document.title = TITLE;

type Listener = (params: unknown) => void;

const listeners = new Map<string, Set<Listener>>();
function emit(channel: string, params?: unknown): void {
  for (const listener of listeners.get(channel) ?? []) listener(params);
}

function pickFiles(): Promise<PageRequests["pickFiles"]["result"]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.addEventListener("cancel", () => resolve([]));
    input.addEventListener("change", async () => {
      const files = [...(input.files ?? [])];
      resolve(
        await Promise.all(
          files.map(async (file) => ({
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            bytes: new Uint8Array(await file.arrayBuffer()),
          })),
        ),
      );
    });
    input.click();
  });
}

const ADD_OWN_MAILBOX = "otter:addOwnMailbox";

let signInPopup: Window | null = null;

type SignInResults = { gmail: GoogleSignInResult; outlook: OutlookSignInResult };
type SignInProvider = keyof SignInResults;
const PROVIDER_NAMES: Record<SignInProvider, string> = { gmail: "Google", outlook: "Microsoft" };

type SignInMessage = { result?: SignInResults[SignInProvider]; error?: string };

let returnedSignIn: (SignInMessage & { provider: SignInProvider }) | null = (() => {
  const match = /^#(gmail|outlook)-sign-in=(.+)$/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const message = JSON.parse(decodeURIComponent(match[2]!)) as SignInMessage;
    return { ...message, provider: match[1] as SignInProvider };
  } catch {
    return null;
  }
})();

function signIn<P extends SignInProvider>(
  provider: P,
  loginHint?: string,
  services?: readonly string[],
): Promise<SignInResults[P]> {
  const failed = `${PROVIDER_NAMES[provider]} sign-in failed.`;
  const returned = returnedSignIn?.provider === provider ? returnedSignIn : null;
  if (returned) returnedSignIn = null;
  if (returned?.result) return Promise.resolve(returned.result as SignInResults[P]);
  if (returned) return Promise.reject(new Error(returned.error ?? failed));

  const url = new URL(`${RELAY_URL}/v1/${provider}/authorize`);
  if (loginHint) url.searchParams.set("login_hint", loginHint);
  if (services?.length) url.searchParams.set("services", services.join(","));
  signInPopup?.close();
  const popup = window.open(url, `otter-${provider}-sign-in`, "popup,width=520,height=680");
  if (!popup) {
    location.assign(url);
    return new Promise(() => {});
  }
  signInPopup = popup;
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener("message", onMessage);
      clearInterval(closedCheck);
      if (signInPopup === popup) signInPopup = null;
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; result?: SignInResults[P]; error?: string };
      if (
        event.origin !== new URL(RELAY_URL).origin ||
        data?.type !== `otter:${provider}-sign-in`
      ) {
        return;
      }
      done();
      if (data.result) resolve(data.result);
      else reject(new Error(data.error ?? failed));
    };
    const closedCheck = setInterval(() => {
      if (!popup || popup.closed) {
        done();
        reject(new Error(SIGN_IN_CANCELLED));
      }
    }, 500);
    window.addEventListener("message", onMessage);
  });
}

function saveBytes(name: string, bytes: Uint8Array, open: boolean): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  if (open) {
    window.open(url, "_blank", "noopener");
  } else {
    const link = Object.assign(document.createElement("a"), { href: url, download: name });
    link.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

let pendingOpenMessage: { accountId: string; messageId: string; mailbox?: string } | null = null;
const shownNotifications = new Set<{
  notification: Notification;
  id?: string;
  chat?: string;
  owner?: string;
}>();

function applyEffect(effect: PageEffect): void {
  switch (effect.kind) {
    case "notify":
      if ("Notification" in window && Notification.permission === "granted") {
        const icon = effect.icon ?? (effect.category === "agent" ? "/agent-icon.png" : undefined);
        const notification = new Notification(effect.title, {
          body: [effect.subtitle, effect.body].filter(Boolean).join(" · "),
          ...(icon ? { icon } : {}),
          ...(effect.id || effect.chat ? { tag: effect.id ?? effect.chat } : {}),
          ...(effect.silent !== undefined ? { silent: effect.silent } : {}),
        });
        const shown = { notification, id: effect.id, chat: effect.chat, owner: effect.owner };
        shownNotifications.add(shown);
        notification.addEventListener("close", () => shownNotifications.delete(shown));
        notification.addEventListener("click", () => {
          shownNotifications.delete(shown);
          window.focus();
          notification.close();
          if (effect.chat)
            emit(
              "agent:openChat",
              effect.owner ? { id: effect.chat, owner: effect.owner } : effect.chat,
            );
          if (effect.event) emit("calendar:openEvent", effect.event);
          if (!effect.open) return;
          pendingOpenMessage = effect.open;
          emit("mail:open");
        });
      }
      break;
    case "dismissNotification":
      for (const shown of shownNotifications) {
        if (
          (effect.owner && effect.owner === shown.owner) ||
          (effect.id && shown.id === effect.id) ||
          (effect.chat && shown.chat === effect.chat)
        ) {
          shownNotifications.delete(shown);
          shown.notification.close();
        }
      }
      break;
    case "badge":
      document.title = effect.count > 0 ? `(${effect.count}) ${TITLE}` : TITLE;
      void navigator.setAppBadge?.(effect.count).catch(() => {});
      break;
    case "download":
    case "open":
      saveBytes(effect.name, effect.bytes, effect.kind === "open");
      break;
  }
}

const backend = connectBackend({
  onEvent: emit,
  async onRequest(kind, params) {
    if (kind === "todoistSignIn") {
      const p = params as PageRequests["todoistSignIn"]["params"];
      if (p.close) {
        closeTodoistPopup();
        return "" as never;
      }
      return authorizeTodoistPopup(p.url!) as never;
    }
    if (kind === "detectLanguage") {
      return detectLanguage((params as PageRequests["detectLanguage"]["params"]).text) as never;
    }
    if (kind === "translate") {
      const { texts, source, target } = params as PageRequests["translate"]["params"];
      return translate(texts, source, target) as never;
    }
    const { loginHint, services } =
      (params as { loginHint?: string; services?: string[] } | undefined) ?? {};
    const action =
      kind === "pickFiles"
        ? pickFiles()
        : signIn(kind === "outlookSignIn" ? "outlook" : "gmail", loginHint, services);
    return action as never;
  },
  onEffect: applyEffect,
  onFailed: (error) => console.error("The mail backend failed to start:", error),
});

let settingsTarget: unknown = null;

const pageChannels: Record<string, (params: unknown) => unknown> = {
  "window:open": (params) => {
    const href = (params as { href?: unknown } | undefined)?.href;
    if (typeof href === "string" && href.startsWith("/")) window.open(href, "_blank", "noopener");
  },
  "window:openSettings": (params) => {
    settingsTarget = params;
    emit("settings:open");
  },
  "window:getSettingsTarget": () => {
    const target = settingsTarget;
    settingsTarget = null;
    return target;
  },
  "window:takePendingOpenMessage": () => {
    const target = pendingOpenMessage;
    pendingOpenMessage = null;
    return target;
  },
  "window:closeMain": () => {},
  "app:takePendingMailto": () => null,
  "edit:nativeUndo": () => document.execCommand("undo"),
  "edit:nativeRedo": () => document.execCommand("redo"),
};

async function invoke<T>(channel: string, params?: unknown): Promise<T> {
  const local = pageChannels[channel];
  if (local) return (await local(params)) as T;

  let started: StartedAction | undefined;
  if (channel === "todoist:signIn") prepareTodoistPopup();
  if (
    channel === "gmail:pickAttachments" ||
    channel === "otterDrive:uploadPicked" ||
    channel === "otterDrive:uploadVersion"
  )
    started = { kind: "pickFiles", result: pickFiles() };
  const { email, services } = (params as { email?: string; services?: string[] } | undefined) ?? {};
  if (channel === "gmail:addAccount" && !__DEMO__) {
    started = { kind: "googleSignIn", result: signIn("gmail", email, services) };
  }
  if (channel === "gmail:addOutlookAccount" && !__DEMO__) {
    started = { kind: "outlookSignIn", result: signIn("outlook", email, services) };
  }
  if (channel === "gmail:cancelAddAccount") signInPopup?.close();

  if (channel === "otter:signIn") {
    const result = await backend.invoke<{ redirectTo?: string } | null>(channel, {
      ...(params as object),
      callbackURL: location.href,
    });
    if (result?.redirectTo) {
      sessionStorage.setItem(ADD_OWN_MAILBOX, "1");
      location.assign(result.redirectTo);
    }
    return result as T;
  }
  if (channel === "otter:signOut" && !__DEMO__) {
    const form = document.createElement("form");
    form.method = "post";
    form.action = `${RELAY_URL}/v1/auth/browser-sign-out/start`;
    document.body.appendChild(form);
    form.submit();
    return undefined as T;
  }
  let result: T;
  try {
    result = await backend.invoke<T>(channel, params, started);
  } catch (error) {
    if (channel === "todoist:signIn") closeTodoistPopup();
    throw error;
  }
  if (channel === "otter:signOut" || channel === "otter:deleteAccount") location.assign("/");
  return result;
}

// ── Theme (a browser can't change prefers-color-scheme; store the choice) ──

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function themeSource(): ThemeSource {
  const stored = localStorage.getItem(THEME_SOURCE_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function themeInfo(): NativeThemeInfo {
  const source = themeSource();
  return {
    shouldUseDarkColors: source === "system" ? darkQuery.matches : source === "dark",
    themeSource: source,
    shouldUseHighContrastColors: window.matchMedia("(prefers-contrast: more)").matches,
    prefersReducedTransparency: window.matchMedia("(prefers-reduced-transparency: reduce)").matches,
  };
}

export const webBridge: DesktopBridge = {
  platform: "web",
  features: {
    windowControls: null,
    historyButtons: false,
    swipeNavigation: false,
    launchAtLogin: false,
    dockBadge: false,
    defaultMailApp: false,
    translation: hasBuiltInTranslator,
    dragOut: false,
    openFiles: false,
    externalAgent: false,
    localAgents: false,
    browser: false,
    phoneCalls: /mac/i.test(navigator.platform),
    menuBar: false,
    windowGlass: false,
  },
  invoke,
  on(channel, listener) {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  },
  openExternal: async (url) => void window.open(url, "_blank", "noopener"),
  region: async () => new Intl.Locale(navigator.language).maximize().region,
  nativeTheme: {
    getInfo: async () => themeInfo(),
    async setThemeSource(source) {
      if (source === "system") localStorage.removeItem(THEME_SOURCE_KEY);
      else localStorage.setItem(THEME_SOURCE_KEY, source);
      window.dispatchEvent(new Event("otter:theme-change"));
    },
  },
  updates: webUpdates,
};

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") backend.resume();
});

window.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey)) return;
  if (event.altKey || event.defaultPrevented) return;
  const target = event.target;
  if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable]")) return;
  event.preventDefault();
  emit(event.shiftKey ? "edit:redo" : "edit:undo");
});

// Notifications need permission, which browsers only ask for after a click.
if ("Notification" in window && Notification.permission === "default") {
  window.addEventListener("pointerdown", () => void Notification.requestPermission(), {
    once: true,
  });
}

async function addOwnMailbox(email: string): Promise<void> {
  const accounts = await invoke<{ email: string; signedOut?: boolean }[]>("gmail:listAccounts");
  if (accounts.some((a) => a.email.toLowerCase() === email && !a.signedOut)) return;
  const me = await fetch(`${RELAY_URL}/v1/me`, { credentials: "include" })
    .then((r) => (r.ok ? (r.json() as Promise<MeResponse>) : null))
    .catch(() => null);
  // Before Otter Accounts named sign-in methods, every account was a Google one.
  const methods = me?.user.signInMethods ?? ["google"];
  if (methods.includes("google")) void invoke("gmail:addAccount", { email });
  else if (methods.includes("microsoft") && me?.outlook) {
    void invoke("gmail:addOutlookAccount", { email });
  }
}

/**
 * The web app needs an Otter account (it holds the Gmail sign-ins): sign in
 * first. The demo's mailboxes need none.
 */
export async function requireOtterAccount(): Promise<void> {
  if (__DEMO__) return;
  const state = await invoke<{ user: { email: string } | null }>("otter:getState");
  if (!state.user) await invoke("otter:signIn");
  if (returnedSignIn?.result) {
    const channel =
      returnedSignIn.provider === "outlook" ? "gmail:addOutlookAccount" : "gmail:addAccount";
    void invoke(channel, { email: returnedSignIn.result.email });
  } else if (state.user && sessionStorage.getItem(ADD_OWN_MAILBOX)) {
    sessionStorage.removeItem(ADD_OWN_MAILBOX);
    void addOwnMailbox(state.user.email.toLowerCase());
  }
  webBridge.on("otter:state", (next) => {
    if (!(next as { user: unknown }).user) location.assign("/");
  });
}
