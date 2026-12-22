import type * as AST from "effect/SchemaAST";
import type * as Issue from "effect/SchemaIssue";

type Path = readonly PropertyKey[];
type Detail = { code: string; path: Path; message: string; [key: string]: unknown };

function invalidType(ast: AST.AST | undefined, input: unknown, path: Path): Detail {
  if (ast?._tag === "Union") {
    const values = ast.types.flatMap((type) => (type._tag === "Literal" ? [type.literal] : []));
    if (values.length)
      return {
        code: "invalid_value",
        values,
        path,
        message:
          "Invalid option: expected one of " +
          values.map((value) => JSON.stringify(value)).join("|"),
      };
    return invalidType(
      ast.types.find((t) => t._tag !== "Undefined" && t._tag !== "Null"),
      input,
      path,
    );
  }
  const expected =
    ast?._tag === "Arrays"
      ? "array"
      : ast?._tag === "Objects"
        ? "object"
        : (ast?._tag.toLowerCase() ?? "string");
  const received = input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
  return {
    expected,
    code: "invalid_type",
    path,
    message: `Invalid input: expected ${expected}, received ${received}`,
  };
}

function bound(
  path: Path,
  origin: string,
  small: boolean,
  limit: number,
  inclusive = true,
): Detail {
  const unit = origin === "string" ? " characters" : origin === "array" ? " items" : "";
  const comparison = (small ? ">" : "<") + (inclusive ? "=" : "") + limit;
  const size = small ? "Too small" : "Too big";
  return {
    origin,
    code: small ? "too_small" : "too_big",
    ...(small ? { minimum: limit } : { maximum: limit }),
    inclusive,
    path,
    message: `${size}: expected ${origin} to ${unit ? "have" : "be"} ${comparison}${unit}`,
  };
}

function typeDetails(ast: AST.AST, input: unknown, path: Path): Detail[] {
  const result = [invalidType(ast, input, path)];
  const field = ast._tag === "Union" ? ast.types[0] : ast;
  if (typeof input === "string" || Array.isArray(input)) {
    for (const check of field?.checks ?? []) {
      const limits = check.annotations?.arbitraryConstraint;
      if (!limits) continue;
      const origin = typeof input === "string" ? "string" : "array";
      if (
        "minLength" in limits &&
        typeof limits.minLength === "number" &&
        input.length < limits.minLength
      )
        result.push(bound(path, origin, true, limits.minLength));
      if (
        "maxLength" in limits &&
        typeof limits.maxLength === "number" &&
        input.length > limits.maxLength
      )
        result.push(bound(path, origin, false, limits.maxLength));
    }
  }
  return result;
}
function constraint(issue: Issue.Filter, path: Path): Detail {
  const { input, filter } = issue;
  const { message, representation } = filter.annotations ?? {};
  const payload = representation?.payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    if ("source" in payload) {
      const pattern = "/" + payload.source + "/" + payload.flags;
      return {
        origin: "string",
        code: "invalid_format",
        format: "regex",
        pattern,
        path,
        message:
          typeof message === "string" ? message : "Invalid string: must match pattern " + pattern,
      };
    }
    if (typeof input === "string" || Array.isArray(input)) {
      const minimum = Number(
        "minimum" in payload ? payload.minimum : "minLength" in payload ? payload.minLength : 0,
      );
      const maximum = Number(
        "maximum" in payload ? payload.maximum : "maxLength" in payload ? payload.maxLength : 0,
      );
      const small = input.length < minimum;
      return bound(
        path,
        typeof input === "string" ? "string" : "array",
        small,
        small ? minimum : maximum,
      );
    }
    if (typeof input === "number")
      return bound(
        path,
        "number",
        true,
        0,
        representation?.id === "effect/schema/isGreaterThanOrEqualTo",
      );
  }
  if (typeof input === "number") {
    if (!Number.isInteger(input))
      return {
        expected: "int",
        format: "safeint",
        code: "invalid_type",
        path,
        message: "Invalid input: expected int, received number",
      };
    return {
      ...bound(
        path,
        "int",
        input < 0,
        input < 0 ? Number.MIN_SAFE_INTEGER : Number.MAX_SAFE_INTEGER,
      ),
      note: "Integers must be within the safe integer range.",
    };
  }
  if (message === "Invalid email address")
    return {
      origin: "string",
      code: "invalid_format",
      format: "email",
      pattern: String.raw`/^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/`,
      path,
      message,
    };
  if (message === "Invalid URL") return { code: "invalid_format", format: "url", path, message };
  return { code: "custom", path, message: typeof message === "string" ? message : "Invalid input" };
}

function compositeDetails(issue: Issue.Composite, path: Path): Detail[] {
  if (typeof issue.input === "number" && !Number.isInteger(issue.input))
    return validationDetails(issue.issues[0], path, issue.ast);
  const details = issue.issues.flatMap((child) => validationDetails(child, path, issue.ast));
  // The Azure credential check also runs after field-length failures.
  if (
    issue.ast._tag === "Objects" &&
    issue.input &&
    typeof issue.input === "object" &&
    "provider" in issue.input &&
    issue.input.provider === "azure" &&
    details.every((d) => d.code !== "invalid_type" && d.code !== "custom")
  ) {
    const input = Object.fromEntries(
      Object.entries(issue.input).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]),
    );
    for (const check of issue.ast.checks ?? []) {
      if (check._tag !== "Filter") continue;
      const failure = check.run(input, issue.ast, {});
      if (failure) details.push(...validationDetails(failure, path));
    }
  }
  return details;
}

// Drive v1 exposes individual checks, including the path of a missing property.
export function validationDetails(issue: Issue.Issue, path: Path = [], parent?: AST.AST): Detail[] {
  switch (issue._tag) {
    case "Encoding":
      return validationDetails(issue.issue, path, issue.ast);
    case "Composite":
      return compositeDetails(issue, path);
    case "Pointer": {
      const key = issue.path[0];
      const field =
        parent?._tag === "Objects"
          ? parent.propertySignatures.find((p) => p.name === key)?.type
          : undefined;
      return validationDetails(issue.issue, [...path, ...issue.path], field);
    }
    case "Filter":
      return issue.issue._tag === "Pointer"
        ? validationDetails(issue.issue, path)
        : [constraint(issue, path)];
    case "AnyOf": {
      if (issue.issues.length)
        return issue.issues.flatMap((child) => validationDetails(child, path, issue.ast));
      const first = issue.ast.types[0];
      if (first?._tag === "Objects" && issue.ast.types.every((t) => t._tag === "Objects")) {
        if (!issue.input || typeof issue.input !== "object" || Array.isArray(issue.input))
          return [invalidType(first, issue.input, path)];
        return [
          {
            code: "invalid_union",
            errors: [],
            note: "No matching discriminator",
            discriminator: "provider",
            options: ["s3", "gcs", "azure"],
            path: [...path, "provider"],
            message: "Invalid discriminator value. Expected 's3' | 'gcs' | 'azure'",
          },
        ];
      }
      return typeDetails(parent?._tag === "String" ? parent : issue.ast, issue.input, path);
    }
    case "InvalidType":
      return typeDetails(parent?._tag === "String" ? parent : issue.ast, issue.input, path);
    case "MissingKey":
      return [invalidType(parent, undefined, path)];
    case "InvalidValue":
      return [{ code: "custom", path, message: issue.annotations?.message ?? "Invalid input" }];
    default:
      return [{ code: "custom", path, message: "Invalid input" }];
  }
}
