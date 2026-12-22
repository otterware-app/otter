import { SqlError } from "effect/sql/SqlError";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import { apiErrorSchema } from "@otter/contracts/drive";
import { validationDetails } from "./validation";
import type { StorageError } from "./storage/driver";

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

const readError = S.decodeUnknownSync(apiErrorSchema);

export function requestBody<A>(schema: S.ConstraintDecoder<A>) {
  const decode = S.decodeUnknownEffect(schema, { errors: "all", reportInput: true });
  return (request: Request) =>
    parseJson(request).pipe(
      Effect.flatMap(decode),
      Effect.catchTag("SchemaError", (error) => Effect.fail(invalid(error))),
    );
}

const invalid = (error: S.SchemaError) =>
  new HttpError(
    400,
    "validation_error",
    "The request was invalid.",
    validationDetails(error.issue),
  );

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return Response.json(data, { ...init, headers });
}

function httpResponse(error: HttpError) {
  return json(
    readError({ error: { code: error.code, message: error.message, details: error.details } }),
    { status: error.status },
  );
}

function internalError(error: unknown): Response {
  if (S.isSchemaError(error)) return httpResponse(invalid(error));
  console.error(error instanceof SqlError ? error.reason.cause : error);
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

export const respond = <R>(
  answer: Effect.Effect<Response, Error | SqlError | HttpError | StorageError, R>,
) =>
  answer.pipe(
    Effect.catchTag("HttpError", (error) => Effect.succeed(httpResponse(error))),
    Effect.catchTag("StorageError", (error) =>
      Effect.succeed(
        json({ error: { code: "storage_error", message: error.message } }, { status: 502 }),
      ),
    ),
    Effect.catchCause((cause) => Effect.succeed(internalError(Cause.squash(cause)))),
  );
