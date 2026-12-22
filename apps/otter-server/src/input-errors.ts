import type { Issue } from "effect/SchemaIssue";

// Installed clients receive all field errors, followed by extra keys at each level.
function issueMessage(issue: Issue, value: unknown) {
  const errors: object[] = [];
  function visit(i: Issue, actual: unknown, path: PropertyKey[]) {
    if (path.at(-1) === "port" && typeof actual === "number")
      return portErrors(errors, actual, path);
    if (i._tag === "Composite") {
      const keys: PropertyKey[] = [];
      for (const child of i.issues) {
        if (child._tag === "Pointer" && child.issue._tag === "UnexpectedKey")
          keys.push(...child.path);
        else visit(child, actual, path);
      }
      if (keys.length)
        errors.push({
          code: "unrecognized_keys",
          keys,
          path,
          message: `Unrecognized key${keys.length === 1 ? "" : "s"}: ${keys.map((k) => `"${String(k)}"`).join(", ")}`,
        });
      return;
    }
    if (i._tag === "Pointer") {
      const next =
        actual && typeof actual === "object" ? Reflect.get(actual, i.path[0]) : undefined;
      visit(i.issue, next, [...path, ...i.path]);
      return;
    }
    if (i._tag === "Encoding") return visit(i.issue, actual, path);
    const field = path.at(-1);
    if (field === "returnTo" || field === "security") {
      const values = field === "returnTo" ? ["web", "desktop", "native"] : ["tls", "starttls"];
      errors.push({
        code: "invalid_value",
        values,
        path,
        message: `Invalid option: expected one of "${values.join('"|"')}"`,
      });
    } else if (i._tag === "Filter" && field === "email") {
      errors.push({
        origin: "string",
        code: "invalid_format",
        format: "email",
        pattern: String.raw`/^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/`,
        path,
        message: "Invalid email address",
      });
    } else if (field === "host" || field === "username" || field === "password") {
      const maximum = field === "host" ? 253 : field === "username" ? 320 : 4096;
      if (typeof actual !== "string") errors.push(invalidType("string", actual, path));
      lengthError(errors, actual, maximum, path);
    } else {
      const expected =
        field === "port" || field === "expires_in"
          ? "number"
          : !field || field === "settings" || field === "imap" || field === "smtp"
            ? "object"
            : "string";
      errors.push(invalidType(expected, actual, path));
    }
  }
  visit(issue, value, []);
  return JSON.stringify(errors, null, 2);
}

// The popup forwards String(error) to the app. Keep provider values out of the message.
export function signInError(issue: Issue, value: unknown) {
  const error = new Error(issueMessage(issue, value));
  error.name = "";
  return error;
}

export function notificationError(issue: Issue, value: unknown) {
  return Response.json(
    { success: false, error: { name: "ZodError", message: issueMessage(issue, value) } },
    { status: 400 },
  );
}

function portErrors(errors: object[], port: number, path: PropertyKey[]) {
  if (!Number.isInteger(port)) {
    errors.push({
      expected: "int",
      format: "safeint",
      code: "invalid_type",
      path,
      message: "Invalid input: expected int, received number",
    });
    return;
  }
  const big = port > 65535;
  if (!Number.isSafeInteger(port)) {
    const limit = big ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
    errors.push({
      code: big ? "too_big" : "too_small",
      ...(big ? { maximum: limit } : { minimum: limit }),
      note: "Integers must be within the safe integer range.",
      origin: "int",
      inclusive: true,
      path,
      message: `Too ${big ? "big" : "small"}: expected int to be ${big ? "<=" : ">="}${limit}`,
    });
  }
  errors.push(
    big
      ? {
          origin: "number",
          code: "too_big",
          maximum: 65535,
          inclusive: true,
          path,
          message: "Too big: expected number to be <=65535",
        }
      : {
          origin: "number",
          code: "too_small",
          minimum: 1,
          inclusive: true,
          path,
          message: "Too small: expected number to be >=1",
        },
  );
}

function invalidType(expected: string, actual: unknown, path: PropertyKey[]) {
  const received = actual === null ? "null" : Array.isArray(actual) ? "array" : typeof actual;
  return {
    expected,
    code: "invalid_type",
    path,
    message: `Invalid input: expected ${expected}, received ${received}`,
  };
}

function lengthError(errors: object[], actual: unknown, maximum: number, path: PropertyKey[]) {
  const length =
    typeof actual === "string"
      ? actual.length
      : actual && typeof actual === "object" && "length" in actual
        ? actual.length
        : undefined;
  if (typeof length !== "number" || (length >= 1 && length <= maximum)) return;
  const origin =
    typeof actual === "string" ? "string" : Array.isArray(actual) ? "array" : "unknown";
  const big = length > maximum;
  const limit = big ? `<=${maximum}` : ">=1";
  const expectation =
    origin === "unknown"
      ? `be ${limit}`
      : `have ${limit} ${origin === "string" ? "characters" : "items"}`;
  errors.push({
    origin,
    code: big ? "too_big" : "too_small",
    ...(big ? { maximum } : { minimum: 1 }),
    inclusive: true,
    path,
    message: `Too ${big ? "big" : "small"}: expected ${origin} to ${expectation}`,
  });
}
