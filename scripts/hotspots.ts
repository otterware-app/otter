/**
 * Where complexity costs the most: each source file's branches times how often it changed in the
 * last 90 days, a month-old commit counting half. It says where to look, not what to fix.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";

const DAYS = 90;
const HALF_LIFE_DAYS = 30;
const skipped = /\.test\.|\/(?:test|fake|generated)\/|\.gen\.|^scripts\/|demo-mailboxes/;

const branching = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function branches(file: string, text: string) {
  let count = 0;
  const visit = (node: ts.Node) => {
    if (branching.has(node.kind)) count++;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return count;
}

const log = execFileSync(
  "git",
  ["log", `--since=${DAYS}.days`, "--no-merges", "-M", "--name-status", "--format=@%ct %s"],
  { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
);

type Changes = { commits: number; weight: number; fixes: number };
const changes = new Map<string, Changes>();
const renamedTo = new Map<string, string>();
let weight = 0;
let fix = 0;

function current(path: string) {
  let at = path;
  while (renamedTo.has(at)) at = renamedTo.get(at)!;
  return at;
}

for (const line of log.split("\n")) {
  const commit = /^@(\d+) (.*)$/.exec(line);
  if (commit) {
    const age = (Date.now() / 1000 - Number(commit[1])) / 86_400;
    weight = 0.5 ** (age / HALF_LIFE_DAYS);
    fix = /\b(?:fix\w*|revert\w*)\b/i.test(commit[2]!) ? 1 : 0;
    continue;
  }
  const [status, from, to] = line.split("\t");
  if (!status || !from) continue;
  const file = current(to ?? from);
  // The log runs newest first, so a rename says where every older change to that path is now.
  if (to && from !== file && !existsSync(from)) renamedTo.set(from, file);
  if (status === "R100" || !/\.tsx?$/.test(file) || skipped.test(file) || !existsSync(file))
    continue;
  const seen = changes.get(file) ?? { commits: 0, weight: 0, fixes: 0 };
  changes.set(file, {
    commits: seen.commits + 1,
    weight: seen.weight + weight,
    fixes: seen.fixes + fix,
  });
}

const rows = [...changes]
  .map(([file, { commits, weight: recent, fixes }]) => {
    const text = readFileSync(file, "utf8");
    const count = branches(file, text);
    const lines = text.split("\n").length;
    return { score: Math.round(recent * count), commits, fixes, branches: count, lines, file };
  })
  .sort((a, b) => b.score - a.score);

console.table(rows.slice(0, 10));
