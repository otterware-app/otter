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
  "extension-sdk": [],
  contracts: ["extension-sdk"],
  shared: ["contracts"],
  client: ["contracts", "shared", "extension-sdk"],
  runtime: ["contracts", "shared", "extension-sdk"],
  core: ["contracts", "shared", "runtime", "extension-sdk"],
};
const productUIs = new Set(["mail", "calendar", "agents", "browser"]);
const sdk = "@otterware/sdk";

const webKit = new Set([
  "app-api",
  "assets/gmail.svg",
  "extensions/contacts",
  "extensions/registry",
  "extensions/slots",
  "extensions/types",
  "features",
  "history-swipe",
  "mailboxes",
  "modules/local-lists",
  "new-window-click",
  "os-names",
  "panel-animations",
  "place-menu",
  "settings/account-appearance",
  "settings/allow-access",
  "settings/appearance-controls",
  "settings/keybinding-controls",
  "settings/keybinding-warnings",
  "settings/mailbox-picture-image",
  "settings/otter-sign-in",
  "settings/settings-catalog",
  "settings/time-ago",
  "use-picker-cursor",
  "use-width",
]);

const phoneKits = {
  "otter-mail-mobile": {
    owners: ["mail"],
    entries: [
      "notifications/notification-tap",
      "notifications/use-mail-notifications",
      "settings/preferences",
    ],
  },
  "otter-agents-mobile": {
    owners: ["agents", "otter-drive"],
    entries: [
      "agents/agent-avatar",
      "agents/registry",
      "agents/use-refresh-agents",
      "files/source-text",
    ],
  },
};

function shellEntry(owner: string, part: string, name: string, entry: string) {
  if (name === "otter-web" && part === "ui" && productUIs.has(owner)) {
    if (webKit.has(entry) || /^(?:shell|keybindings|editor|theme)\/[\w-]+$/.test(entry))
      return "apps/otter-web/src/main/";
  }
  if (part !== "mobile" || !Object.hasOwn(phoneKits, name)) return;
  const kit = phoneKits[name as keyof typeof phoneKits];
  if (!kit.owners.includes(owner)) return;
  if (entry === "core" || /^frame\/[\w-]+$/.test(entry) || kit.entries.includes(entry))
    return "apps/" + name + "/src/";
}

const runtimeServices = new Set([
  "account-copy",
  "background",
  "cache",
  "effects",
  "events",
  "extensions",
  "images",
  "jobs",
  "local-state",
  "logger",
  "modules",
  "observers",
  "platform",
  "pool",
  "serial",
  "preferences/preferences",
  "preferences/settings-store",
  "tool-input",
  "tools",
]);
const accountResources = new Set([
  "connections/account-store",
  "connections/graph",
  "connections/linked-accounts",
  "connections/provider-failure",
  "connections/requests",
  "connections/resources",
  "connections/session",
  "connections/sign-in-state",
  "connections/state",
  "connections/sync-health",
  "identity/google",
  "identity/microsoft",
  "identity/otter-account",
  "identity/realtime",
  "migrations",
  "sqlite",
]);
const productServices = new Map([
  [
    "agents",
    new Set([
      "connections/operations",
      "connections/registry",
      "identity/account-sync",
      "identity/otter-account",
      "identity/realtime",
    ]),
  ],
  [
    "mail",
    new Set([
      ...accountResources,
      "connections/account-view",
      "connections/accounts",
      "connections/google-profile",
      "connections/imap-discovery",
      "connections/imap-passwords",
      "connections/operations",
      "connections/protocol-errors",
      "writes",
    ]),
  ],
  ["calendar", new Set([...accountResources, "connections/access"])],
  ["browser", new Set(["effects", "extensions", "platform", "preferences/preferences", "tools"])],
  [
    "translation",
    new Set(["cache", "effects", "events", "extensions", "platform", "preferences/settings-store"]),
  ],
]);

function runtimeEntry(owner: string, entry: string, test: boolean) {
  const product = productServices.get(owner);
  if (!product) return false;
  if (test && ["testing", "ipc"].includes(entry)) return true;
  return (
    product.has(entry) ||
    (["agents", "mail", "calendar"].includes(owner) && runtimeServices.has(entry))
  );
}

function workspaceDependency(file: string, id: string) {
  const [area, owner, part] = file.split("/");
  const [, packageName, ...path] = id.split("/");
  const name = id === sdk || id.startsWith(sdk + "/") ? "extension-sdk" : packageName;
  const message = file + " imports " + id + " outside its public API";
  const entry = path.join("/");
  const extension = name.startsWith("extension-") && name !== "extension-sdk";
  const target = extension ? "extensions/" + name.slice("extension-".length) : "packages/" + name;
  if (area === "extensions") {
    if (testFile.test(file) && ["@otter/core/testing", "@otter/core/fake"].includes(id)) return;
    if (entry.startsWith("extension-kit/")) {
      const subpath = entry.slice("extension-kit/".length);
      const base = shellEntry(owner, part, name, subpath);
      assert.ok(base, message);
      const actual = resolveLocal(join(base, "kit.ts"), { id: "./" + subpath, kind: "runtime" });
      assert.ok(actual.startsWith(base), message);
      return;
    }
    const kit = kits.get(name);
    if (kit && entry === "extension-kit") {
      assert.ok(kit.includes(part), message);
      return;
    }
    if (extension) {
      // Products share client APIs and specific rendered surfaces. No domain imports another backend.
      const surface = path[0];
      assert.ok(
        (surface === "client" && ["client", "ui", "mobile", "shared"].includes(part)) ||
          (surface === "shared" && ["shared", "ui", "mobile", "client"].includes(part)) ||
          (entry === "operations" && part === "mobile") ||
          (surface === part && (part === "mobile" || part === "ui")),
        message,
      );
    } else if (name === "runtime") {
      assert.ok(part === "core" && runtimeEntry(owner, entry, testFile.test(file)), message);
    } else if (name === "mobile") {
      assert.ok(
        part === "mobile" &&
          ["agents", "mail"].includes(owner) &&
          /^(?:browser-files|file-bytes|files|image-paste|image-thumbnail|long-tasks|native|notices|start|updates|user-files)$/.test(
            entry,
          ),
        message,
      );
    } else if (name === "ledger") {
      assert.ok(part === "fake" && owner === "otter-accounting", message);
    } else if (name === "client") {
      assert.ok(["ui", "mobile", "shared", "client"].includes(part), message);
    } else if (name === "ui" || name === "ui-native") {
      assert.equal(part, name === "ui" ? "ui" : "mobile", message);
    } else assert.ok(["contracts", "shared"].includes(name), message);
  } else if (extension) {
    assert.ok(owner === "core" && /^(?:core(?:\/|$)|manifest$)/.test(entry), message);
  } else assert.ok(portableDependencies[owner].includes(name), message);
  const found = ts.resolveModuleName(id, resolve(file), options, ts.sys, cache).resolvedModule;
  assert.ok(
    found && relative(process.cwd(), found.resolvedFileName).startsWith(target + "/"),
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
    if (["core", "desktop", "ui", "mobile", "fake", "preload", "client"].includes(other))
      assert.ok(
        part === other ||
          (other === "core" && ["desktop", "fake"].includes(part)) ||
          (other === "client" && ["ui", "mobile"].includes(part)),
        message,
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
    const [, owner, part] = file.split("/");
    const nativeBrowser = owner === "browser" && ["desktop", "preload"].includes(part);
    for (const use of dependencies(file)) {
      const { id, kind } = use;
      if (id.startsWith(".")) {
        const dependency = checkLocal(root, file, use);
        if (dependency) runtime.push(dependency);
        continue;
      }
      const message = file + " imports " + id;
      assert.doesNotMatch(id, /^(?:~\/|@\/|\/|file:)/, message);
      if (!nativeBrowser) assert.doesNotMatch(id, /^electron(?:\/|$)/, message);
      if (id.startsWith("@otter/") || id.startsWith(sdk)) workspaceDependency(file, id);
      if (
        !testing &&
        (portable || ["core", "shared", "client"].includes(part)) &&
        kind !== "type"
      ) {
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
    const { dependencies } = JSON.parse(readFileSync(manifest, "utf8"));
    const modules = Object.keys(dependencies).filter((key) => key.startsWith("@otter/extension-"));
    const sources = [
      join(dirname(manifest), "src"),
      ...modules.map((key) => join("extensions", key.slice("@otter/extension-".length), "mobile")),
    ];
    const dom = sources
      .flatMap((source) => globSync(source + "/**/*.tsx", { exclude }))
      .find((path) => /^["']use dom["'];/m.test(readFileSync(path, "utf8")));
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

test("repository scripts can resolve their imports from the checkout root", () => {
  for (const file of globSync("scripts/**/*.ts", { exclude })) {
    for (const { id, kind } of dependencies(file)) {
      if (kind === "type" || isBuiltin(id)) continue;
      const target = id.startsWith(".")
        ? join(dirname(file), id)
        : new URL(import.meta.resolve(id));
      assert.ok(statSync(target, { throwIfNoEntry: false })?.isFile(), file + " imports " + id);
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

test("workspace packages have no dependency cycle, including development and test dependencies", () => {
  const graph = new Map<string, string[]>();
  for (const path of globSync("{packages,apps,extensions}/*/package.json")) {
    const { name, dependencies, devDependencies, optionalDependencies } = JSON.parse(
      readFileSync(path, "utf8"),
    );
    const deps = Object.keys({ ...dependencies, ...devDependencies, ...optionalDependencies });
    graph.set(name, deps);
  }
  const done = new Set<string>();
  function visit(name: string, path: string[]) {
    if (done.has(name)) return;
    assert.ok(!path.includes(name), [...path, name].join(" -> "));
    for (const child of graph.get(name) ?? []) if (graph.has(child)) visit(child, [...path, name]);
    done.add(name);
  }
  for (const name of graph.keys()) visit(name, []);
});

test("products cannot reach into each other's data, runtime internals or another host's screens", () => {
  for (const [file, id] of [
    ["extensions/agents/core/tool.ts", "@otter/extension-mail/core/storage/mail-store"],
    ["extensions/agents/core/tool.ts", "@otter/extension-calendar/core/operations"],
    ["extensions/mail/ui/reader.tsx", "@otter/runtime/connections/account-store"],
    ["extensions/mail/client/use-mail.ts", "@otter/extension-agents/ui/chat-url"],
    ["extensions/translation/core/index.ts", "@otter/runtime/ipc"],
    ["extensions/translation/core/index.ts", "@otter/runtime/identity/account-sync"],
    ["extensions/browser/core/index.ts", "@otter/runtime/connections/account-store"],
    ["extensions/mail/core/index.ts", "@otter/runtime/identity/account-sync"],
    ["extensions/calendar/core/index.ts", "@otter/runtime/catalog/operations"],
    ["extensions/agents/core/tool.ts", "@otter/runtime/connections/imap-passwords"],
    ["extensions/agents/core/tool.ts", "@otter/runtime/sqlite"],
    ["extensions/agents/core/tool.ts", "@otter/runtime/testing"],
    ["extensions/otter-drive/ui/list.tsx", "@otter/otter-web/extension-kit/shell/top-bar"],
    ["extensions/mail/ui/pane.tsx", "@otter/otter-web/extension-kit/app"],
    ["extensions/agents/mobile/chat.tsx", "@otter/otter-mail-mobile/extension-kit/core"],
    ["extensions/calendar/core/providers.ts", "@otter/client/connections"],
    ["packages/runtime/src/images.ts", "@otter/extension-mail/core/storage/avatar-store"],
    ["packages/extension-sdk/src/index.ts", "@otter/contracts"],
    ["packages/client/src/preferences.ts", "@otter/core"],
  ])
    assert.throws(() => workspaceDependency(file, id), /outside its public API/);
});

// Each of these holds the keyboard for a moment (a tour, a drag) or only watches it.
const keyListeners = new Set([
  "apps/otter-web/src/main/home/use-routes.ts",
  "apps/otter-web/src/main/onboarding/key-trainer.tsx",
  "apps/otter-web/src/main/onboarding/tour.tsx",
  "apps/otter-web/src/web/bridge.ts",
  "extensions/agents/ui/composer/send-button.tsx",
  "extensions/agents/ui/sidebar/pointer.ts",
  "extensions/agents/ui/web-presence.ts",
  "extensions/browser/ui/use-tab-switcher.ts",
  "extensions/mail/ui/compose/use-compose-window.ts",
  "extensions/otter-drive/ui/people-input.tsx",
]);

test("a shortcut is a command in the catalog, never its own window listener", () => {
  const files = globSync(["apps/otter-web/src/**/*.{ts,tsx}", "extensions/*/ui/**/*.{ts,tsx}"], {
    exclude,
  }).filter(
    (file) =>
      !testFile.test(file) &&
      /(?:window|document)\.addEventListener\(\s*"keydown"/.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(new Set(files), keyListeners);
});
