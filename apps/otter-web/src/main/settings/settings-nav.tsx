import { useLatest } from "@otter/client/use-latest";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  CircleUserRoundIcon,
  FlaskConicalIcon,
  KeyboardIcon,
  LayoutGridIcon,
  MailCheckIcon,
  MessageSquareIcon,
  PaletteIcon,
  PuzzleIcon,
  ScrollTextIcon,
  SearchIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { changelogUrl } from "@otter/shared/changelog";
import { openLink } from "@otter/extension-browser/ui/store";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { features } from "../features";
import { useCommandHandlers } from "../keybindings/dispatch";
import { COMPACT_MODULE_COUNT, groupModules } from "../modules/directory";
import {
  searchSettings,
  settingsPaneLabel,
  settingsPaneShown,
  type SettingsResult,
} from "./settings-search";
import { requestProblemReport } from "../support/report-problem";
import { settingsPaneModule, useEnabledAppModules } from "../modules/registry";
import type { AppModule } from "../modules/types";
import { PLACE } from "../place-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { appApi, type AppSettingsPane, type SettingsPane } from "../app-api";

const APP_PANE_ICONS: Readonly<Record<AppSettingsPane, ComponentType>> = {
  general: Settings2Icon,
  accounts: CircleUserRoundIcon,
  appearance: PaletteIcon,
  keybindings: KeyboardIcon,
  modules: LayoutGridIcon,
  extensions: PuzzleIcon,
  labs: FlaskConicalIcon,
};

/** A pane's icon: its own, or its module's, as an outline. */
function PaneGlyph({ pane }: { pane: SettingsPane }) {
  if (Object.hasOwn(APP_PANE_ICONS, pane)) {
    const Icon = APP_PANE_ICONS[pane as AppSettingsPane];
    return <Icon />;
  }
  const Icon = settingsPaneModule(pane)?.Icon;
  return Icon ? <Icon selected={false} /> : null;
}

const APP_PANES: readonly AppSettingsPane[] = [
  "general",
  "accounts",
  "appearance",
  "keybindings",
  "extensions",
  "labs",
];

const ROW =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-(--sidebar-row-content-inset) text-left text-body font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring active:bg-sidebar-row-active [&>svg]:size-3.5 [&>svg]:mx-px [&>svg]:shrink-0";

const ROW_IDLE =
  "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground [&>svg]:text-sidebar-muted-foreground hover:[&>svg]:text-sidebar-foreground";

function revealCurrent(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: "nearest" });
}

export function SettingsNav({
  pane,
  onSelect,
  onBack,
}: {
  pane: SettingsPane;
  onSelect: (pane: SettingsPane, target?: string, item?: string) => void;
  onBack: () => void;
}) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const modules = useEnabledAppModules().filter((module) => module.settingsPane);
  const { builtIn, installed } = groupModules(modules);
  const grouped = modules.length > COMPACT_MODULE_COUNT && installed.length > 0;
  const selected = settingsPaneShown(pane) ? pane : "general";
  const results = searchSettings(query);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const activeResultIndex = Math.max(
    0,
    results.findIndex((result) => result.id === highlighted),
  );

  useCommandHandlers({
    "search.focus": () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
  });

  const activeResultId = results[activeResultIndex]?.id;
  useEffect(() => {
    if (!activeResultId) return;
    document
      .getElementById(`settings-search-result-${activeResultId}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeResultId]);

  const clearSearch = useCallback(() => {
    setQuery("");
    setHighlighted(undefined);
  }, []);
  const openResult = (item: SettingsResult) => {
    clearSearch();
    onSelect(item.pane, item.page ? undefined : (item.targetId ?? item.id), item.item);
  };
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && isSearching) {
      event.preventDefault();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted(results[(activeResultIndex + 1) % results.length].id);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted(results[(activeResultIndex - 1 + results.length) % results.length].id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) openResult(result);
    }
  };

  const paneButton = (section: SettingsPane, source?: string) => {
    const active = section === selected;
    const title = section === "modules" ? "All modules" : settingsPaneLabel(section);
    const label = source ? `${title} · ${source}` : title;
    return (
      <button
        key={section}
        ref={active ? revealCurrent : undefined}
        type="button"
        onClick={() => onSelect(section)}
        {...PLACE}
        aria-current={active ? "page" : undefined}
        className={cn(
          ROW,
          active
            ? "bg-sidebar-row-selected text-sidebar-foreground [&>svg]:text-sidebar-foreground"
            : ROW_IDLE,
        )}
      >
        <PaneGlyph pane={section} />
        <span className="truncate" title={source ? label : undefined}>
          {label}
        </span>
      </button>
    );
  };
  const moduleButton = (module: AppModule) => {
    if (!module.settingsPane) return null;
    const duplicate =
      module.owner.permissions &&
      modules.some((other) => other !== module && other.manifest.title === module.manifest.title);
    return paneButton(module.settingsPane, duplicate ? module.owner.id : undefined);
  };

  return (
    <>
      {/* In a browser tab there's no title band above (SidebarTitle): the
          heading centers in its place, after the sidebar toggle. */}
      <ScrollArea
        className="flex-1"
        viewportClassName="scroll-fade-y px-(--sidebar-content-inset) pb-8 pt-3 web:pt-[calc(var(--workspace-topbar-height)/2-1rem)]"
        contentClassName="flex flex-col gap-0.5"
      >
        <h2 className="mb-1 flex h-8 items-center pe-(--sidebar-row-content-inset) ps-(--sidebar-heading-inset) text-base font-semibold text-sidebar-foreground">
          Settings
        </h2>
        <div className="mb-2 flex h-9 shrink-0 items-center gap-2 rounded-pill bg-foreground/[0.06] ps-3 pe-2.5 transition-colors focus-within:bg-foreground/[0.08]">
          <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
          <input
            ref={searchInputRef}
            data-own-escape={isSearching ? "" : undefined}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setHighlighted(undefined);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search"
            spellCheck={false}
            aria-label="Search settings"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isSearching && hasResults}
            aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
            aria-activedescendant={
              isSearching && results[activeResultIndex]
                ? `settings-search-result-${results[activeResultIndex].id}`
                : undefined
            }
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground"
          />
          {isSearching ? (
            <button
              type="button"
              aria-label="Clear settings search"
              onClick={() => {
                clearSearch();
                searchInputRef.current?.focus();
              }}
              className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-sidebar-muted-foreground text-canvas outline-none hover:bg-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <XIcon className="size-2.5" strokeWidth={3} />
            </button>
          ) : null}
        </div>
        {isSearching ? (
          hasResults ? (
            <div
              id="settings-search-results"
              role="listbox"
              aria-label="Settings search results"
              className="flex flex-col gap-0.5"
            >
              {results.map((item, index) => {
                const active = index === activeResultIndex;
                const caption =
                  settingsPaneLabel(item.pane) + (item.source ? ` · ${item.source}` : "");
                return (
                  <button
                    key={item.id}
                    id={`settings-search-result-${item.id}`}
                    type="button"
                    role="option"
                    aria-label={`${item.title}, ${caption}`}
                    aria-selected={active}
                    tabIndex={-1}
                    onMouseMove={() => setHighlighted(item.id)}
                    onClick={() => openResult(item)}
                    {...PLACE}
                    className={cn(
                      ROW,
                      "h-auto min-h-11 items-start py-1.5 [&>svg]:mt-0.5",
                      active
                        ? "bg-sidebar-row-hover text-sidebar-foreground [&>svg]:text-sidebar-foreground"
                        : ROW_IDLE,
                    )}
                  >
                    <PaneGlyph pane={item.pane} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.title}</span>
                      <span className="block truncate text-xs text-sidebar-muted-foreground">
                        {caption}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p
              role="status"
              className="px-(--sidebar-row-content-inset) py-6 text-center text-xs text-sidebar-muted-foreground"
            >
              No settings found
            </p>
          )
        ) : (
          <>
            {APP_PANES.map((pane) => paneButton(pane))}
            <div className="mt-4 flex h-7 items-center px-(--sidebar-row-content-inset) text-xs font-medium text-sidebar-muted-foreground">
              Modules
            </div>
            {paneButton("modules")}
            {builtIn.map(moduleButton)}
            {grouped ? (
              <>
                <button
                  type="button"
                  className={cn(ROW, ROW_IDLE)}
                  aria-expanded={expanded}
                  aria-controls={expanded ? "installed-module-pages" : undefined}
                  onClick={() => setExpanded(!expanded)}
                >
                  <ChevronDownIcon className={expanded ? "rotate-180" : undefined} />
                  <span className="truncate">Installed modules ({installed.length})</span>
                </button>
                {expanded ? (
                  <div className="flex flex-col gap-0.5" id="installed-module-pages">
                    {installed.map(moduleButton)}
                  </div>
                ) : (
                  installed.filter((module) => module.settingsPane === selected).map(moduleButton)
                )}
              </>
            ) : (
              installed.map(moduleButton)
            )}
          </>
        )}
      </ScrollArea>
      <div className="flex shrink-0 flex-col gap-0.5 px-(--sidebar-content-inset) pt-1 pb-(--sidebar-content-inset)">
        {features.defaultMailApp ? <DefaultMailRow /> : null}
        <div className="flex items-center gap-1">
          <button type="button" onClick={onBack} className={cn(ROW, ROW_IDLE, "min-w-0 flex-1")}>
            <ArrowLeftIcon />
            <span className="truncate">Back</span>
          </button>
          <HelpMenu />
        </div>
      </div>
    </>
  );
}

function HelpMenu() {
  return (
    <DropdownMenu>
      <HintTooltip label="Help">
        <DropdownMenuTrigger render={<IconButton label="Help" />}>
          <CircleHelpIcon className="size-4" />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent side="top">
        <DropdownMenuItem icon={<MessageSquareIcon />} onClick={requestProblemReport}>
          Send feedback
        </DropdownMenuItem>
        <DropdownMenuItem icon={<ScrollTextIcon />} onClick={() => openLink(changelogUrl())}>
          Changelog
          <ArrowUpRightIcon className="ms-1 inline size-3.5 align-[-2px]" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DefaultMailRow() {
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  const refresh = async () => {
    try {
      setIsDefault((await appApi.getDefaultMailStatus()).isDefault);
    } catch (err) {
      console.log("[SettingsNav:defaultMailStatus] failed", { error: String(err) });
    }
  };
  const refreshForEffect = useLatest(refresh);
  useEffect(() => {
    void refreshForEffect.current();
  }, [refreshForEffect]);
  if (isDefault !== false) return null;
  return (
    <HintTooltip label="Use Otter for email links">
      <button
        type="button"
        onClick={async () => {
          console.log("[SettingsNav:setDefaultMailApp]");
          try {
            await appApi.setDefaultMailApp();
          } catch (err) {
            console.log("[SettingsNav:setDefaultMailApp] failed", { error: String(err) });
          }
          void refresh();
        }}
        className={cn(ROW, ROW_IDLE)}
      >
        <MailCheckIcon />
        <span className="truncate">Set as default mail app</span>
      </button>
    </HintTooltip>
  );
}
