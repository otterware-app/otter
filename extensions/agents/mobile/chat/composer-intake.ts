import type { PhoneFile } from "./attachment-files.ts";

/** A picker and native Paste can overlap, before the tray sees a file to stage. */
export function composerIntake({
  add,
  discard,
  fail,
}: {
  add: (files: PhoneFile[]) => Promise<void>;
  discard: (file: PhoneFile) => void;
  fail: (message: string) => void;
}) {
  let picks = 0;
  let pastes = 0;
  let paste: AbortSignal | null = null;

  const pick = async (session: AbortSignal, load: () => Promise<PhoneFile[]>) => {
    if (session.aborted) return;
    picks++;
    try {
      const files = await load();
      if (session.aborted) {
        for (const file of files) discard(file);
        return;
      }
      await add(files);
    } catch (error) {
      if (!session.aborted) fail(error instanceof Error ? error.message : String(error));
    } finally {
      picks--;
    }
  };

  return {
    busy: () => picks > 0 || pastes > 0,
    pick,
    pasteStart(session: AbortSignal | null) {
      // The native callbacks carry no request id. Overlapping pastes share the first session.
      if (pastes++ === 0) paste = session;
    },
    pasteImage(file: PhoneFile) {
      if (!paste || paste.aborted) return discard(file);
      void add([file]);
    },
    pasteFailed(message: string) {
      if (paste && !paste.aborted) fail(message);
    },
    pasteEnd() {
      pastes = Math.max(0, pastes - 1);
      if (!pastes) paste = null;
    },
  };
}
