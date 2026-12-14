import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Undo2Icon } from "lucide-react";
import { IconButton } from "./button";
import { ScrollArea } from "./scroll-area";
import { cn } from "../lib/utils";
import { HintTooltip } from "./tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";

interface SettingsSearchTargetContextValue {
  readonly targetId: string | null;
  readonly onTargetHandled: () => void;
}

const noop = () => undefined;
const SettingsSearchTargetContext = createContext<SettingsSearchTargetContextValue>({
  targetId: null,
  onTargetHandled: noop,
});

export function SettingsSearchTargetProvider({
  targetId,
  onTargetHandled,
  children,
}: {
  targetId: string | null;
  onTargetHandled: () => void;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ targetId, onTargetHandled }), [onTargetHandled, targetId]);
  return <SettingsSearchTargetContext value={value}>{children}</SettingsSearchTargetContext>;
}

function scrollAndFocusSettingsTarget(target: HTMLElement): void {
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({
    behavior: prefersReducedMotion ? "auto" : "smooth",
    block: target.offsetHeight > window.innerHeight / 2 ? "start" : "center",
  });
  target.focus({ preventScroll: true });
  target.classList.remove("settings-search-target-pulse");
  if (prefersReducedMotion) return;
  void target.offsetWidth;
  target.classList.add("settings-search-target-pulse");
  // The class also suppresses the focus outline (the pulse is the destination
  // indicator), so drop it once the element is no longer the destination.
  target.addEventListener("blur", () => target.classList.remove("settings-search-target-pulse"), {
    once: true,
  });
}

export function useSettingsSearchTarget<T extends HTMLElement>(id: string | undefined) {
  const { targetId, onTargetHandled } = useContext(SettingsSearchTargetContext);
  const isSearchTarget = id !== undefined && id === targetId;
  return useCallback(
    (target: T | null) => {
      if (target && isSearchTarget) {
        scrollAndFocusSettingsTarget(target);
        onTargetHandled();
      }
    },
    [isSearchTarget, onTargetHandled],
  );
}

export function SettingsSearchTarget({ children, ...props }: ComponentProps<"div">) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(props.id);
  return (
    <div {...props} ref={targetRef} tabIndex={props.id ? -1 : props.tabIndex}>
      {children}
    </div>
  );
}

export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & { variant?: "grouped" | "plain"; divided?: boolean }) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(props.id);
  return (
    <div
      {...props}
      ref={targetRef}
      tabIndex={props.id ? -1 : props.tabIndex}
      data-slot={variant === "grouped" ? "settings-group" : undefined}
      className={cn(
        "relative overflow-visible text-foreground",
        variant === "grouped" ? "rounded-2xl border border-border/60 bg-card" : "space-y-1",
        variant === "grouped" && divided && "[&>*+*]:border-t [&>*+*]:border-border/40",
        variant === "grouped" &&
          "[&>*:first-child]:rounded-t-[calc(var(--radius-2xl)-1px)] [&>*:last-child]:rounded-b-[calc(var(--radius-2xl)-1px)]",
        className,
      )}
    />
  );
}

export function SettingsSectionHeader({
  title,
  description,
  icon,
  action,
  muted,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  muted?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-7 flex-wrap items-center justify-between gap-workspace px-[17px]",
        muted ? "mb-1" : "mb-3",
      )}
    >
      <div className="min-w-0">
        <h2
          data-slot="settings-section-title"
          className={cn(
            "flex items-center gap-2 text-sm",
            muted ? "text-muted-foreground" : "font-medium text-foreground",
          )}
        >
          {icon}
          {title}
        </h2>
        {description ? (
          <p className="mt-0.5 text-body leading-[18px] text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {action ? (
        <div className="flex flex-wrap items-center gap-workspace [&>[data-slot=button]]:rounded-pill">
          {action}
        </div>
      ) : null}
    </div>
  );
}

export function SettingsSection({
  title,
  description,
  icon,
  headerAction,
  variant = "grouped",
  children,
  className,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  headerAction?: ReactNode;
  variant?: "grouped" | "plain";
  children: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLElement>(props.id);
  return (
    <section
      {...props}
      ref={targetRef}
      tabIndex={props.id ? -1 : props.tabIndex}
      className={className}
    >
      <SettingsSectionHeader
        title={title}
        description={description}
        icon={icon}
        action={headerAction}
      />
      {variant === "grouped" ? <SettingsGroup>{children}</SettingsGroup> : children}
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  status,
  control,
  resetAction,
  children,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  control?: ReactNode;
  resetAction?: ReactNode;
  children?: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(props.id);
  return (
    <div
      {...props}
      ref={targetRef}
      tabIndex={props.id ? -1 : props.tabIndex}
      data-slot="settings-row"
      className={cn("@container/settings-row px-4", children ? "pt-2.5 pb-1" : "py-2.5", className)}
    >
      <div className="flex min-h-9 flex-col gap-workspace @min-[30rem]/settings-row:flex-row @min-[30rem]/settings-row:items-center @min-[30rem]/settings-row:gap-8">
        <div className="min-w-0 flex-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <h3 className="text-sm font-normal text-foreground">{title}</h3>
            {resetAction ? (
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                {resetAction}
              </span>
            ) : null}
          </div>
          {description ? (
            <p className="mt-0.5 max-w-[30rem] text-body leading-[18px] text-muted-foreground">
              {description}
            </p>
          ) : null}
          {status ? <div className="mt-1 text-xs text-muted-foreground">{status}</div> : null}
        </div>
        {control ? (
          <div
            data-slot="settings-row-control"
            className="flex min-w-0 shrink-0 items-center gap-workspace [&>[data-slot=button]]:rounded-pill @min-[30rem]/settings-row:justify-end"
          >
            {control}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function SettingsSelect({
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  className,
  disabled,
}: {
  value: string | undefined;
  onValueChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      items={options}
      value={value ?? ""}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
      disabled={disabled}
    >
      <SelectTrigger variant="pill" aria-label={ariaLabel} className={className}>
        <SelectValue placeholder={placeholder ?? "Loading…"} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SettingsResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <HintTooltip label="Reset to default">
      <IconButton
        label={`Reset ${label} to default`}
        size="icon-xs"
        className="size-5 rounded-md"
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        <Undo2Icon className="size-3" />
      </IconButton>
    </HintTooltip>
  );
}

export function SettingsPageContainer({
  title,
  description,
  action,
  searchId,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  searchId?: string;
}) {
  const headerRef = useSettingsSearchTarget<HTMLElement>(searchId);
  return (
    <ScrollArea className="flex-1" viewportClassName="scroll-edges" data-settings-page-scroll="">
      <div
        {...props}
        className={cn("mx-auto w-full max-w-[47rem] space-y-10 px-6 pb-20 pt-14", className)}
      >
        {title ? (
          <header
            id={searchId}
            ref={headerRef}
            tabIndex={searchId ? -1 : undefined}
            className="flex flex-wrap items-end justify-between gap-workspace px-[17px] outline-none"
          >
            <div className={cn("min-w-0", description && "flex-[1_1_22rem]")}>
              <h1
                data-slot="settings-page-title"
                className="text-2xl font-medium leading-8 tracking-[-0.01em] text-foreground"
              >
                {title}
              </h1>
              {description ? (
                <p
                  data-slot="settings-page-description"
                  className="mt-1.5 text-sm text-muted-foreground"
                >
                  {description}
                </p>
              ) : null}
            </div>
            {action ? (
              <div className="flex flex-wrap items-center gap-workspace [&>[data-slot=button]]:rounded-pill">
                {action}
              </div>
            ) : null}
          </header>
        ) : null}
        {children}
      </div>
    </ScrollArea>
  );
}
