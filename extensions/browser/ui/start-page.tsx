import { CirclePlayIcon, FolderIcon, PuzzleIcon, SearchIcon, StoreIcon } from "lucide-react";

import { uiHost } from "./host";
import { CHROME_WEB_STORE_URL, openTab } from "./store";

const SUGGESTED = [
  { name: "Google", url: "https://www.google.com/", Icon: SearchIcon },
  { name: "YouTube", url: "https://www.youtube.com/", Icon: CirclePlayIcon },
  { name: "Otter Drive", url: "https://drive.otterware.app/", Icon: FolderIcon },
  { name: "Chrome Web Store", url: CHROME_WEB_STORE_URL, Icon: StoreIcon },
];

export function StartPage({ onNavigate }: { onNavigate: (url: string) => void }) {
  const tile =
    "flex cursor-pointer items-center gap-2.5 rounded-xl bg-foreground/[0.04] px-4 py-3 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-focus-ring [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-8">
        <h2 className="text-sm font-medium text-foreground">Tools</h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          <button type="button" className={tile} onClick={() => uiHost().openSettings()}>
            <PuzzleIcon />
            Chrome extensions
          </button>
        </div>
        <h2 className="mt-5 text-sm font-medium text-foreground">Suggested</h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
          {SUGGESTED.map((site) => (
            <button
              key={site.url}
              type="button"
              onClick={() => onNavigate(site.url)}
              onAuxClick={(e) => {
                if (e.button === 1) openTab(site.url, { background: true });
              }}
              className="flex cursor-pointer flex-col items-center gap-3 rounded-xl px-2 py-4 text-sm text-foreground outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-surface">
                <site.Icon className="size-5" aria-hidden />
              </span>
              <span className="truncate">{site.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
