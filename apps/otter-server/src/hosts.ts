import { recordKey } from "@otter/contracts/formats";
/** Where a relay host's sign-ins and CORS lead: its web app, and the domain its cookies cover. */
import * as S from "effect/Schema";
const hosts = S.Record(recordKey, S.Struct({ app: S.String, cookieDomain: S.optional(S.String) }));
const read = S.decodeUnknownSync(hosts);
type HostEnv = {
  /** JSON: other relay origins → their web app (and cookie domain), each with its own registered callbacks. */
  RELAY_HOSTS?: string;
  BETTER_AUTH_URL: string;
  APP_ORIGIN: string;
  COOKIE_DOMAIN?: string;
};

/**
 * The env as the relay host a request came in on sees it. BETTER_AUTH_URL's host keeps the env
 * as it is; another listed host builds its callbacks, CORS and cookies from its own origin.
 */
export function forHost<E extends HostEnv>(env: E, requestUrl: string): E {
  const origin = new URL(requestUrl).origin;
  if (!env.RELAY_HOSTS || origin === new URL(env.BETTER_AUTH_URL).origin) return env;
  const host = read(JSON.parse(env.RELAY_HOSTS))[origin];
  if (!host) return env;
  return {
    ...env,
    BETTER_AUTH_URL: origin,
    APP_ORIGIN: host.app,
    COOKIE_DOMAIN: host.cookieDomain,
  };
}
