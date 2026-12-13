import { type ShareRole } from "@otter/contracts/drive";
import type {
  ApiKey,
  DriveArtifact,
  DriveFolder,
  DriveMember,
  DrivePreview,
  DriveVersion,
  ShareTarget,
} from "../shared/operations.ts";

export type {
  ApiKey,
  DriveArtifact,
  DriveFolder,
  DriveMember,
  DrivePreview,
  DriveVersion,
  ShareRole,
  ShareTarget,
};
export { SHARED, driveStatus, accountChanged } from "./account.ts";
export { changedElsewhere } from "./cache.ts";
export { drives, folders, setDriveHidden } from "./folders.ts";
export { getArtifact, versions } from "./access.ts";
export { artifacts, sharedWithMe, saved } from "./lists.ts";
export { prefetch } from "./prefetch.ts";
export { documentKind, preview, stream } from "./preview.ts";
export {
  rename,
  setArchived,
  promoteVersion,
  move,
  deletePermanently,
  createFolder,
  updateFolder,
  deleteFolder,
} from "./changes.ts";
export { thumbnail, download } from "./download.ts";
export { uploadPicked, uploadBytes, uploadNewVersion } from "./upload.ts";
export { type DriveEdit, delimited, saveEdit, patchWorkbook } from "./edit.ts";
export { sharing, sharePeople, setShareRole, setShareLink, suggestPeople, me } from "./sharing.ts";
export { resolveLink } from "./links.ts";
export {
  createDrive,
  renameDrive,
  deleteDrive,
  driveMembers,
  transferDrive,
  storage,
  changeStorage,
  apiKeys,
  createApiKey,
  revokeApiKey,
} from "./management.ts";
export { search } from "./search.ts";
export { type PublishInput, publish } from "./publish.ts";
export { slugFor, emailPage } from "./names.ts";
