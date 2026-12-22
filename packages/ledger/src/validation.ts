import * as S from "effect/Schema";
import type * as AST from "effect/SchemaAST";
import type * as Issue from "effect/SchemaIssue";
import { invalid } from "./store.ts";

// The v1 API includes the first failing path and its constraint in the response.
function inputType(ast: AST.AST) {
  if (ast._tag === "Objects") return ast.indexSignatures.length ? "record" : "object";
  if (ast._tag === "Arrays") return ast.elements.length ? "tuple" : "array";
  return ast._tag.toLowerCase();
}

function expected(ast: AST.AST, input: unknown): string {
  if (ast._tag === "Union") {
    if (ast.types.every((t) => t._tag === "Literal"))
      return (
        "Invalid option: expected one of " +
        ast.types.map((t) => JSON.stringify(t.literal)).join("|")
      );
    const member = ast.types.find((t) => t._tag !== "Undefined" && t._tag !== "Null");
    if (member) return expected(member, input);
  }
  const actual = input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
  return `Invalid input: expected ${inputType(ast)}, received ${actual}`;
}

function numericConstraint(input: number, bounds: object, id?: string): string {
  if (!Number.isFinite(input)) return `Invalid input: expected number, received ${String(input)}`;
  if (!Number.isInteger(input)) return "Invalid input: expected int, received number";
  if (!Number.isSafeInteger(input))
    return input < 0
      ? `Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`
      : `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`;
  if ("maximum" in bounds) return `Too big: expected number to be <=${bounds.maximum}`;
  const op = id === "effect/schema/isGreaterThan" ? ">" : ">=";
  return `Too small: expected number to be ${op}${"minimum" in bounds ? bounds.minimum : 0}`;
}

function constraint(issue: Issue.Filter, path: PropertyKey[]): string {
  const { input, filter } = issue;
  const { message, representation } = filter.annotations ?? {};
  if (message) return message;
  if (!representation && input && typeof input === "object") {
    const limit = path.at(-1) === "origin" ? 60 : 200;
    const key = Object.keys(input).find((k) => k.length > limit);
    if (key) path.push(key);
    return "Invalid key in record";
  }
  const payload = representation?.payload;
  const bounds = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  if (typeof input === "number") return numericConstraint(input, bounds, representation?.id);
  if ("source" in bounds) return `Invalid string: must match pattern /${bounds.source}/`;
  const min = "minLength" in bounds ? bounds.minLength : "minimum" in bounds ? bounds.minimum : 0;
  const max = "maxLength" in bounds ? bounds.maxLength : "maximum" in bounds ? bounds.maximum : 0;
  const array = Array.isArray(input);
  const small = (array || typeof input === "string") && input.length < Number(min);
  return `Too ${small ? "small" : "big"}: expected ${array ? "array" : "string"} to have ${small ? ">=" + min : "<=" + max} ${array ? "items" : "characters"}`;
}

function reason(issue: Issue.Issue, path: PropertyKey[], field: AST.AST): string {
  switch (issue._tag) {
    case "Composite": {
      const first = issue.issues[0];
      const ast = issue.ast;
      if (ast._tag === "Arrays" && ast.elements.length && Array.isArray(issue.input)) {
        const size = ast.elements.length;
        if (issue.input.length < size) return `Too small: expected array to have >=${size} items`;
        if (issue.input.length > size) return `Too big: expected array to have <=${size} items`;
      }
      return reason(first, path, ast);
    }
    case "Pointer": {
      path.push(...issue.path);
      const child =
        field._tag === "Objects"
          ? field.propertySignatures.find((p) => p.name === issue.path[0])?.type
          : undefined;
      return reason(issue.issue, path, child ?? field);
    }
    case "Encoding":
      return reason(issue.issue, path, issue.ast);
    case "AnyOf":
      return issue.issues.length
        ? reason(issue.issues[0]!, path, issue.ast)
        : expected(issue.ast, issue.input);
    case "Filter":
      return constraint(issue, path);
    case "InvalidType":
      return expected(issue.ast, issue.input);
    case "MissingKey":
      return expected(field, undefined);
    default:
      return "Invalid input";
  }
}

export function requestBody<A>(schema: S.Decoder<A>) {
  const decode = S.decodeUnknownResult(schema, { reportInput: true });
  return (value: unknown): A => {
    const result = decode(value);
    if (result._tag === "Success") return result.success;
    const path: PropertyKey[] = [];
    const message = reason(result.failure.issue, path, schema.ast);
    throw invalid(`${path.join(".") || "The request"}: ${message}`);
  };
}
