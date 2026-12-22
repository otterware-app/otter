import {
  setSidebarLayout,
  useSidebarLayout,
  type MailboxesShown,
} from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { MoveHorizontalIcon } from "lucide-react";
import {
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { cn } from "@otter/ui/lib/utils";
import {
  DEFAULT_MAIL_LAYOUT,
  FULL_WIDTH_ROWS,
  GROUP_MESSAGES_BY_DAY,
  MAIL_LAYOUTS,
  setInterfaceToggle,
  setMailLayout,
  setUnreadStyle,
  useInterfaceToggle,
  useMailLayout,
  useUnreadStyle,
  type MailLayout,
} from "@otter/otter-web/extension-kit/theme/interface-settings";
import { DEFAULT_UNREAD_STYLE, UNREAD_STYLES, type UnreadStyle } from "../../client/unread-style";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

const ROW_STYLES = { cards: "Cards", full: "Full width" } as const;

const options = (entries: Record<string, string | { label: string }>) =>
  Object.entries(entries).map(([value, entry]) => ({
    value,
    label: typeof entry === "string" ? entry : entry.label,
  }));

/** The mail layout and the message list's looks, over one preview of the mail as they draw it. */
export function MessageListSettings() {
  const layout = useMailLayout();
  const fullWidthRows = useInterfaceToggle(FULL_WIDTH_ROWS);
  const unreadStyle = useUnreadStyle();
  const groupByDay = useInterfaceToggle(GROUP_MESSAGES_BY_DAY);
  return (
    <SettingsSection title="Mail" description="The preview shows your mail as you set it here.">
      <div className="p-3">
        <MailPreview
          layout={layout}
          fullWidth={fullWidthRows}
          unread={unreadStyle}
          groupByDay={groupByDay}
        />
      </div>
      <SettingsRow
        {...searchableSetting("mail-layout")}
        description={MAIL_LAYOUTS[layout].description}
        resetAction={
          layout !== DEFAULT_MAIL_LAYOUT ? (
            <SettingsResetButton
              label="mail layout"
              onClick={() => setMailLayout(DEFAULT_MAIL_LAYOUT)}
            />
          ) : null
        }
        control={
          <SettingsSelect
            ariaLabel="Mail layout"
            value={layout}
            onValueChange={(value) => setMailLayout(value as MailLayout)}
            options={options(MAIL_LAYOUTS)}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("full-width-rows")}
        description="Each message on its own card, or edge to edge with a line between."
        resetAction={
          fullWidthRows !== FULL_WIDTH_ROWS.defaultValue ? (
            <SettingsResetButton
              label="message rows"
              onClick={() => setInterfaceToggle(FULL_WIDTH_ROWS, FULL_WIDTH_ROWS.defaultValue)}
            />
          ) : null
        }
        control={
          <SettingsSelect
            ariaLabel="Message rows"
            value={fullWidthRows ? "full" : "cards"}
            onValueChange={(value) => setInterfaceToggle(FULL_WIDTH_ROWS, value === "full")}
            options={options(ROW_STYLES)}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("unread-style")}
        description={UNREAD_STYLES[unreadStyle].description}
        resetAction={
          unreadStyle !== DEFAULT_UNREAD_STYLE ? (
            <SettingsResetButton
              label="unread mail"
              onClick={() => setUnreadStyle(DEFAULT_UNREAD_STYLE)}
            />
          ) : null
        }
        control={
          <SettingsSelect
            ariaLabel="Unread mail"
            value={unreadStyle}
            onValueChange={(value) => setUnreadStyle(value as UnreadStyle)}
            options={options(UNREAD_STYLES)}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("group-messages-by-day")}
        description="Separate messages by day. Click a day heading to collapse or expand it."
        resetAction={
          groupByDay !== GROUP_MESSAGES_BY_DAY.defaultValue ? (
            <SettingsResetButton
              label="group messages by day"
              onClick={() =>
                setInterfaceToggle(GROUP_MESSAGES_BY_DAY, GROUP_MESSAGES_BY_DAY.defaultValue)
              }
            />
          ) : null
        }
        control={
          <Switch
            aria-label="Group messages by day"
            checked={groupByDay}
            onCheckedChange={(value) => setInterfaceToggle(GROUP_MESSAGES_BY_DAY, value)}
          />
        }
      />
      <SidebarMailboxesRow />
    </SettingsSection>
  );
}

/** Two days of mail, unread and read; the second row is open beside the list. */
const DAYS = [
  {
    id: "today",
    rows: [
      { id: "a", unread: true },
      { id: "b", unread: false, open: true },
    ],
  },
  {
    id: "yesterday",
    rows: [
      { id: "d", unread: false },
      { id: "e", unread: true },
      { id: "f", unread: false },
    ],
  },
];

function MailPreview({
  layout,
  fullWidth,
  unread: style,
  groupByDay,
}: {
  layout: MailLayout;
  fullWidth: boolean;
  unread: UnreadStyle;
  groupByDay: boolean;
}) {
  const split = layout !== "full";
  return (
    <div
      aria-hidden="true"
      className="relative flex h-60 w-full overflow-hidden rounded-lg border border-border/60 bg-canvas"
    >
      <div className="flex w-[18%] shrink-0 flex-col gap-2.5 border-r border-border/70 bg-sidebar-surface p-3 pt-5">
        <span className="h-3 rounded-sm bg-row-highlight" />
        <span className="h-1.5 w-4/5 rounded-full bg-muted-foreground/25" />
        <span className="h-1.5 w-3/5 rounded-full bg-muted-foreground/25" />
        <span className="h-1.5 w-4/5 rounded-full bg-muted-foreground/25" />
        <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground/25" />
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-col overflow-hidden",
          split ? "w-[40%] shrink-0 border-r border-border/70" : "flex-1",
        )}
      >
        <div className="flex h-8 shrink-0 items-center border-b border-border/60 px-3">
          <span className="h-1.5 w-12 rounded-full bg-muted-foreground/40" />
        </div>
        <div
          data-full-width-rows={fullWidth || undefined}
          className={cn(
            "message-list-preview-rows flex flex-col",
            !fullWidth && "gap-workspace p-(--workspace-gap)",
          )}
        >
          {DAYS.map((day) => (
            <div key={day.id} className={cn("flex flex-col", !fullWidth && "gap-workspace")}>
              {groupByDay ? (
                <div className="flex h-6 shrink-0 items-center gap-workspace px-(--workspace-gap)">
                  <span className="h-1 w-1.5 rounded-full bg-muted-foreground/40" />
                  <span className="h-1.5 w-8 rounded-full bg-muted-foreground/40" />
                </div>
              ) : null}
              {day.rows.map((row) => (
                <PreviewRow
                  key={row.id}
                  unread={row.unread}
                  open={split && row.open === true}
                  oneLine={!split}
                  fullWidth={fullWidth}
                  style={style}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      {split ? (
        <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-4 pt-6">
          <span className="h-2 w-4/5 rounded-full bg-foreground/50" />
          <span className="mt-2 h-1.5 w-2/5 rounded-full bg-muted-foreground/30" />
          <span className="h-1.5 w-full rounded-full bg-muted-foreground/20" />
          <span className="h-1.5 w-4/5 rounded-full bg-muted-foreground/20" />
          <span className="h-1.5 w-full rounded-full bg-muted-foreground/20" />
          <span className="h-1.5 w-3/5 rounded-full bg-muted-foreground/20" />
        </div>
      ) : null}
      {layout === "auto" ? (
        <span className="absolute right-2 bottom-2 flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm margin:shadow-none">
          <MoveHorizontalIcon className="size-3.5" />
        </span>
      ) : null}
    </div>
  );
}

const BLUE = "h-1.5 bg-primary/80";
const INK = "h-1.5 bg-foreground/55";
const hasBlueTime = (style: UnreadStyle) => style === "dot" || style === "color";

function previewInk(style: UnreadStyle, unread: boolean) {
  if (unread)
    return {
      sender: "h-1.5 bg-foreground/70",
      subject: style === "color" ? BLUE : INK,
      time: hasBlueTime(style) ? BLUE : INK,
    };
  const time = "h-1 bg-muted-foreground/30";
  return style === "color" || style === "shade"
    ? { sender: "h-1 bg-foreground/35", subject: "h-1 bg-foreground/30", time }
    : { sender: "h-1 bg-muted-foreground/35", subject: "h-1 bg-muted-foreground/30", time };
}

function previewSurface(style: UnreadStyle, unread: boolean, open: boolean) {
  if (open) return "bg-row-highlight inset-ring inset-ring-overlay-edge";
  return !unread && style === "shade" ? "bg-accent-surface" : undefined;
}

function PreviewRow({
  unread,
  open,
  oneLine,
  fullWidth,
  style,
}: {
  unread: boolean;
  open: boolean;
  oneLine: boolean;
  fullWidth: boolean;
  style: UnreadStyle;
}) {
  const ink = previewInk(style, unread);
  const time = <span className={cn("w-4 shrink-0 rounded-full", ink.time)} />;
  return (
    <div
      className={cn(
        "relative flex shrink-0 gap-workspace py-(--message-row-inset) pr-(--message-row-end) pl-5",
        oneLine ? "items-center" : "flex-col",
        fullWidth ? "border-b border-border/60" : "rounded-md",
        previewSurface(style, unread, open),
      )}
    >
      {unread && !open && hasBlueTime(style) ? (
        <span className="absolute top-(--message-row-inset) left-2 size-1.5 rounded-full bg-primary" />
      ) : null}
      {unread && style === "bar" ? (
        <span className="absolute inset-y-(--message-row-inset) left-1.5 w-[3px] rounded-full bg-primary" />
      ) : null}
      <div className={cn("flex items-center gap-workspace", oneLine ? "w-1/5" : "w-full")}>
        <span className={cn("rounded-full", oneLine ? "w-full" : "w-2/5", ink.sender)} />
        {oneLine ? null : (
          <>
            <span className="flex-1" />
            {time}
          </>
        )}
      </div>
      <span className={cn("rounded-full", oneLine ? "flex-1" : "w-4/5", ink.subject)} />
      {oneLine ? time : null}
    </div>
  );
}

const MAILBOXES_SHOWN: { value: MailboxesShown; label: string }[] = [
  { value: "one", label: "One at a time" },
  { value: "all", label: "All together" },
];

function SidebarMailboxesRow() {
  const layout = useSidebarLayout();
  const setMailboxes = (mailboxes: MailboxesShown) => setSidebarLayout({ ...layout, mailboxes });
  return (
    <SettingsRow
      {...searchableSetting("sidebar-mailboxes")}
      description="With two or more: one at a time, with a menu to switch, or all together, each with its folders."
      control={
        <SettingsSelect
          ariaLabel="Mailboxes in the sidebar"
          value={layout.mailboxes}
          onValueChange={(value) => setMailboxes(value as MailboxesShown)}
          options={MAILBOXES_SHOWN}
        />
      }
      resetAction={
        layout.mailboxes !== "one" ? (
          <SettingsResetButton
            label="mailboxes in the sidebar"
            onClick={() => setMailboxes("one")}
          />
        ) : null
      }
    />
  );
}
