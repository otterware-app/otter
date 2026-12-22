import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { readableError } from "@otter/client/errors";
import { Button } from "@otter/ui/components/button";
import { SettingsGroup, SettingsPageContainer, SettingsRow } from "@otter/ui/components/settings";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, SearchXIcon } from "lucide-react";
import { EXTENSIONS, useExtensionState } from "../registry";
import type { ModuleSettingsProps, UiExtension } from "../types";
import { BuiltInDetails, BuiltInList, BuiltInRow } from "./built-in";
import { library, initialBrowse, type Browse } from "./library";
import { LibraryControls } from "./library-controls";
import { useDirectory } from "./state";
import { Details } from "./details";
import { DevelopmentImport } from "./development-import";
import { DirectoryRow, Unavailable } from "./directory-row";
import { catalogContributions } from "./contributions";
import { ReviewRelease, type Review } from "./release";

type LibraryResults = ReturnType<typeof library>;
type Snapshot = NonNullable<ReturnType<typeof useDirectory>["snapshot"]>;

function Directory({
  builtIn,
  onSelect,
  browse,
  onChange,
}: {
  builtIn: UiExtension[];
  onSelect: ModuleSettingsProps["onSelect"];
  browse: Browse;
  onChange(next: Browse): void;
}) {
  const { snapshot } = useDirectory();
  const [review, setReview] = useState<Review | null>(null);
  const results = library(builtIn, snapshot?.entries ?? [], browse);
  const hasEntries = !!snapshot?.entries.length;
  return (
    <SettingsPageContainer
      title="Extensions"
      className="space-y-6"
      action={
        snapshot?.developerMode ? (
          <DevelopmentImport snapshot={snapshot} onReview={setReview} />
        ) : null
      }
    >
      <DirectoryNotices />
      {builtIn.length || hasEntries ? (
        <LibraryControls browse={browse} onChange={onChange} open={onSelect} results={results} />
      ) : null}
      {results.grouped && builtIn.length ? (
        <BuiltInList entries={builtIn} onSelect={onSelect} />
      ) : (
        <Results
          results={results}
          snapshot={snapshot}
          onSelect={onSelect}
          onReview={setReview}
          onPage={(page) => onChange({ ...browse, page })}
          onReset={() => onChange(initialBrowse)}
        />
      )}
      {review && review.session === snapshot ? (
        <ReviewRelease review={review} onClose={() => setReview(null)} onSaved={onSelect} />
      ) : null}
    </SettingsPageContainer>
  );
}

function DirectoryNotices() {
  const { snapshot, error, loading, refresh } = useDirectory();
  if (snapshot) {
    return (
      <>
        {snapshot.warning ? (
          <SettingsGroup>
            <SettingsRow title="Private catalog" description={snapshot.warning} />
          </SettingsGroup>
        ) : null}
        {snapshot.unavailable?.length ? <Unavailable snapshot={snapshot} /> : null}
      </>
    );
  }
  return (
    <SettingsGroup>
      {error ? (
        <SettingsRow
          title="Couldn’t load extensions"
          description={readableError(error)}
          control={<Button onClick={() => void refresh()}>Try again</Button>}
        />
      ) : (
        <SettingsRow
          title={
            loading ? "Loading extensions…" : "Sign in to your Otter account to add extensions."
          }
        />
      )}
    </SettingsGroup>
  );
}

function Results({
  results,
  snapshot,
  onSelect,
  onReview,
  onPage,
  onReset,
}: {
  results: LibraryResults;
  snapshot: Snapshot | undefined;
  onSelect: ModuleSettingsProps["onSelect"];
  onReview(review: Review): void;
  onPage(page: number): void;
  onReset(): void;
}) {
  const { selected, searching, total, shown } = results;
  if (!total) {
    if (!snapshot && !searching) return null;
    return (
      <NoResults
        searching={searching}
        installed={selected === "Installed"}
        onReset={searching || snapshot?.entries.length ? onReset : undefined}
      />
    );
  }
  return (
    <div className="space-y-3">
      <h2 className="sr-only">{selected}</h2>
      <SettingsGroup>
        {shown.map((result) =>
          "builtIn" in result ? (
            <BuiltInRow
              key={result.builtIn.manifest.id}
              extension={result.builtIn}
              action={result.action}
              onSelect={onSelect}
            />
          ) : (
            snapshot && (
              <DirectoryRow
                key={result.entry.id}
                entry={result.entry}
                release={result.release}
                action={result.action}
                open={() => onSelect(result.entry.id)}
                onReview={onReview}
                snapshot={snapshot}
              />
            )
          ),
        )}
      </SettingsGroup>
      <Pager results={results} onPage={onPage} />
    </div>
  );
}

function Pager({
  results: { start, shown, total, page },
  onPage,
}: {
  results: LibraryResults;
  onPage(page: number): void;
}) {
  const end = start + shown.length;
  if (!start && end >= total) return null;
  return (
    <nav
      aria-label="Extension results"
      className="flex items-center justify-between gap-2 text-body text-muted-foreground"
    >
      <Button variant="ghost" disabled={!start} onClick={() => onPage(page - 1)}>
        <ChevronLeftIcon />
        Previous
      </Button>
      <span aria-live="polite" className="tabular-nums">
        {start + 1}–{end} of {total}
      </span>
      <Button variant="ghost" disabled={end === total} onClick={() => onPage(page + 1)}>
        Next
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}

function emptyMessage(searching: boolean, installed: boolean) {
  if (searching) return { text: "No matching extensions", action: "Clear search and filters" };
  return installed
    ? { text: "No extensions installed", action: "Browse extensions" }
    : { text: "No new extensions to discover", action: "View installed extensions" };
}

function NoResults({
  searching,
  installed,
  onReset,
}: {
  searching: boolean;
  installed: boolean;
  onReset?(): void;
}) {
  const { text, action } = emptyMessage(searching, installed);
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <SearchXIcon aria-hidden className="size-6 text-muted-foreground" />
      <p className="text-sm font-medium" role="status">
        {text}
      </p>
      {onReset ? (
        <Button variant="ghost" onClick={onReset}>
          {action}
        </Button>
      ) : null}
    </div>
  );
}

export function CatalogSettings(props: ModuleSettingsProps) {
  const { owner } = useDirectory();
  return <CatalogPane key={owner} {...props} />;
}

function CatalogPane({ item, onSelect }: ModuleSettingsProps) {
  const [browse, setBrowse] = useState(initialBrowse);
  const { snapshot } = useDirectory();
  const builtIn = useExtensionState().available.filter((extension) =>
    EXTENSIONS.includes(extension),
  );
  const bundled = builtIn.find(({ manifest }) => manifest.id === item);
  const entry = snapshot?.entries.find((ext) => ext.id === item);
  if (!bundled && !entry)
    return (
      <Directory
        key={snapshot?.owner}
        builtIn={builtIn}
        onSelect={onSelect}
        browse={browse}
        onChange={setBrowse}
      />
    );
  return (
    <SettingsPageContainer
      title="Extensions"
      action={
        <Button variant="ghost" onClick={() => onSelect()}>
          <ArrowLeftIcon /> All extensions
        </Button>
      }
    >
      {bundled ? (
        <BuiltInDetails extension={bundled} />
      ) : entry && snapshot ? (
        <Details
          key={snapshot.owner + entry.id}
          session={snapshot}
          entry={entry}
          onRemoved={() => onSelect()}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

export function ModuleSettings({ id }: { id: string }) {
  const { snapshot } = useDirectory();
  const entry = snapshot?.entries.find((ext) => ext.id === id);
  return entry && snapshot ? (
    <Details key={snapshot.owner + id} session={snapshot} entry={entry} inModule />
  ) : null;
}

export function RetiredModuleSettings({ pane }: { pane: string }) {
  const { snapshot, loading } = useDirectory();
  const navigate = useNavigate();
  useEffect(() => {
    if (loading) return;
    const owner = snapshot?.entries.find(
      ({ installed }) =>
        installed &&
        catalogContributions(installed.release.otter, false).declarations.modules?.some(
          (module) => module.id === pane,
        ),
    );
    void (owner
      ? navigate({
          to: "/settings/$pane/$item",
          params: { pane: "extensions", item: owner.id },
          replace: true,
        })
      : navigate({ to: "/settings/$pane", params: { pane: "extensions" }, replace: true }));
  }, [loading, navigate, pane, snapshot]);
  return null;
}
