import * as S from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { createProofSchema, entryQuerySchema, importLineSchema } from "./accounting.ts";

it("rejects overlong record keys without silently dropping evidence", () => {
  for (const [field, limit] of [
    [createProofSchema.fields.origin, 60],
    [importLineSchema.fields.raw, 200],
  ] as const) {
    const read = S.decodeUnknownSync(field);
    const valid = { ["x".repeat(limit)]: "description" };
    expect(read(valid)).toEqual(valid);
    expect(() => read({ ...valid, ["x".repeat(limit + 1)]: "lost" })).toThrow();
  }
});

it("rejects uncoercible query limits as validation errors", () => {
  const read = S.decodeUnknownResult(entryQuerySchema);
  expect(read({ limit: { toString: 1 } })._tag).toBe("Failure");
});
