import { showHighlighted, usePickerCursor } from "@otter/otter-web/extension-kit/use-picker-cursor";
import { type KeyboardEvent, Fragment, useMemo, useRef, useState } from "react";
import { CheckIcon, SearchIcon, StarIcon } from "lucide-react";
import { modelKey, toggleFavorite, useModelPrefs } from "../../client/model-prefs.ts";
import { modelLabel, pickerModels } from "../../client/model-picker.ts";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { type ProviderModel, type ProviderSnapshot } from "../../client/api.ts";
import { COMPOSER_CONTROL, ComposerControlChevron, closeFocus } from "./picker-controls";

/** The model an agent runs (Claude's, Codex's, a Hermes server's), when it offers more than one. */
export function ModelPicker({
  provider,
  onPick,
  returnFocus,
  chevron = true,
  className,
}: {
  provider: ProviderSnapshot;
  onPick: (slug: string) => void;
  returnFocus?: () => void;
  chevron?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const { favorites, hidden } = useModelPrefs();
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchable = provider.models.length > 8;
  const model = provider.models.find((m) => m.slug === provider.model);
  const label = modelLabel(model?.name ?? provider.model ?? "Model");
  const key = (slug: string) => modelKey(provider.id, slug);
  const models = useMemo(
    () => pickerModels(provider, { favorites, hidden }, query),
    [provider, hidden, favorites, query],
  );
  const cursor = usePickerCursor(
    models.map((model) => model.slug),
    query.trim() ? null : provider.model,
  );
  const highlight = cursor.index;
  const openPicker = (next: boolean) => {
    if (next) {
      setQuery("");
      cursor.reset();
    }
    setOpen(next);
  };
  const pick = (m: ProviderModel | undefined) => {
    if (!m) return;
    onPick(m.slug);
    setOpen(false);
  };
  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      cursor.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(models[highlight]);
    }
  }
  const grouped = !query.trim();

  return (
    <Popover open={open} onOpenChange={openPicker}>
      <HintTooltip label={`${provider.name}'s model`}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`Model: ${label}`}
              data-chat-model-picker
              className={cn(COMPOSER_CONTROL, "min-w-0 max-w-44 shrink justify-between", className)}
            />
          }
        >
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {chevron ? <ComposerControlChevron /> : null}
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={6}
        padding="none"
        initialFocus={searchable ? searchRef : listRef}
        finalFocus={closeFocus(returnFocus)}
      >
        <div className="flex max-h-86.5 w-screen max-w-72 flex-col overflow-hidden">
          {searchable ? (
            <div className="min-w-0 shrink-0 border-b border-foreground/10 px-3 py-2">
              <div className="relative">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute left-0 top-1.5 size-4 shrink-0 text-muted-foreground"
                />
                <input
                  ref={searchRef}
                  role="combobox"
                  aria-expanded
                  aria-controls={cursor.id}
                  aria-activedescendant={cursor.activeId}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    cursor.reset();
                  }}
                  placeholder="Search models..."
                  spellCheck={false}
                  aria-label="Search models"
                  className="h-7 w-full bg-transparent ps-6 font-sans text-sm leading-7 text-foreground outline-none placeholder:text-muted-foreground"
                  onKeyDown={navigate}
                />
              </div>
            </div>
          ) : null}
          <div
            ref={listRef}
            id={cursor.id}
            tabIndex={searchable ? undefined : 0}
            aria-activedescendant={searchable ? undefined : cursor.activeId}
            onKeyDown={(event) => {
              if (event.target === event.currentTarget) navigate(event);
            }}
            role="listbox"
            aria-label="Models"
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-1.5"
          >
            {models.map((m, index) => {
              const favorite = favorites.includes(key(m.slug));
              const group = m.subProvider ?? null;
              return (
                <Fragment key={m.slug}>
                  {grouped && group && group !== (models[index - 1]?.subProvider ?? null) ? (
                    <div className="px-2 pb-1 pt-2 text-body text-muted-foreground first:pt-1">
                      {group}
                    </div>
                  ) : null}
                  <div
                    role="option"
                    ref={highlight === index ? showHighlighted : undefined}
                    id={cursor.optionId(index)}
                    aria-selected={m.slug === provider.model}
                    data-highlighted={index === highlight || undefined}
                    onMouseMove={() => cursor.hover(index)}
                    onClick={() => pick(m)}
                    className={cn(
                      "group relative flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm outline-none",
                      index === highlight && "bg-foreground/[0.06]",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {modelLabel(m.name)}
                    </span>
                    <button
                      type="button"
                      className={cn(
                        "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
                        !favorite && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                      )}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleFavorite(key(m.slug));
                      }}
                      aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
                      title={favorite ? "Remove from favorites" : "Add to favorites"}
                    >
                      <StarIcon
                        className={cn("size-3.5", favorite && "fill-current text-warning")}
                      />
                    </button>
                    <CheckIcon
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0 text-foreground",
                        m.slug !== provider.model && "invisible",
                      )}
                    />
                  </div>
                </Fragment>
              );
            })}
            {models.length === 0 ? (
              <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                No models found
              </div>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
