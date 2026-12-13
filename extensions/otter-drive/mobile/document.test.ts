import {
  driveApi,
  type DriveArtifact,
  type DrivePreview,
} from "@otter/extension-otter-drive/shared/api";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  artifactQuery,
  documentPreview,
  documentStream,
  previewTarget,
  thumbnailQuery,
  versionsQuery,
} from "./document.ts";

const ref = { owner: "alice", id: "report", folderId: "shared" };
const target = { ...ref, version: 3 };
const document = { id: ref.id, current: { number: 3, entryPath: "report.mp4" } } as DriveArtifact;

afterEach(() => vi.restoreAllMocks());

it("skips missing versions and streams the current video without fetching a preview", () => {
  expect(previewTarget(ref, { ...document, current: null }, null)).toBeNull();
  expect(previewTarget(ref, document, null)).toEqual({ target, video: true });
  // Earlier versions need their own metadata. They might be a table or text.
  expect(previewTarget(ref, document, 1)).toEqual({
    target: { ...target, version: 1 },
    video: false,
  });
});

it("isolates metadata, version history, stream credentials and preview bytes across accounts and locations", () => {
  const client = new QueryClient();
  for (const options of [artifactQuery, versionsQuery, documentPreview, documentStream]) {
    const key = options(target).queryKey;
    client.setQueryData(key, "private");
    for (const change of [{ owner: "bob" }, { folderId: undefined }, { id: "other" }])
      expect(client.getQueryData(options({ ...target, ...change }).queryKey)).toBeUndefined();
  }
  expect(client.getQueryData(documentPreview({ ...target, version: 4 }).queryKey)).toBeUndefined();
  expect(client.getQueryData(documentStream({ ...target, version: 4 }).queryKey)).toBeUndefined();
  client.clear();
});

it("keeps thumbnails across rotating URLs but never across accounts or document versions", () => {
  const key = thumbnailQuery(ref.owner, document).queryKey;
  expect(thumbnailQuery(ref.owner, { ...document, thumbnailUrl: "renewed" }).queryKey).toEqual(key);
  expect(thumbnailQuery("bob", document).queryKey).not.toEqual(key);
  expect(
    thumbnailQuery(ref.owner, { ...document, current: { ...document.current!, number: 4 } })
      .queryKey,
  ).not.toEqual(key);
});

it("a late preview cannot replace a different account's view after navigation", async () => {
  const client = new QueryClient();
  let release!: (data: DrivePreview) => void;
  vi.spyOn(driveApi, "preview")
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    )
    .mockResolvedValueOnce({ kind: "text", text: "Current", truncated: false });
  const first = client.fetchQuery(documentPreview(target));
  const next = documentPreview({ ...target, owner: "bob" });
  const current = await client.fetchQuery(next);
  release({ kind: "text", text: "Private", truncated: false });
  await first;
  expect(client.getQueryData(next.queryKey)).toEqual(current);
  expect(driveApi.preview).toHaveBeenCalledTimes(2);
  expect(driveApi.preview).toHaveBeenCalledWith("report", "shared", 3);
  client.clear();
});
