import { CirclePlayIcon, FolderIcon, PuzzleIcon, SearchIcon, StoreIcon } from "lucide-react";
import { Button } from "@otter/ui/components/button";

import { uiHost } from "./host";
import { CHROME_WEB_STORE_URL, openTab } from "./store";

const SUGGESTED = [
  { name: "Google", url: "https://www.google.com/", Icon: SearchIcon },
  { name: "YouTube", url: "https://www.youtube.com/", Icon: CirclePlayIcon },
  { name: "Otter Drive", url: "https://drive.otterware.app/", Icon: FolderIcon },
  { name: "Chrome Web Store", url: CHROME_WEB_STORE_URL, Icon: StoreIcon },
];

export function StartPage({ onNavigate }: { onNavigate: (url: string) => void }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-8">
        <h2 className="text-sm font-medium text-foreground">Tools</h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          <Button
            className="h-auto justify-start gap-2.5 rounded-xl bg-muted px-4 py-3 hover:bg-row-highlight"
            onClick={() => uiHost().openSettings()}
          >
            <PuzzleIcon className="text-muted-foreground" />
            Chrome extensions
          </Button>
        </div>
        <h2 className="mt-5 text-sm font-medium text-foreground">Suggested</h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
          {SUGGESTED.map((site) => (
            <Button
              key={site.url}
              variant="ghost"
              onClick={() => onNavigate(site.url)}
              onAuxClick={(e) => {
                if (e.button === 1) openTab(site.url, { background: true });
              }}
              className="h-auto min-w-0 flex-col gap-3 rounded-xl px-2 py-4"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-surface">
                <site.Icon className="size-5" aria-hidden />
              </span>
              <span className="max-w-full truncate">{site.name}</span>
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
