import { useRef, useState } from "react";
import { catalog } from "@otter/client/catalog";
import { MAX_RELEASE_CHARS } from "@otterware/sdk";
import type { CatalogSnapshot } from "@otterware/sdk/host";
import { Button } from "@otter/ui/components/button";
import { FileUpIcon } from "lucide-react";
import { useCatalogError } from "./state";
import type { Review } from "./release";

export function DevelopmentImport({
  snapshot,
  onReview,
}: {
  snapshot: CatalogSnapshot;
  onReview(review: Review): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const report = useCatalogError();
  const [reading, setReading] = useState(false);
  async function inspect(file: File) {
    setReading(true);
    try {
      if (file.size > 4 * MAX_RELEASE_CHARS) throw new Error("This extension file is too large.");
      const json = await file.text();
      const release = await catalog.inspect(snapshot.owner, json);
      const installed = snapshot.entries.find((entry) => entry.id === release.otter.id)?.installed;
      onReview({ op: "import", release, session: snapshot, installed, json, source: "developer" });
    } catch (error) {
      report(error);
    } finally {
      setReading(false);
    }
  }
  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        accept=".json,application/json"
        aria-label="Extension file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void inspect(file);
        }}
      />
      <Button disabled={reading} onClick={() => input.current?.click()}>
        <FileUpIcon /> Import file
      </Button>
    </>
  );
}
