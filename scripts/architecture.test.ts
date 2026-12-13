import assert from "node:assert/strict";
import { globSync, readFileSync, statSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

type Use = { id: string; kind: "runtime" | "type" | "lazy" | "mock" };
const mockCalls = new Set(["mock", "unmock", "doMock", "doUnmock", "importActual", "importMock"]);
const testFile = /(?:\.(?:test|spec)\.tsx?$|\/(?:test|__tests__)\/)/;
const exclude = ["**/node_modules/**", "**/dist/**", "**/build/**", "**/*.d.ts"];

function typeOnly(statement: ts.ImportDeclaration | ts.ExportDeclaration) {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (!clause || clause.isTypeOnly) return !!clause;
  if (ts.isImportClause(clause) && clause.name) return false;
  const names = ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause;
  return (
    !!names &&
    (ts.isNamedImports(names) || ts.isNamedExports(names)) &&
    names.elements.length > 0 &&
    names.elements.every((e) => e.isTypeOnly)
  );
}

function readsBridge(node: ts.Node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "desktopBridge";
  if (ts.isElementAccessExpression(node))
    return (
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "desktopBridge"
    );
  if (ts.isBindingElement(node)) {
    const key = node.propertyName ?? node.name;
    return (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "desktopBridge";
  }
  return false;
}

function dependencies(file: string, text = readFileSync(file, "utf8")) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const checkBridge = !testFile.test(file) && file !== "packages/client/src/bridge.ts";
  const uses: Use[] = [];
  function add(id: ts.Node | undefined, kind: Use["kind"]) {
    if (id && ts.isStringLiteralLike(id)) uses.push({ id: id.text, kind });
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier, typeOnly(node) ? "type" : "runtime");
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression, node.isTypeOnly ? "type" : "runtime");
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, "type");
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg = node.arguments[0];
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(arg, "lazy");
      else if (ts.isIdentifier(callee) && callee.text === "require") add(arg, "runtime");
      else if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        ["vi", "vitest"].includes(callee.expression.text) &&
        mockCalls.has(callee.name.text)
      ) {
        const viaImport =
          arg && ts.isCallExpression(arg) && arg.expression.kind === ts.SyntaxKind.ImportKeyword;
        add(viaImport ? arg.arguments[0] : arg, "mock");
        if (viaImport) {
          for (const argument of node.arguments.slice(1)) visit(argument);
          return;
        }
      }
    }
    if (checkBridge && readsBridge(node))
      assert.fail(file + " accesses desktopBridge directly. Use the client or an extension kit.");
    ts.forEachChild(node, visit);
  }
  visit(source);
  return uses;
}

const options: ts.CompilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  resolveJsonModule: true,
};
const cache = ts.createModuleResolutionCache(process.cwd(), (file) => file, options);

function resolveLocal(file: string, use: Use) {
  const id = use.id.split("?")[0];
  const found = ts.resolveModuleName(id, resolve(file), options, ts.sys, cache).resolvedModule;
  if (found && (use.kind === "type" || !found.resolvedFileName.endsWith(".d.ts")))
    return relative(process.cwd(), found.resolvedFileName);
  const asset = join(dirname(file), id);
  if (statSync(asset, { throwIfNoEntry: false })?.isFile()) return asset;
  assert.fail(
    file + (use.kind === "mock" ? " mocks " : " imports ") + "a missing module " + use.id,
  );
}

const kits = new Map([
  ["core", ["core", "desktop", "fake"]],
  ["otter-web", ["ui"]],
  ["otter-desktop", ["desktop"]],
  ["mobile", ["mobile"]],
]);

const portableDependencies: Record<string, string[]> = {
  contracts: [],
  shared: ["contracts"],
  client: ["contracts", "shared"],
  core: ["contracts", "shared"],
};

function workspaceDependency(file: string, id: string) {
  const [area, owner, part] = file.split("/");
  const [, name] = id.split("/");
  const message = file + " imports " + id + " outside its public API";
  if (area === "extensions") {
    if (testFile.test(file) && ["@otter/core/testing", "@otter/core/fake"].includes(id)) return;
    const kit = kits.get(name);
    if (kit) {
      assert.ok(id === "@otter/" + name + "/extension-kit" && kit.includes(part), message);
      return;
    }
    if (name === "client") assert.ok(["ui", "mobile", "shared"].includes(part), message);
    if (name === "ui" || name === "ui-native")
      assert.equal(part, name === "ui" ? "ui" : "mobile", message);
  } else {
    assert.ok(portableDependencies[owner].includes(name), message);
  }
  const found = ts.resolveModuleName(id, resolve(file), options, ts.sys, cache).resolvedModule;
  assert.ok(
    found && relative(process.cwd(), found.resolvedFileName).startsWith("packages/" + name + "/"),
    message,
  );
}

function checkLocal(root: string, file: string, use: Use) {
  const target = resolveLocal(file, use);
  const message = file + " imports " + use.id;
  assert.ok(target.startsWith(root + "/"), message + " outside " + root);
  if (testFile.test(file)) return;
  assert.ok(!testFile.test(target), message + " from test code");
  if (!/\.tsx?$/.test(target)) return;
  if (root.startsWith("extensions/")) {
    const part = file.split("/")[2];
    const other = target.split("/")[2];
    if (["core", "desktop", "ui", "mobile", "fake"].includes(other))
      assert.ok(
        part === other || (other === "core" && ["desktop", "fake"].includes(part)),
        message,
      );
  }
  if (root === "packages/core/src" && !file.startsWith(root + "/runtime/")) {
    assert.doesNotMatch(target, /\/runtime\/ipc\.tsx?$/, message + " outside the runtime");
    if (dirname(file) !== root)
      assert.doesNotMatch(target, /\/runtime\/core\.tsx?$/, message + " inside a domain");
    if (file.includes("/agents/tools/"))
      assert.doesNotMatch(
        target,
        /\/mail\/(?:storage|providers|accounts|sync)\//,
        message + ". Use the domain's operations or queries.",
      );
  }
  if (use.kind === "runtime") return target;
}

function checkImports(root: string) {
  const portable = root.startsWith("packages/");
  const graph = new Map<string, string[]>();
  for (const file of globSync(root + "/**/*.{ts,tsx}", { exclude })) {
    const testing = testFile.test(file);
    if (portable && testing) continue;
    const runtime: string[] = [];
    for (const use of dependencies(file)) {
      const { id, kind } = use;
      if (id.startsWith(".")) {
        const dependency = checkLocal(root, file, use);
        if (dependency) runtime.push(dependency);
        continue;
      }
      const message = file + " imports " + id;
      assert.doesNotMatch(id, /^(?:~\/|@\/|\/|file:|electron(?:\/|$))/, message);
      if (id.startsWith("@otter/")) workspaceDependency(file, id);
      if (portable && kind !== "type") {
        assert.ok(!isBuiltin(id), message);
        assert.doesNotMatch(id, /^(?:react-native|react-dom)(?:\/|$)|^node:/, message);
      }
    }
    if (!testing) graph.set(file, runtime);
  }
  assert.ok(graph.size > 0, "No sources found in " + root);
  const visited = new Set<string>();
  const stack: string[] = [];
  function visit(file: string) {
    const start = stack.indexOf(file);
    if (start !== -1) assert.fail([...stack.slice(start), file].join(" -> "));
    if (visited.has(file)) return;
    visited.add(file);
    stack.push(file);
    const imports = graph.get(file);
    assert.ok(imports, file + " is outside the checked runtime graph");
    for (const dependency of imports) visit(dependency);
    stack.pop();
  }
  for (const file of graph.keys()) visit(file);
}

for (const name of Object.keys(portableDependencies)) {
  test(name + " stays portable and free of runtime cycles", () =>
    checkImports(join("packages", name, "src")),
  );
}

for (const manifest of globSync("extensions/*/package.json")) {
  const root = dirname(manifest);
  test(root + " uses its public kits and has no runtime cycles", () => checkImports(root));
}

test("Expo DOM screens have the web runtime available to Metro in each app", () => {
  for (const manifest of globSync("apps/otter-*-mobile/package.json")) {
    const source = join(dirname(manifest), "src");
    const dom = globSync(source + "/**/*.tsx").find((path) =>
      /^["']use dom["'];/m.test(readFileSync(path, "utf8")),
    );
    if (!dom) continue;
    const app = createRequire(resolve(manifest));
    // The development overlay imports React Native Web even in an iOS-only app.
    for (const entry of [
      "@expo/metro-runtime",
      "@expo/dom-webview",
      "react-dom/client",
      "react-native-web",
    ]) {
      assert.doesNotThrow(() => app.resolve(entry), dom + " needs " + entry);
    }
  }
});

test("relative test doubles resolve to real modules, including TSX", () => {
  for (const file of globSync(
    "{packages,apps}/*/{src,test,bench,scripts}/**/*.{test,spec}.{ts,tsx}",
    { exclude },
  )) {
    for (const use of dependencies(file)) {
      if (use.kind === "mock" && use.id.startsWith(".")) resolveLocal(file, use);
    }
  }
});

test("type imports, lazy imports and mocks stay distinct from startup dependencies", () => {
  assert.deepEqual(
    dependencies(
      "view.test.tsx",
      `
    import { type A } from "./a";
    export { type B, render } from "./b";
    import "./side-effect";
    const view = <Button onPress={() => import("./dialog")} />;
    vi.mock(import("./service"));
    vi.doUnmock("./other");
  `,
    ),
    [
      { id: "./a", kind: "type" },
      { id: "./b", kind: "runtime" },
      { id: "./side-effect", kind: "runtime" },
      { id: "./dialog", kind: "lazy" },
      { id: "./service", kind: "mock" },
      { id: "./other", kind: "mock" },
    ],
  );
});

test("private imports and indirect bridge access cannot bypass extension kits", () => {
  const file = "extensions/example/ui/view.tsx";
  workspaceDependency(file, "@otter/otter-web/extension-kit");
  for (const id of [
    "@otter/core",
    "@otter/core/testing",
    "@otter/core/extension-kit",
    "@otter/otter-web/extension-kit/private",
  ])
    assert.throws(() => workspaceDependency(file, id), /outside its public API/);
  for (const access of [
    'globalThis["desktopBridge"].invoke()',
    "const { desktopBridge: ipc } = window",
  ])
    assert.throws(() => dependencies(file, access), /accesses desktopBridge/);
  for (const id of ["./missing", "./missing.tsx"])
    assert.throws(() => resolveLocal(file, { id, kind: "mock" }), /mocks a missing module/);
});
