import { prefetchFolder } from "./prefetch.ts";
import { releaseCache } from "./cache.ts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import {
  attempt,
  background,
  evaluate,
  interactionsFor,
  onDriveChange,
  onOtterAccountChange,
  subscribe,
  supervised,
  type CoreExtension,
  type ExtensionOperations,
} from "@otter/core/extension-kit";
import type { DriveCalls } from "../shared/operations.ts";
import { manifest } from "../manifest.ts";
import * as drive from "./drive.ts";

type Params = Record<string, unknown> | undefined;
const text = (value: unknown, max = 500) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;

const id = (p: Params) => {
  const value = text(p?.id, 200);
  if (!value) throw new Error("Invalid Otter Drive document.");
  return value;
};

const folder = (p: Params) => text(p?.folderId, 200);

const needFolder = (p: Params) => {
  const value = folder(p);
  if (!value) throw new Error("Choose a drive.");
  return value;
};

const versionOf = (p: Params) =>
  typeof p?.version === "number" && Number.isInteger(p.version) && p.version > 0
    ? p.version
    : undefined;

const name = (p: Params) => {
  const value = text(p?.name, 200);
  if (!value) throw new Error("Give it a name.");
  return value;
};

const target = (p: Params): drive.ShareTarget => {
  const type = p?.type === "folder" || p?.type === "artifact" ? p.type : null;
  const value = text(p?.id, 200);
  if (!type || !value) throw new Error("Invalid Otter Drive sharing request.");
  return { type, id: value, ...(folder(p) ? { folderId: folder(p) } : {}) };
};

const role = (value: unknown): drive.ShareRole | null =>
  value === "viewer" || value === "editor" ? value : null;

const driveId = (p: Params) => {
  const value = text(p?.driveId, 200);
  if (!value) throw new Error("Invalid drive.");
  return value;
};

const backend = (p: Params) => {
  const value = text(p?.backendId, 200);
  if (!value) throw new Error("Invalid storage.");
  return value;
};

const fields = (value: unknown) => {
  const out: Record<string, string | boolean> = {};
  if (!value || typeof value !== "object") return out;
  for (const [k, v] of Object.entries(value).slice(0, 20))
    if (typeof v === "boolean" || (typeof v === "string" && v.length <= 4096)) out[k] = v;
  return out;
};

const strings = (value: unknown) =>
  Object.fromEntries(
    Object.entries(fields(value)).filter((e): e is [string, string] => typeof e[1] === "string"),
  );

const validated = <A>(make: () => Effect.Effect<A, Error>) => Effect.flatten(evaluate(make));

const operations = {
  "otterDrive:status": () => attempt(() => drive.driveStatus()),
  "otterDrive:drives": () => attempt(() => drive.drives()),
  "otterDrive:folders": () => attempt(() => drive.folders()),
  "otterDrive:setDriveHidden": (p) =>
    attempt(() => {
      const value = text(p?.id, 200);
      if (!value) throw new Error("Invalid drive.");
      return drive.setDriveHidden(value, p?.hidden === true);
    }),
  "otterDrive:saved": (p) =>
    attempt(() => {
      const what = p?.what;
      if (what !== "folders" && what !== "artifacts" && what !== "shared")
        throw new Error("Invalid Otter Drive list.");
      return drive.saved(what, folder(p));
    }),
  "otterDrive:artifacts": (p) =>
    attempt(() => drive.artifacts(needFolder(p), p?.archived === true)),
  "otterDrive:shared": () => attempt(() => drive.sharedWithMe()),
  "otterDrive:search": (p) => attempt(() => drive.search(text(p?.query, 200) ?? "")),
  "otterDrive:artifact": (p) => attempt(() => drive.getArtifact(id(p), folder(p))),
  "otterDrive:versions": (p) => attempt(() => drive.versions(id(p), folder(p))),
  "otterDrive:preview": (p) => attempt(() => drive.preview(id(p), folder(p), versionOf(p))),
  "otterDrive:stream": (p) => attempt(() => drive.stream(id(p), folder(p), versionOf(p))),
  "otterDrive:prefetch": (params) =>
    Effect.gen(function* () {
      const value = yield* evaluate(() => folder(params));
      if (value) yield* background("Drive.prefetch", prefetchFolder(value));
    }),
  "otterDrive:rename": (p) =>
    attempt(() => {
      const title = text(p?.title, 200);
      if (!title) throw new Error("Give it a title.");
      return drive.rename(id(p), folder(p), title);
    }),
  "otterDrive:setArchived": (p) =>
    attempt(() => drive.setArchived(id(p), folder(p), p?.archived === true)),
  "otterDrive:thumbnail": (p) => attempt(() => drive.thumbnail(id(p), folder(p))),
  "otterDrive:download": (p, origin) =>
    attempt(() =>
      drive.download(id(p), folder(p), versionOf(p), interactionsFor(origin).userFiles),
    ),
  "otterDrive:uploadVersion": (p, origin) =>
    validated(() => drive.uploadNewVersion(id(p), folder(p), interactionsFor(origin).userFiles)),
  "otterDrive:move": (p) =>
    attempt(() => {
      const to = text(p?.destination, 200);
      if (!to) throw new Error("Choose a folder.");
      return drive.move(id(p), folder(p), to);
    }),
  "otterDrive:deletePermanently": (p) => attempt(() => drive.deletePermanently(id(p), folder(p))),
  "otterDrive:createFolder": (p) => attempt(() => drive.createFolder(needFolder(p), name(p))),
  "otterDrive:updateFolder": (p) =>
    attempt(() => {
      const parentId = p?.parentId === undefined ? undefined : text(p.parentId, 200);
      return drive.updateFolder(needFolder(p), {
        ...(p?.name === undefined ? {} : { name: name(p) }),
        ...(parentId ? { parentId } : {}),
      });
    }),
  "otterDrive:deleteFolder": (p) => attempt(() => drive.deleteFolder(needFolder(p))),
  "otterDrive:sharing": (p) => attempt(() => drive.sharing(target(p))),
  "otterDrive:sharePeople": (p) =>
    attempt(() => {
      const emails = Array.isArray(p?.emails)
        ? p.emails.filter((e): e is string => typeof e === "string" && e.length <= 254)
        : [];
      const r = role(p?.role);
      if (!emails.length || emails.length > 20 || !r) throw new Error("Add someone by email.");
      const message = text(p?.message, 1_000);
      return drive.sharePeople(target(p), {
        emails,
        role: r,
        notify: p?.notify !== false,
        ...(message ? { message } : {}),
      });
    }),
  "otterDrive:setShareRole": (p) =>
    attempt(() => {
      const entry = text(p?.entryId, 200);
      if (!entry) throw new Error("Invalid Otter Drive sharing request.");
      return drive.setShareRole(target(p), entry, role(p?.role));
    }),
  "otterDrive:setShareLink": (p) => attempt(() => drive.setShareLink(target(p), role(p?.role))),
  "otterDrive:people": (p) => attempt(() => drive.suggestPeople(text(p?.query, 200) ?? "")),
  "otterDrive:me": () => attempt(() => drive.me()),
  "otterDrive:resolveLink": (p) =>
    attempt(() => {
      const href = text(p?.href, 2_000);
      return href ? drive.resolveLink(href) : Promise.resolve(null);
    }),
  "otterDrive:createDrive": (p) => attempt(() => drive.createDrive(name(p))),
  "otterDrive:renameDrive": (p) => attempt(() => drive.renameDrive(driveId(p), name(p))),
  "otterDrive:deleteDrive": (p) => attempt(() => drive.deleteDrive(driveId(p))),
  "otterDrive:driveMembers": (p) => attempt(() => drive.driveMembers(driveId(p))),
  "otterDrive:transferDrive": (p) =>
    attempt(() => {
      const userId = text(p?.userId, 200);
      if (!userId) throw new Error("Choose a member.");
      return drive.transferDrive(driveId(p), userId);
    }),
  "otterDrive:storage": (p) => attempt(() => drive.storage(driveId(p))),
  "otterDrive:changeStorage": (p) =>
    attempt(() => {
      const id = driveId(p);
      switch (p?.action) {
        case "connect":
          return drive.changeStorage(id, { action: "connect", input: fields(p.input) });
        case "default":
          return drive.changeStorage(id, {
            action: "default",
            backendId: p.backendId === null ? null : backend(p),
          });
        case "keys":
          return drive.changeStorage(id, {
            action: "keys",
            backendId: backend(p),
            keys: strings(p.keys),
          });
        case "verify":
        case "disconnect":
          return drive.changeStorage(id, { action: p.action, backendId: backend(p) });
        default:
          throw new Error("Invalid storage change.");
      }
    }),
  "otterDrive:apiKeys": () => attempt(() => drive.apiKeys()),
  "otterDrive:createApiKey": (p) => attempt(() => drive.createApiKey(name(p))),
  "otterDrive:revokeApiKey": (p) =>
    attempt(() => {
      const keyId = text(p?.keyId, 200);
      if (!keyId) throw new Error("Invalid key.");
      return drive.revokeApiKey(keyId);
    }),
  "otterDrive:saveEdit": (p) =>
    validated(() => {
      const edit = p?.edit as { text?: unknown; sheets?: unknown } | undefined;
      const source = p?.source as { version?: unknown; count?: unknown } | undefined;
      const from =
        Number.isInteger(source?.version) && Number.isInteger(source?.count)
          ? { version: source!.version as number, count: source!.count as number }
          : null;
      if (!from) throw new Error("Invalid edit.");
      if (typeof edit?.text === "string" && edit.text.length <= 10_000_000)
        return drive.saveEdit(id(p), folder(p), { text: edit.text }, from);
      const sheets = Array.isArray(edit?.sheets) ? edit.sheets : null;
      const valid =
        sheets &&
        sheets.length > 0 &&
        sheets.length <= 100 &&
        sheets.every(
          (sheet: { name?: unknown; rows?: unknown }) =>
            typeof sheet?.name === "string" &&
            Array.isArray(sheet.rows) &&
            sheet.rows.length <= 100_000 &&
            sheet.rows.every(
              (row: unknown) =>
                Array.isArray(row) &&
                row.length <= 1_000 &&
                row.every((cell: unknown) => typeof cell === "string"),
            ),
        );
      if (!valid) throw new Error("Invalid edit.");
      return drive.saveEdit(
        id(p),
        folder(p),
        { sheets: sheets as { name: string; rows: string[][] }[] },
        from,
      );
    }),
  "otterDrive:promoteVersion": (p) =>
    attempt(() => {
      const number = versionOf(p);
      if (!number) throw new Error("Choose a version.");
      return drive.promoteVersion(id(p), folder(p), number);
    }),
  "otterDrive:uploadPicked": (p, origin) =>
    validated(() => drive.uploadPicked(needFolder(p), interactionsFor(origin).userFiles)),
  "otterDrive:uploadBytes": (p) =>
    validated(() => {
      const name = text(p?.name, 255);
      const base64 = text(p?.base64, 140_000_000);
      if (!name || !base64) throw new Error("Invalid file.");
      const type = typeof p?.type === "string" ? p.type.slice(0, 200) : "";
      return drive.uploadBytes(needFolder(p), { name, type, base64 });
    }),
  "otterDrive:publish": (p) =>
    validated(() => {
      const accountId = text(p?.accountId),
        messageId = text(p?.messageId),
        title = text(p?.title);
      if (!accountId || !messageId || !title) throw new Error("Invalid Otter Drive request.");
      const attachmentId = p?.attachmentId === undefined ? undefined : text(p.attachmentId, 2_000);
      if (p?.attachmentId !== undefined && !attachmentId)
        throw new Error("Invalid Otter Drive request.");
      return drive.publish({ folderId: needFolder(p), accountId, messageId, attachmentId, title });
    }),
} satisfies ExtensionOperations<DriveCalls>;

export default {
  manifest,
  operations,
  activate: () =>
    Effect.gen(function* () {
      const run = yield* FiberSet.makeRuntime();
      yield* subscribe(() =>
        onOtterAccountChange(() => run(supervised("Drive.account", attempt(drive.accountChanged)))),
      );
    }),
  start: Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.sync(releaseCache));
    yield* subscribe(() => onDriveChange(drive.changedElsewhere));
  }),
} satisfies CoreExtension;
