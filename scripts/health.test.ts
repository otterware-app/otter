import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** Only comes down: fix what a rule or the compiler objects to rather than raise it. */
const MOST_SUPPRESSIONS = 73;

const directive =
  /(?:\/\/|\/\*)\s*(?:(?:oxlint|eslint)-disable|@ts-(?:ignore|expect-error|nocheck))/;
const files = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", ":!*.gen.ts"];

const suppressions = execFileSync(
  "git",
  [
    "grep",
    "--untracked",
    "-nE",
    "(oxlint|eslint)-disable|@ts-(ignore|expect-error|nocheck)",
    "--",
    ...files,
  ],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((line) => directive.test(line));

test("suppressed lint rules and type errors don't grow", () => {
  assert.ok(
    suppressions.length <= MOST_SUPPRESSIONS,
    `${suppressions.length} suppressions, over the ${MOST_SUPPRESSIONS} allowed`,
  );
});

test("a suppressed lint rule says why", () => {
  const unexplained = suppressions.filter((line) => !/@ts-/.test(line) && !/ -- \S/.test(line));
  assert.deepEqual(unexplained, []);
});
