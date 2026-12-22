import * as S from "effect/Schema";
import type { RunCommand } from "./index";
import { attempt, evaluate } from "@otter/shared/effects";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { publishFiles, pullFiles } from "./transfer";
import {
  artifactFilesResponseSchema,
  artifactListResponseSchema,
  artifactResponseSchema,
  artifactVersionsResponseSchema,
  createArtifactInputSchema,
  type Artifact,
} from "@otter/contracts/drive";
import type { Command } from "commander";
import open from "open";
import pc from "picocolors";
import { ApiClient } from "./client";
import { getProfile } from "./config";
import { resolveFolderReference, readFolderList } from "./folders";
import { discoverFiles, resolveEntryPath } from "./files";
import type { GlobalOptions } from "./output";
import { note, printJson, success, table } from "./output";

const readCreateArtifactInput = S.decodeUnknownSync(createArtifactInputSchema);
const readArtifactFilesResponse = S.decodeUnknownEffect(artifactFilesResponseSchema);
const readArtifactVersionsResponse = S.decodeUnknownEffect(artifactVersionsResponseSchema);

const readArtifactResponse = S.decodeUnknownEffect(artifactResponseSchema);
const readArtifactListResponse = S.decodeUnknownEffect(artifactListResponseSchema);

interface ArtifactListOptions {
  archived?: boolean;
  limit?: string;
}

interface CreateOptions {
  description?: string;
  entry?: string;
  label?: string;
  slug: string;
  title: string;
}

interface PushOptions {
  entry?: string;
  ifVersion?: string;
  label: string;
}

interface VersionOptions {
  version?: string;
}

interface PullOptions extends VersionOptions {
  force?: boolean;
}

interface UpdateOptions {
  description?: string;
  slug?: string;
  title?: string;
}

function globals(command: Command): GlobalOptions {
  return command.optsWithGlobals<GlobalOptions>();
}

const clientFor = Effect.fnUntraced(function* (
  command: Command,
): Effect.fn.Return<ApiClient, Error> {
  const { profile } = yield* getProfile(globals(command).profile);
  return new ApiClient(profile);
});

function versionQuery(version?: string): string {
  return version ? `?version=${encodeURIComponent(version)}` : "";
}

function displayArtifact(artifact: Artifact): void {
  process.stdout.write(`${pc.bold(artifact.title)}\n`);
  process.stdout.write(`${artifact.id} · ${artifact.slug}\n`);
  process.stdout.write(
    `${artifact.versionCount} version${artifact.versionCount === 1 ? "" : "s"}\n`,
  );
  if (artifact.description) process.stdout.write(`${artifact.description}\n`);
  process.stdout.write(`${artifact.url}\n`);
}

export function registerArtifactCommands(program: Command, run: RunCommand): void {
  const artifacts = program
    .command("artifacts")
    .alias("artifact")
    .description("Create, publish, read, and manage artifacts");

  artifacts
    .command("list")
    .alias("ls")
    .description("List artifacts")
    .option("--archived", "Include archived artifacts")
    .option("--limit <number>", "Maximum results", "50")
    .action(
      run(
        Effect.fnUntraced(function* (options: ArtifactListOptions, command: Command) {
          const query = new URLSearchParams({ limit: options.limit ?? "50" });
          if (options.archived) query.set("archived", "true");
          const result = yield* readArtifactListResponse(
            yield* (yield* clientFor(command)).get(`/api/v1/artifacts?${query}`),
          );
          if (globals(command).json) printJson(result);
          else {
            table(
              result.data.map((artifact) => ({
                id: artifact.id,
                slug: artifact.slug,
                title: artifact.title,
                status: artifact.archivedAt ? "archived" : "active",
                version: artifact.currentVersion?.number ?? "-",
                updated: artifact.updatedAt,
              })),
            );
          }
        }),
      ),
    );

  artifacts
    .command("show")
    .argument("<artifact>", "Artifact ID or slug")
    .description("Show artifact metadata")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, _options: unknown, command: Command) {
          const result = yield* readArtifactResponse(
            yield* (yield* clientFor(command)).get(`/api/v1/artifacts/${id}`),
          );
          if (globals(command).json) printJson(result);
          else displayArtifact(result.data);
        }),
      ),
    );

  artifacts
    .command("create")
    .argument("<path>", "File or directory to publish as version 1")
    .requiredOption("--slug <slug>", "URL slug")
    .requiredOption("--title <title>", "Artifact title")
    .option("--description <description>", "Artifact description", "")
    .option("--entry <path>", "Entry file inside the artifact")
    .option("--label <label>", "Version label", "Initial version")
    .action(
      run(
        Effect.fnUntraced(function* (path: string, options: CreateOptions, command: Command) {
          const client = yield* clientFor(command);
          const files = yield* discoverFiles(path);
          const entryPath = yield* evaluate(() => resolveEntryPath(files, options.entry));
          const metadata = yield* evaluate(() =>
            readCreateArtifactInput({
              slug: options.slug,
              title: options.title,
              description: options.description,
              entryPath,
              label: options.label,
            }),
          );
          const { json } = globals(command);
          const result = yield* Effect.acquireUseRelease(
            client.post("/api/v1/artifacts", metadata).pipe(
              Effect.flatMap(readArtifactResponse),
              Effect.map((result) => result.data),
            ),
            ({ id }) =>
              publishFiles(
                client,
                id,
                { entryPath, files, label: metadata.label, expectedCurrentVersion: 0 },
                json ? undefined : note,
              ),
            ({ id }, exit) =>
              Exit.isFailure(exit)
                ? Effect.ignore(client.delete(`/api/v1/artifacts/${encodeURIComponent(id)}/draft`))
                : Effect.void,
          );
          if (json) printJson(result);
          else {
            success(`Created ${pc.bold(result.data.artifact.title)}.`);
            process.stdout.write(`${result.data.artifact.url}\n`);
          }
        }),
      ),
    );

  artifacts
    .command("push")
    .argument("<artifact>", "Artifact ID or slug")
    .argument("<path>", "File or directory to publish")
    .requiredOption("--label <label>", "Description of this version")
    .option("--entry <path>", "Entry file inside the artifact")
    .option("--if-version <number>", "Fail unless this is the current version")
    .action(
      run(
        Effect.fnUntraced(function* (
          id: string,
          path: string,
          options: PushOptions,
          command: Command,
        ) {
          const client = yield* clientFor(command);
          const artifact = (yield* readArtifactResponse(
            yield* client.get(`/api/v1/artifacts/${id}`),
          )).data;
          const files = yield* discoverFiles(path);
          const entryPath = yield* evaluate(() => resolveEntryPath(files, options.entry));
          const result = yield* publishFiles(
            client,
            artifact.id,
            {
              entryPath,
              files,
              label: options.label,
              expectedCurrentVersion: options.ifVersion ? Number(options.ifVersion) : undefined,
            },
            globals(command).json ? undefined : note,
          );
          if (globals(command).json) printJson(result);
          else {
            success(`Published ${pc.bold(artifact.title)} v${result.data.version.number}.`);
            process.stdout.write(`${result.data.artifact.url}\n`);
          }
        }),
      ),
    );

  artifacts
    .command("update")
    .argument("<artifact>", "Artifact ID or slug")
    .description("Update metadata without creating a version")
    .option("--slug <slug>")
    .option("--title <title>")
    .option("--description <description>")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, options: UpdateOptions, command: Command) {
          const update = Object.fromEntries(
            Object.entries(options).filter(([, value]) => value !== undefined),
          );
          const result = yield* readArtifactResponse(
            yield* (yield* clientFor(command)).patch(`/api/v1/artifacts/${id}`, update),
          );
          if (globals(command).json) printJson(result);
          else success(`Updated ${pc.bold(result.data.title)}.`);
        }),
      ),
    );

  artifacts
    .command("move")
    .argument("<artifact>", "Artifact ID or slug")
    .argument("<folder>", "Destination folder ID, slug, or unique name")
    .description("Move an artifact to another folder")
    .action(
      run(
        Effect.fnUntraced(function* (
          id: string,
          folderRef: string,
          _options: unknown,
          command: Command,
        ) {
          const { profile } = yield* getProfile(globals(command).profile);
          if (!profile.accessToken || profile.apiKey) {
            return yield* Effect.fail(
              new Error("Moving artifacts requires a user login, not an API key."),
            );
          }
          const client = new ApiClient(profile);
          const { data: folders } = yield* readFolderList(yield* client.get("/api/v1/folders"));
          const destination = yield* evaluate(() => resolveFolderReference(folders, folderRef));
          const result = yield* readArtifactResponse(
            yield* client.post(`/api/v1/artifacts/${id}/move`, {
              folderId: destination.id,
            }),
          );
          if (globals(command).json) printJson(result);
          else {
            success(`Moved ${pc.bold(result.data.title)} to ${pc.bold(destination.name)}.`);
            process.stdout.write(`${result.data.url}\n`);
          }
        }),
      ),
    );

  artifacts
    .command("versions")
    .argument("<artifact>")
    .description("List immutable versions")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, _options: unknown, command: Command) {
          const result = yield* readArtifactVersionsResponse(
            yield* (yield* clientFor(command)).get(`/api/v1/artifacts/${id}/versions`),
          );
          if (globals(command).json) printJson(result);
          else
            table(
              result.data.map((version) => ({
                version: version.number,
                label: version.label,
                files: version.fileCount,
                bytes: version.byteSize,
                created: version.createdAt,
                by: version.createdBy?.name ?? "-",
              })),
            );
        }),
      ),
    );

  artifacts
    .command("files")
    .argument("<artifact>")
    .option("--version <number>")
    .description("List files in a version")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, options: VersionOptions, command: Command) {
          const result = yield* readArtifactFilesResponse(
            yield* (yield* clientFor(command)).get(
              `/api/v1/artifacts/${id}/files${versionQuery(options.version)}`,
            ),
          );
          if (globals(command).json) printJson(result);
          else
            table(
              result.data.map((file) => ({
                path: file.path,
                type: file.contentType,
                bytes: file.size,
                sha256: file.sha256.slice(0, 12),
              })),
            );
        }),
      ),
    );

  artifacts
    .command("read")
    .argument("<artifact>")
    .argument("[path]", "File path; defaults to the version entry")
    .option("--version <number>")
    .description("Write a file to standard output")
    .action(
      run(
        Effect.fnUntraced(function* (
          id: string,
          path: string | undefined,
          options: VersionOptions,
          command: Command,
        ) {
          const query = new URLSearchParams();
          if (options.version) query.set("version", options.version);
          if (path) query.set("path", path);
          const bytes = yield* (yield* clientFor(command)).bytes(
            `/api/v1/artifacts/${id}/content?${query}`,
          );
          process.stdout.write(Buffer.from(bytes));
        }),
      ),
    );

  artifacts
    .command("pull")
    .argument("<artifact>")
    .argument("[destination]", "Destination directory", ".")
    .option("--version <number>")
    .description("Download every file in a version")
    .action(
      run(
        Effect.fnUntraced(function* (
          id: string,
          destination: string,
          options: PullOptions,
          command: Command,
        ) {
          const client = yield* clientFor(command);
          const files = (yield* readArtifactFilesResponse(
            yield* client.get(`/api/v1/artifacts/${id}/files${versionQuery(options.version)}`),
          )).data;
          const root = resolve(destination);
          yield* pullFiles(
            client,
            id,
            files,
            root,
            options.version,
            globals(command).json ? undefined : note,
          );
          if (globals(command).json) printJson({ destination: root, files });
          else success(`Downloaded ${files.length} files to ${root}.`);
        }),
      ),
    );

  artifacts
    .command("open")
    .argument("<artifact>")
    .description("Open an artifact in the browser")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, _options: unknown, command: Command) {
          const artifact = (yield* readArtifactResponse(
            yield* (yield* clientFor(command)).get(`/api/v1/artifacts/${id}`),
          )).data;
          yield* attempt(() => open(artifact.url));
          if (globals(command).json) printJson({ url: artifact.url });
          else note(artifact.url);
        }),
      ),
    );

  artifacts
    .command("promote")
    .argument("<artifact>")
    .requiredOption("--version <number>")
    .description("Make an existing immutable version current")
    .action(
      run(
        Effect.fnUntraced(function* (id: string, options: VersionOptions, command: Command) {
          const result = yield* readArtifactResponse(
            yield* (yield* clientFor(command)).post(`/api/v1/artifacts/${id}/promote`, {
              version: Number(options.version),
            }),
          );
          if (globals(command).json) printJson(result);
          else success(`Promoted ${pc.bold(result.data.title)} to v${options.version}.`);
        }),
      ),
    );

  for (const action of ["archive", "restore"] as const) {
    artifacts
      .command(action)
      .argument("<artifact>")
      .description(`${action === "archive" ? "Archive" : "Restore"} an artifact`)
      .action(
        run(
          Effect.fnUntraced(function* (id: string, _options: unknown, command: Command) {
            const client = yield* clientFor(command);
            const result = yield* readArtifactResponse(
              action === "archive"
                ? yield* client.delete(`/api/v1/artifacts/${id}`)
                : yield* client.post(`/api/v1/artifacts/${id}/restore`),
            );
            if (globals(command).json) printJson(result);
            else
              success(
                `${action === "archive" ? "Archived" : "Restored"} ${pc.bold(result.data.title)}.`,
              );
          }),
        ),
      );
  }
}
