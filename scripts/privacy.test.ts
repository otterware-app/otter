import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** Where each public contact appears. They are for writing to, never for deciding access. */
const CONTACTS = {
  "apps/website/public/index.html": "support@otterware.app",
  "apps/website/public/mail/privacy/index.html": "privacy@otterware.app",
  "apps/website/public/mail/terms/index.html": "info@otterware.app",
  "scripts/build-desktop-artifact.ts": "dev@otterware.app",
};

const mailbox =
  /([a-z0-9._%+-]+)(?:@|%40)(?:gmail|googlemail|icloud|me|mac|outlook|hotmail|live|msn|yahoo|proton|protonmail|pm|fastmail|gmx|web|aol|hey)\.(?:com|net|org|de|fr|me|info|co\.uk)\b/gi;
const placeholders = new Set(["you", "me", "otterware.demo"]);

const personal = (line: string) =>
  [...line.matchAll(mailbox)].some(([, name]) => !placeholders.has(name!.toLowerCase()));

test("finds personal mailboxes and leaves placeholders alone", () => {
  const at = "@";
  assert.ok(personal(`"OWNER": "someone${at}gmail.com"`));
  assert.ok(personal("mailto:some.one%40icloud.com"));
  assert.ok(!personal(`you${at}gmail.com, otterware.demo${at}gmail.com, a${at}example.com`));
});

// Tests make up their own people; license notices keep their authors' addresses.
const lines = execFileSync(
  "git",
  [
    "grep",
    "--untracked",
    "-nIiE",
    "(@|%40)[a-z]+\\.",
    "--",
    ":!*.test.*",
    ":!pnpm-lock.yaml",
    ":!*licenses*.json",
    ":!THIRD_PARTY_NOTICES.md",
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\n")
  .flatMap((line) => {
    const [, file, number, text] = /^([^:]+):(\d+):(.*)$/.exec(line) ?? [];
    return file ? [{ file, place: `${file}:${number}`, text: text! }] : [];
  });

test("no personal mailbox is committed", () => {
  // Places only, so a failure doesn't publish the address in the CI log.
  assert.deepEqual(
    lines.filter(({ text }) => personal(text)).map(({ place }) => place),
    [],
    "use a role address, a placeholder or private configuration",
  );
});

test("each public contact is on its own page and nowhere else", () => {
  const alias = /\b(?:support|privacy|info|dev|hello)(?:@|%40)otterware\.app\b/gi;
  const found = lines.flatMap(({ file, text }) =>
    [...text.matchAll(alias)].map(([address]) => `${file} ${address}`),
  );
  assert.deepEqual(
    [...new Set(found)].sort(),
    Object.entries(CONTACTS)
      .map(([file, address]) => `${file} ${address}`)
      .sort(),
  );
});
