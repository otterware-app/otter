import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** Contacts people still write to. Only shrinks: move each to a role address. */
const PERSONAL_CONTACTS = [
  "apps/website/public/index.html",
  "apps/website/public/mail/privacy/index.html",
  "apps/website/public/mail/terms/index.html",
  "scripts/build-desktop-artifact.ts",
];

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

test("no personal mailbox is committed outside the contacts still in use", () => {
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
  ).split("\n");
  // Places only, so a failure doesn't publish the address in the CI log.
  const places = lines.flatMap((line) => {
    const [, file, number, text] = /^([^:]+):(\d+):(.*)$/.exec(line) ?? [];
    return file && personal(text!) ? [{ file, place: `${file}:${number}` }] : [];
  });
  const added = places.filter(({ file }) => !PERSONAL_CONTACTS.includes(file));
  assert.deepEqual(
    added.map(({ place }) => place),
    [],
    "use a role address, a placeholder or private configuration",
  );
  assert.deepEqual([...new Set(places.map(({ file }) => file))].sort(), PERSONAL_CONTACTS);
});
