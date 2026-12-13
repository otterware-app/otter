import { requestTimeout } from "../runtime/pool.ts";
import { platform } from "../runtime/platform.ts";
import { RelayError } from "./errors.ts";

export async function request<T>(
  method: string,
  route: string,
  opts: { body?: unknown; token?: string | null; signal?: AbortSignal } = {},
  host = platform(),
): Promise<T> {
  const { signal, done } = requestTimeout(20_000, opts.signal);
  try {
    let response: Response;
    try {
      response = await fetch(`${host.relayUrl}${route}`, {
        method,
        credentials: host.relaySession === "cookie" ? "include" : "omit",
        headers: {
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal,
      });
    } catch (err) {
      throw new RelayError(0, `Can't reach Otter's servers (${String(err)}).`);
    }
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      throw new RelayError(response.status, error || `The relay answered ${response.status}.`);
    }
    return (response.status === 204 ? null : await response.json()) as T;
  } finally {
    done();
  }
}
