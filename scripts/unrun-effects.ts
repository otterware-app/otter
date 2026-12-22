/**
 * Effects nobody runs. Awaiting one, calling for one and dropping it, or testing one instead of
 * its answer (always true) is valid TypeScript: the mail isn't sent, and no error says so.
 */
import { spawn } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TESTS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const root = process.cwd();
const typesOf = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
const named = (type: ts.Type) => type.aliasSymbol?.name ?? type.getSymbol()?.name;

const isAssignment = (node: ts.Expression) =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

function unrun(project: string) {
  const config = ts.getParsedCommandLineOfConfigFile(
    project,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  if (!config) throw new Error(`Couldn't read ${project}`);
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const isEffect = (node: ts.Expression) =>
    typesOf(checker.getTypeAtLocation(node)).some((type) => named(type) === "Effect");
  // `effect && …` is a real question when there may be none.
  const isOnlyEffect = (node: ts.Expression) =>
    typesOf(checker.getTypeAtLocation(node)).every((type) => named(type) === "Effect");
  const own = dirname(project) + sep;
  const found: string[] = [];
  for (const source of program.getSourceFiles()) {
    const file = relative(root, source.fileName);
    if (!file.startsWith(own) || file.includes("node_modules")) continue;
    const visit = (node: ts.Node) => {
      const ignoresResult =
        ts.isAwaitExpression(node) ||
        ts.isVoidExpression(node) ||
        (ts.isExpressionStatement(node) && !isAssignment(node.expression));
      const tested =
        ts.isIfStatement(node) || ts.isWhileStatement(node)
          ? node.expression
          : ts.isConditionalExpression(node)
            ? node.condition
            : ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken
              ? node.operand
              : ts.isBinaryExpression(node) && TESTS.has(node.operatorToken.kind)
                ? node.left
                : undefined;
      const unrun =
        (ignoresResult && isEffect(node.expression)) || (tested && isOnlyEffect(tested));
      if (unrun) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        const text = node.getText().replace(/\s+/g, " ").slice(0, 80);
        found.push(`${file}:${line + 1} ${text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const exclude = ["**/node_modules/**", "**/dist/**", "**/ios/**"];
const usesEffect = (project: string) =>
  globSync(`${dirname(project)}/**/*.{ts,tsx}`, { exclude }).some((file) =>
    /from "effect[/"]/.test(readFileSync(file, "utf8")),
  );

/** A type checker each: they share nothing, and one after another takes minutes. */
function inParallel(projects: string[]) {
  const workers = Math.min(4, availableParallelism());
  const shares = Array.from({ length: workers }, (_, i) =>
    projects.filter((_, at) => at % workers === i),
  );
  return Promise.all(
    shares.map(
      (share) =>
        new Promise<boolean>((resolve) => {
          const script = fileURLToPath(import.meta.url);
          const child = spawn(process.execPath, [script, ...share], { stdio: "inherit" });
          child.on("exit", (code) => resolve(code === 0));
        }),
    ),
  );
}

const share = process.argv.slice(2);
if (share.length) {
  const found = [...new Set(share.flatMap(unrun))].sort();
  for (const effect of found) console.error(effect);
  process.exitCode = found.length ? 1 : 0;
} else {
  const projects = globSync("{apps,packages,extensions}/**/tsconfig.json", { exclude });
  const passed = await inParallel(projects.filter(usesEffect));
  if (!passed.every(Boolean)) {
    console.error("These Effects are never run. Use yield* in an Effect, or run them.");
    process.exitCode = 1;
  }
}
