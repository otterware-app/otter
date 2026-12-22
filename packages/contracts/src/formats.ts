import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as G from "effect/SchemaGetter";

// A decoded dictionary may be copied onto an object with a prototype setter.
export const recordKey = S.String.check(S.makeFilter((key) => key !== "__proto__"));

export const emailAddress = S.String.check(
  S.makeFilter(
    (value) => {
      const [local = "", domain, extra] = value.split("@");
      return (
        extra === undefined &&
        !!domain &&
        /^[a-z0-9_+-]$/i.test(local.slice(-1)) &&
        local.split(".").every((part) => /^[a-z0-9_'+-]+$/i.test(part)) &&
        /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(domain)
      );
    },
    { message: "Invalid email address", toJsonSchema: () => ({ format: "email" }) },
  ),
);

export const utcTimestamp = S.String.check(
  S.makeFilter(
    (value) => {
      if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/.test(value))
        return false;
      const date = new Date(value.slice(0, 10));
      return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value.slice(0, 10));
    },
    { message: "Invalid ISO datetime", toJsonSchema: () => ({ format: "date-time" }) },
  ),
);

const parseUrl = S.decodeUnknownOption(S.URLFromString);
export const urlString = S.Trim.check(
  S.makeFilter((value) => Option.isSome(parseUrl(value)), {
    message: "Invalid URL",
    toJsonSchema: () => ({ format: "uri" }),
  }),
).pipe(
  S.decode({
    decode: G.transform((value) => value.replace(/[\t\n\r]/g, "")),
    encode: G.passthrough(),
  }),
);
