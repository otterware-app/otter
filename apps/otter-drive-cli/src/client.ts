import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { z } from "zod";
import { apiErrorSchema } from "@otter/contracts/drive";
import { attempt, evaluate } from "@otter/shared/effects";
import type { Profile } from "./config";

export class ApiFailure extends Data.TaggedError("ApiFailure")<{
  code: string | undefined;
  message: string;
}> {}

const deviceError = z.object({
  error: z.string(),
  error_description: z.unknown().optional(),
  message: z.unknown().optional(),
});
export const parse = <A>(schema: z.ZodType<A>, value: unknown) =>
  evaluate(() => schema.parse(value));

export class ApiClient {
  readonly baseUrl: string;
  constructor(private readonly profile: Profile) {
    this.baseUrl = profile.apiUrl.replace(/\/$/, "");
  }

  private raw(path: string, init: RequestInit = {}, accept = "*/*") {
    const { profile, baseUrl } = this;
    return Effect.gen(function* () {
      const signal = yield* Effect.abortSignal;
      const response = yield* attempt(() => {
        const headers = new Headers(init.headers);
        headers.set("accept", accept);
        if (profile.apiKey) headers.set("x-api-key", profile.apiKey);
        if (profile.accessToken) headers.set("authorization", `Bearer ${profile.accessToken}`);
        if (profile.folderId) headers.set("x-otterdrive-folder", profile.folderId);
        if (init.body && typeof init.body === "string" && !headers.has("content-type"))
          headers.set("content-type", "application/json");
        return fetch(path.startsWith("http") ? path : `${baseUrl}${path}`, {
          ...init,
          headers,
          signal,
        });
      });
      if (response.ok) return response;
      const body = yield* attempt(() => response.json()).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      const api = apiErrorSchema.safeParse(body).data?.error;
      const device = deviceError.safeParse(body).data;
      return yield* new ApiFailure({
        code: api?.code ?? device?.error,
        message:
          api?.message ??
          (device
            ? `${device.error}: ${String(device.error_description ?? device.message ?? "")}`
            : `${response.status} ${response.statusText}`),
      });
    });
  }

  bytes(path: string) {
    return this.raw(path).pipe(
      Effect.flatMap((response) => attempt(() => response.arrayBuffer())),
      Effect.scoped,
    );
  }

  request(path: string, init: RequestInit = {}): Effect.Effect<unknown, Error | ApiFailure> {
    return this.raw(path, init, "application/json").pipe(
      Effect.flatMap((response) =>
        response.status === 204 ? Effect.void : attempt(() => response.json()),
      ),
      Effect.scoped,
    );
  }
  get(path: string) {
    return this.request(path);
  }
  post(path: string, body?: unknown) {
    return this.request(path, {
      method: "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  patch(path: string, body: unknown) {
    return this.request(path, { method: "PATCH", body: JSON.stringify(body) });
  }
  put(path: string, body: unknown) {
    return this.request(path, { method: "PUT", body: JSON.stringify(body) });
  }
  delete(path: string) {
    return this.request(path, { method: "DELETE" });
  }
}
