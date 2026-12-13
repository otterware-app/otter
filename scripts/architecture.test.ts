import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";

function runtimeImport(statement: ts.Statement): string | undefined {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.isTypeOnly) return;
    const bindings = clause?.namedBindings;
    if (
      !clause?.name &&
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.every((e) => e.isTypeOnly)
    )
      return;
  } else if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return;
    const names = statement.exportClause;
    if (names && ts.isNamedExports(names) && names.elements.every((e) => e.isTypeOnly)) return;
  } else return;
  const source = statement.moduleSpecifier;
  return source && ts.isStringLiteral(source) ? source.text : undefined;
}

for (const name of ["contracts", "client", "core"]) {
  test(name + " loads without runtime import cycles or dependencies on an app", () => {
    const root = join("packages", name, "src");
    const graph = new Map<string, string[]>();
    for (const file of globSync(root + "/**/*.{ts,tsx}", {
      exclude: ["**/*.test.*", "**/test/**", "**/*.d.ts"],
    })) {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
      const imports: string[] = [];
      for (const statement of source.statements) {
        const id = runtimeImport(statement);
        if (!id) continue;
        if (!id.startsWith(".")) {
          if (id.startsWith("@otter/")) {
            const dependency = id.split("/")[1];
            assert.ok(
              name !== "contracts" && ["contracts", "shared"].includes(dependency),
              file + " imports " + id,
            );
          }
          assert.doesNotMatch(
            id,
            /^(?:electron|react-native|react-dom)(?:\/|$)|^node:/,
            file + " imports " + id,
          );
          continue;
        }
        const target = join(dirname(file), id);
        assert.ok(!relative(root, target).startsWith(".."), file + " reaches outside " + root);
        imports.push(target);
        if (file.includes("/agents/tools/")) {
          assert.doesNotMatch(
            target,
            /\/(?:runtime\/ipc\.ts|mail\/(?:storage|providers|accounts|sync)\/)/,
            file + " should use the domain's operations or queries for " + id,
          );
        }
      }
      graph.set(file, imports);
    }
    const visited = new Set<string>();
    const stack: string[] = [];
    function visit(file: string) {
      const start = stack.indexOf(file);
      if (start !== -1) assert.fail([...stack.slice(start), file].join(" -> "));
      if (visited.has(file)) return;
      visited.add(file);
      stack.push(file);
      for (const dependency of graph.get(file) ?? []) visit(dependency);
      stack.pop();
    }
    for (const file of graph.keys()) visit(file);
    assert.ok(graph.size > 0);
  });
}

test("test doubles point to existing modules and extensions use the public kits", () => {
  for (const file of globSync(
    [
      "extensions/*/**/*.test.ts",
      "packages/{client,core,contracts}/src/**/*.test.ts",
      "apps/*/src/**/*.test.ts",
    ],
    { exclude: ["**/node_modules/**"] },
  )) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    function inspect(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "vi" &&
        ["mock", "doMock", "unmock"].includes(node.expression.name.text)
      ) {
        const id = node.arguments[0];
        if (id && ts.isStringLiteral(id) && id.text.startsWith(".")) {
          const target = join(dirname(file), id.text);
          if (file.startsWith("extensions/"))
            assert.ok(target.startsWith("extensions/"), file + " mocks " + target);
          if (/\.tsx?$/.test(target))
            assert.ok(existsSync(target), file + " mocks a missing module " + target);
        }
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
});
