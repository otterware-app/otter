import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  ATTACHMENTS_DIR,
  type ChatAttachment,
  type ToolFiles,
  chatFile,
  chatFilePath,
  MAX_CHAT_FILE_BYTES,
} from "@otter/core";

import { appInfo } from "../../backend-protocol.ts";

// Keep the old workspace name: renaming it would orphan existing Codex threads.
const directory = Effect.fnUntraced(function* (name: string) {
  const dir = path.join(appInfo().stateDir, name);
  yield* attempt(() => fs.mkdir(dir, { recursive: true }));
  return dir;
});
const workspace = directory("assistant-workspace");
const attachments = directory(ATTACHMENTS_DIR);
export const agentWorkspace = () => Effect.runPromise(workspace);
export const attachmentsDir = () => Effect.runPromise(attachments);

export function readAgentFile(href: string) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* evaluate(() => chatFilePath(href));
        const resolved = file.startsWith("~/")
          ? path.join(os.homedir(), file.slice(2))
          : path.resolve(yield* workspace, file);
        const handle = yield* Effect.acquireRelease(
          attempt(() => fs.open(resolved, "r")),
          (handle) => Effect.promise(() => handle.close()),
        );
        const stat = yield* attempt(() => handle.stat());
        if (!stat.isFile())
          return yield* Effect.fail(new Error("That link doesn't point to a file."));
        if (stat.size > MAX_CHAT_FILE_BYTES)
          return yield* Effect.fail(new Error("That file is too large to preview (50 MB max)."));
        const bytes = yield* attempt((signal) => handle.readFile({ signal }));
        return yield* evaluate(() => chatFile(path.basename(resolved), new Uint8Array(bytes)));
      }),
    ),
  );
}

export function attachmentPath(attachment: ChatAttachment): string {
  return path.join(appInfo().stateDir, attachment.path);
}

export const deviceFiles: ToolFiles = {
  save: (name, bytes) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const dir = path.join(yield* attachments, "mail", randomUUID());
        yield* attempt(() => fs.mkdir(dir, { recursive: true }));
        const file = path.join(dir, path.basename(name).replace(/^\.+/, "_") || "attachment");
        yield* attempt(() => fs.writeFile(file, bytes));
        return file;
      }),
    ),
  async read(file) {
    const resolved = file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : file;
    if (!path.isAbsolute(resolved)) throw new Error(`Give the file's full path: ${file}`);
    return { name: path.basename(resolved), bytes: new Uint8Array(await fs.readFile(resolved)) };
  },
};

/**
 * T3 Code's attachment context, appended to the prompt for every
 * attachment (images too: tools can't read inlined pixels, but can read paths).
 */
export function withAttachmentPaths(text: string, attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return text;
  const context = attachments
    .map((a) => `[Attached ${a.kind} "${a.name}" is saved at: ${attachmentPath(a)}]`)
    .join("\n");
  return text ? `${text}\n\n${context}` : context;
}
