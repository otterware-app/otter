import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import type { ZodType } from "zod";
import { attempt, evaluate } from "@otter/shared/effects";
import { apiErrorSchema } from "@otter/contracts/drive";
import { ZodError } from "zod";
import { StorageError } from "./storage/driver";

export class HttpError extends Data.TaggedError("HttpError")<{
  status: number;
  code: string;
  message: string;
  details?: unknown;
}> {
  constructor(status: number, code: string, message: string, details?: unknown) {
    super({ status, code, message, details });
  }
}

export const parse = <A>(schema: ZodType<A>, value: unknown) => evaluate(() => schema.parse(value));

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return Response.json(data, { ...init, headers });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return json(
      apiErrorSchema.parse({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      }),
      { status: error.status },
    );
  }
  if (error instanceof StorageError) {
    // A connected bucket refused or failed; its reason helps its owner fix it.
    return json({ error: { code: "storage_error", message: error.message } }, { status: 502 });
  }
  if (error instanceof ZodError) {
    return json(
      {
        error: {
          code: "validation_error",
          message: "The request was invalid.",
          details: error.issues,
        },
      },
      { status: 400 },
    );
  }
  console.error(error);
  return json(
    {
      error: { code: "internal_error", message: "An internal error occurred." },
    },
    { status: 500 },
  );
}

export const parseJson = (request: Request) =>
  attempt(() => request.json()).pipe(
    Effect.mapError(() => new HttpError(400, "invalid_json", "Expected a JSON request body.")),
  );

export const respond = (answer: Effect.Effect<Response, Error | HttpError | StorageError>) =>
  answer.pipe(
    Effect.catchTag(["HttpError", "StorageError"], (error) => Effect.succeed(errorResponse(error))),
    Effect.catchCause((cause) => Effect.succeed(errorResponse(Cause.squash(cause)))),
  );
