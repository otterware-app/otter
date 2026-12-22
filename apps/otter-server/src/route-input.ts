import { D1Client } from "@effect/sql-d1/D1Client";
import { databaseCause, runDb } from "./database.ts";
import type { Issue } from "effect/SchemaIssue";
import { validator } from "hono/validator";
import * as G from "effect/SchemaGetter";
import { emailAddress, recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import * as S from "effect/Schema";
import { type Env, type App } from "./env.ts";

export class Refused extends Data.TaggedError("Refused")<{
  status: ContentfulStatusCode;
  message?: string;
}> {}
export const database: MiddlewareHandler<App> = (c, next) =>
  runDb(
    c.env,
    Effect.gen(function* () {
      c.set("sql", yield* D1Client);
      yield* Effect.promise(next);
    }),
  );
export function respond<A>(
  c: { var: Pick<App["Variables"], "sql"> },
  work: Effect.Effect<A, Error | Refused, D1Client>,
) {
  return Effect.runPromise(
    work.pipe(
      Effect.provideService(D1Client, c.var.sql),
      Effect.mapError(databaseCause),
      Effect.catchTag("Refused", ({ status, message }) =>
        Effect.fail(new HTTPException(status, { message })),
      ),
    ),
  );
}

export const hub = (env: Env, userId: string) => env.USER_HUB.get(env.USER_HUB.idFromName(userId));

export function input<T extends "json" | "query" | "param", A>(
  target: T,
  schema: S.ConstraintDecoder<A>,
  {
    strict,
    invalid = rejectInvalid,
  }: { strict?: boolean; invalid?: (issue: Issue, value: unknown) => Response } = {},
) {
  const read = S.decodeUnknownResult(schema, {
    onExcessProperty: strict ? "error" : "ignore",
    errors: strict ? "all" : "first",
  });
  return validator(target, (value) => {
    const result = read(value);
    return result._tag === "Success" ? result.success : invalid(result.failure.issue, value);
  });
}

// The field and why, never what it held: a client reports the refusal, so it says what to fix.
function rejectInvalid(issue: Issue, value: unknown): never {
  const path: PropertyKey[] = [];
  function code(i: Issue): string {
    switch (i._tag) {
      case "Composite":
        return code(
          i.issues.find(
            (child) => child._tag !== "Pointer" || child.issue._tag !== "UnexpectedKey",
          ) ?? i.issues[0],
        );
      case "Pointer":
        if (i.issue._tag === "UnexpectedKey") return "unrecognized_keys";
        for (const key of i.path) {
          path.push(key);
          value = value && typeof value === "object" ? Reflect.get(value, key) : undefined;
        }
        if (path.at(-2) === "ref" && path.at(-1) === "kind") return "invalid_union";
        return code(i.issue);
      case "Encoding":
        return code(i.issue);
      case "AnyOf": {
        if (i.issues.length) return code(i.issues[0]);
        const first = i.ast.types[0];
        if (
          first?._tag === "Objects" &&
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value)
        ) {
          path.push(path.at(-1) === "ref" ? "kind" : "op");
          return "invalid_union";
        }
        return first?._tag === "Literal" ||
          (first?._tag === "Union" && first.types[0]?._tag === "Literal")
          ? "invalid_value"
          : "invalid_type";
      }
      case "MissingKey":
        return ["security", "environment", "mode", "role", "provider"].includes(String(path.at(-1)))
          ? "invalid_value"
          : "invalid_type";
      case "Filter":
        return filterCode(i, path, value);
      case "InvalidType":
        return i.ast._tag === "Literal" ? "invalid_value" : "invalid_type";
      default:
        return "invalid_type";
    }
  }
  const reason = code(issue);
  throw new HTTPException(400, {
    message: `Invalid request: ${path.map(String).join(".") || "body"} (${reason}).`,
  });
}

export const mailbox = S.String.pipe(
  S.decode({ decode: G.transform((value) => value.trim().toLowerCase()), encode: G.passthrough() }),
).pipe(S.decodeTo(emailAddress));

/** Everywhere but the demo's local relay, these routes don't exist. */
export const demoOnly: MiddlewareHandler<App> = (c, next) => {
  if (c.env.DEV_DEMO !== "true") throw new HTTPException(404, { message: "Not found." });
  return next();
};

const mailServer = S.Struct({
  host: S.Trim.check(S.isMinLength(1), S.isMaxLength(253)),
  port: S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(65535)),
  security: S.Literals(["tls", "starttls"]),
});

const extras = [S.Record(recordKey, S.Unknown)] as const;
const storedServer = S.StructWithRest(mailServer, extras);
export const linkedSettings = S.StructWithRest(
  S.Struct({
    username: S.String.check(S.isMinLength(1), S.isMaxLength(320)),
    imap: storedServer,
    smtp: storedServer,
  }),
  extras,
);

function filterCode(
  i: Extract<Issue, { _tag: "Filter" }>,
  path: PropertyKey[],
  value: unknown,
): string {
  switch (i.filter.annotations?.representation?.id) {
    case "effect/schema/isMinLength":
    case "effect/schema/isGreaterThan":
    case "effect/schema/isGreaterThanOrEqualTo":
      return "too_small";
    case "effect/schema/isMaxLength":
    case "effect/schema/isLessThanOrEqualTo":
      return "too_big";
    case "effect/schema/isInt":
      return typeof value === "number" && Number.isInteger(value)
        ? value > 0
          ? "too_big"
          : "too_small"
        : "invalid_type";
    case "effect/schema/isPattern":
      return "invalid_format";
    default:
      if (path.at(-1) === "settings" && value && typeof value === "object") {
        const key = Object.keys(value).find((k) => k.length > 64);
        if (key) {
          path.push(key);
          return "invalid_key";
        }
      }
      return ["email", "mailboxes"].some((key) => path.includes(key)) ? "invalid_format" : "custom";
  }
}
