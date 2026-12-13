import type { FileInfo, Platform } from "@otter/runtime/platform";
import { Directory, File, Paths } from "expo-file-system";

/** Core's files, at paths relative to `root` in the app's documents. */
export function appFiles(root: string): Platform["files"] {
  const at = (path: string) => new File(Paths.document, root, path);
  return {
    async read(path) {
      const file = at(path);
      // `bytes()` reads off the JS thread, so a write's `moveSync` (delete, then move) can take
      // the file away mid-read. It's back once the move returns: read it again.
      for (let tries = 1; ; tries++) {
        if (!file.exists) return null;
        try {
          return await file.bytes();
        } catch (error) {
          if (tries === 3) throw error;
        }
      }
    },
    async write(path, data) {
      const file = at(path);
      file.parentDirectory.create({ intermediates: true, idempotent: true });
      // Written beside it and moved over it, so a quit mid-write leaves the old file whole.
      const next = new File(file.parentDirectory, `${file.name}.next`);
      await next.write(data);
      next.moveSync(file, { overwrite: true });
    },
    async remove(path) {
      const file = at(path);
      if (file.exists) file.delete();
    },
    async list(path) {
      const dir = new Directory(Paths.document, root, path);
      if (!dir.exists) return [];
      return dir
        .list()
        .filter((entry) => entry instanceof File)
        .map((file): FileInfo => ({
          name: file.name,
          size: file.size,
          modifiedAt: file.lastModified ?? 0,
        }));
    },
    uri: (path) => at(path).uri,
  };
}
