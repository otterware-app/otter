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
  const { snapshot, error, loading, refresh } = useDirectory();
  const [review, setReview] = useState<Review | null>(null);
  const results = library(builtIn, snapshot?.entries ?? [], browse);
  const { selected, grouped, shown, searching, total, start, page } = results;
  const end = start + shown.length;
  const reset = () => onChange(initialBrowse);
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
      {!snapshot ? (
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
      ) : null}
      {snapshot?.warning ? (
        <SettingsGroup>
          <SettingsRow title="Private catalog" description={snapshot.warning} />
        </SettingsGroup>
      ) : null}
      {snapshot?.unavailable?.length ? <Unavailable snapshot={snapshot} /> : null}
      {builtIn.length || snapshot?.entries.length ? (
        <LibraryControls browse={browse} onChange={onChange} open={onSelect} results={results} />
      ) : null}
      {grouped && builtIn.length ? (
        <BuiltInList entries={builtIn} onSelect={onSelect} />
      ) : total ? (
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
                    onReview={setReview}
                    snapshot={snapshot}
                  />
                )
              ),
            )}
          </SettingsGroup>
          {start || end < total ? (
            <nav
              aria-label="Extension results"
              className="flex items-center justify-between gap-2 text-body text-muted-foreground"
            >
              <Button
                variant="ghost"
                disabled={!start}
                onClick={() => onChange({ ...browse, page: page - 1 })}
              >
                <ChevronLeftIcon />
                Previous
              </Button>
              <span aria-live="polite" className="tabular-nums">
                {start + 1}–{end} of {total}
              </span>
              <Button
                variant="ghost"
                disabled={end === total}
                onClick={() => onChange({ ...browse, page: page + 1 })}
              >
                Next
                <ChevronRightIcon />
              </Button>
            </nav>
          ) : null}
        </div>
      ) : snapshot || searching ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <SearchXIcon aria-hidden className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium" role="status">
            {searching
              ? "No matching extensions"
              : selected === "Installed"
                ? "No extensions installed"
                : "No new extensions to discover"}
          </p>
          {searching || snapshot?.entries.length ? (
            <Button variant="ghost" onClick={reset}>
              {searching
                ? "Clear search and filters"
                : selected === "Installed"
                  ? "Browse extensions"
                  : "View installed extensions"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {review && review.session === snapshot ? (
        <ReviewRelease review={review} onClose={() => setReview(null)} onSaved={onSelect} />
      ) : null}
    </SettingsPageContainer>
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
