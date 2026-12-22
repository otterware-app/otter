import * as S from "effect/Schema";
import type { OutlookSignInResult } from "@otter/contracts/relay";
import type { StartedAction } from "./backend";
import { SIGN_IN_CANCELLED, type GoogleSignInResult, type PageRequests } from "./protocol";
import { RELAY_URL } from "./relay";
import { prepareTodoistPopup, authorizeTodoistPopup } from "./todoist-auth";

const REDIRECT_OWNER = "otter:connectionOwner";
type Ticket = { popup: Window | null; owner?: string | null; returned: SignInMessage | null };
let active: Ticket | null = null;

type SignInResults = { gmail: GoogleSignInResult; outlook: OutlookSignInResult };
type SignInProvider = keyof SignInResults;
const PROVIDER_NAMES: Record<SignInProvider, string> = { gmail: "Google", outlook: "Microsoft" };

type SignInMessage = { result?: SignInResults[SignInProvider]; error?: string };

const isSignIn = S.is(
  S.Struct({ result: S.optional(S.Struct({ email: S.String })), error: S.optional(S.String) }),
);
const readSignIn = S.decodeUnknownSync(
  S.fromJsonString(S.declare((value): value is SignInMessage => isSignIn(value))),
);
let returnedSignIn: (SignInMessage & { provider: SignInProvider }) | null = (() => {
  const match = /^#(gmail|outlook)-sign-in=(.+)$/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const message = readSignIn(decodeURIComponent(match[2]!));
    return { ...message, provider: match[1] as SignInProvider };
  } catch {
    return null;
  }
})();

function signIn<P extends SignInProvider>(
  provider: P,
  ticket: Ticket,
  { loginHint, services, sharedMail }: PageRequests["outlookSignIn"]["params"],
): Promise<SignInResults[P]> {
  const { popup, returned } = ticket;
  if (ticket !== active || popup?.closed) return Promise.reject(new Error(SIGN_IN_CANCELLED));
  const failed = `${PROVIDER_NAMES[provider]} sign-in failed.`;
  if (returned?.result) return Promise.resolve(returned.result as SignInResults[P]);
  if (returned) return Promise.reject(new Error(returned.error ?? failed));

  const url = new URL(`${RELAY_URL}/v1/${provider}/authorize`);
  if (provider === "outlook" && sharedMail) url.searchParams.set("sharedMail", sharedMail);
  if (loginHint) url.searchParams.set("login_hint", loginHint);
  if (services?.length) url.searchParams.set("services", services.join(","));
  if (!popup) {
    if (ticket.owner) sessionStorage.setItem(REDIRECT_OWNER, ticket.owner);
    else sessionStorage.removeItem(REDIRECT_OWNER);
    location.assign(url);
    return new Promise(() => {});
  }
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener("message", onMessage);
      clearInterval(closedCheck);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; result?: SignInResults[P]; error?: string };
      if (
        active !== ticket ||
        event.source !== popup ||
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
      if (ticket !== active || popup.closed) {
        done();
        reject(new Error(SIGN_IN_CANCELLED));
      }
    }, 500);
    window.addEventListener("message", onMessage);
    popup.location.href = url.href;
  });
}

export function redirectedConnection(owner: string | null) {
  if (!returnedSignIn) return null;
  const previous = sessionStorage.getItem(REDIRECT_OWNER);
  sessionStorage.removeItem(REDIRECT_OWNER);
  if (!returnedSignIn.result || (previous && previous !== owner)) {
    returnedSignIn = null;
    return null;
  }
  return {
    provider: returnedSignIn.provider === "gmail" ? "google" : "microsoft",
    email: returnedSignIn.result.email,
    owner,
  };
}

export function cancelSignIn(owner?: string | null) {
  if (owner !== undefined && owner !== active?.owner) return;
  active?.popup?.close();
  active = null;
}

type Preparation = { action: StartedAction; close: () => void };

export function prepareSignIn(channel: string, params: unknown): Preparation | undefined {
  const request = params as { provider?: unknown; owner?: unknown } | undefined;
  let provider: unknown;
  if (channel === "connections:connect" || channel === "connections:reauthorize")
    provider = request?.provider;
  else if (channel === "gmail:addAccount") provider = "google";
  else if (channel === "gmail:addOutlookAccount") provider = "microsoft";
  else if (channel === "todoist:signIn") provider = "todoist";
  if (provider === "todoist") {
    const target = prepareTodoistPopup();
    return {
      action: {
        kind: "todoistSignIn",
        result: ({ url }) => (url ? authorizeTodoistPopup(target, url) : Promise.resolve("")),
      },
      close: () => target.close(),
    };
  }
  if (provider !== "google" && provider !== "microsoft") return;
  cancelSignIn();
  const google = provider === "google";
  const returning = returnedSignIn?.provider === (google ? "gmail" : "outlook");
  // Keep the click's popup permission, but wait for core's merged grants and account check.
  const ticket: Ticket = {
    popup: returning ? null : window.open("about:blank", "_blank", "popup,width=520,height=680"),
    owner:
      request?.owner === null || typeof request?.owner === "string" ? request.owner : undefined,
    returned: returning ? returnedSignIn : null,
  };
  if (returning) returnedSignIn = null;
  active = ticket;
  return {
    action: google
      ? { kind: "googleSignIn", result: (request) => signIn("gmail", ticket, request) }
      : { kind: "outlookSignIn", result: (request) => signIn("outlook", ticket, request) },
    close: () => {
      if (active === ticket) cancelSignIn();
    },
  };
}
