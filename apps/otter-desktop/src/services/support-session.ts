import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { z } from "zod";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  MAX_SUPPORT_BODY,
  parseSupportDraft,
  SUPPORT_PLATFORMS,
  type SupportDraft,
  type SupportReport,
  type SupportSession,
} from "@otter/shared/support";

export function supportDirectory(home: string, id: unknown): string {
  if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
    throw new Error("Invalid support session.");
  return path.join(home, "support", id);
}

export function validSupportReport(value: unknown): value is SupportReport {
  const report = value as SupportReport | undefined;
  return (
    !!report &&
    (report.kind === undefined || report.kind === "bug" || report.kind === "feature") &&
    (report.platform === undefined || Object.hasOwn(SUPPORT_PLATFORMS, report.platform)) &&
    [report.title, report.happened, report.expected, report.steps].every(
      (field, index) =>
        typeof field === "string" && field.length <= [160, 6_000, 4_000, 4_000][index]!,
    ) &&
    !!report.title.trim() &&
    report.title.length <= 160
  );
}

/** Bound reads and refuse links: agents can write drafts, never redirect reads elsewhere. */
const readFile = (file: string, maxCharacters = MAX_SUPPORT_BODY) =>
  Effect.acquireUseRelease(
    attempt(() => fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)),
    Effect.fnUntraced(function* (handle) {
      const stat = yield* attempt(() => handle.stat());
      const limit = maxCharacters * 4 + 4_096;
      if (!stat.isFile() || stat.size > limit)
        return yield* Effect.fail(new Error("The support file is too large or invalid."));
      const bytes = Buffer.alloc(limit + 1);
      const { bytesRead } = yield* attempt(() => handle.read(bytes, 0, bytes.length, 0));
      if (bytesRead > limit) return yield* Effect.fail(new Error("The support file is too large."));
      return bytes.subarray(0, bytesRead).toString("utf8");
    }),
    (handle) => Effect.promise(() => handle.close()),
  );

const checkedDirectory = Effect.fnUntraced(function* (home: string, id: unknown) {
  const directory = yield* evaluate(() => supportDirectory(home, id));
  const stat = yield* attempt(() => fs.lstat(directory));
  if (!stat.isDirectory()) return yield* Effect.fail(new Error("Invalid support session."));
  return directory;
});

export const rememberSupportSession = Effect.fnUntraced(function* (
  home: string,
  session: SupportSession,
) {
  const directory = yield* checkedDirectory(home, session.id);
  yield* attempt(() =>
    fs.writeFile(path.join(directory, "session.json"), JSON.stringify(session), { mode: 0o600 }),
  );
  yield* attempt(() =>
    fs.writeFile(path.join(home, "support", "active.json"), JSON.stringify(session.id), {
      mode: 0o600,
    }),
  );
});

const sessionFile = z.looseObject({
  id: z.string(),
  agent: z.enum(["claude", "codex"]),
  report: z.custom<SupportReport>(validSupportReport),
  body: z.string().max(MAX_SUPPORT_BODY),
  hasScreenshot: z.boolean().catch(false),
  diagnostics: z
    .custom<SupportSession["diagnostics"]>(
      (value) =>
        value === null ||
        (typeof value === "object" &&
          value !== null &&
          "schemaVersion" in value &&
          value.schemaVersion === 1),
    )
    .catch(null),
});

export const resumeSupportSession = (home: string) =>
  Effect.gen(function* () {
    const active = yield* readFile(path.join(home, "support", "active.json"));
    const id = yield* evaluate(() => z.string().parse(JSON.parse(active)));
    const directory = yield* checkedDirectory(home, id);
    const text = yield* readFile(
      path.join(directory, "session.json"),
      MAX_SUPPORT_BODY * 2 + 15_000,
    );
    const session = yield* evaluate(() => sessionFile.parse(JSON.parse(text)));
    return session.id === id ? session : null;
  }).pipe(Effect.catchCause(() => Effect.succeed(null)));

export const readSupportDraft = Effect.fnUntraced(function* (
  home: string,
  id: unknown,
): Effect.fn.Return<SupportDraft | null, Error> {
  const directory = yield* checkedDirectory(home, id);
  for (const kind of ["issue", "findings"] as const) {
    const file = yield* Effect.result(readFile(path.join(directory, `${kind}.md`)));
    if (file._tag === "Success")
      return yield* evaluate(() => parseSupportDraft(file.success, kind));
    if (!("code" in file.failure) || file.failure.code !== "ENOENT")
      return yield* Effect.fail(file.failure);
  }
  return null;
});

export const forgetSupportSession = Effect.fnUntraced(function* (home: string, id: unknown) {
  yield* evaluate(() => supportDirectory(home, id));
  const current = yield* resumeSupportSession(home);
  if (current?.id === id)
    yield* attempt(() => fs.rm(path.join(home, "support", "active.json"), { force: true }));
});
