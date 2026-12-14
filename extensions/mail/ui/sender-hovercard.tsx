import { useState, type ReactNode } from "react";
import { Popover, PopoverTrigger, PopoverPopup } from "@otter/ui/components/popover";
import { toast } from "@otter/ui/components/toast";
import { CopyIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { SenderAvatar } from "./sender-avatar";

export function SenderHoverCard({
  name,
  email,
  accountId,
  onCompose,
  onSearch,
  onAsk,
  details,
  children,
}: {
  name: string;
  email: string;
  accountId: string;
  onCompose?: (email: string) => void;
  onSearch?: (email: string) => void;
  onAsk?: (email: string, name: string) => void;
  details?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);
  const displayName = name || email;

  const copyEmail = () => {
    void navigator.clipboard?.writeText(email).then(
      () => toast.success("Email copied"),
      () => toast.error("Couldn't copy"),
    );
    setOpen(null);
  };

  return (
    <Popover
      open={open !== null}
      onOpenChange={(next, event) => {
        if (open === "hover" && event.reason === "trigger-press") {
          setOpen("pinned");
        } else {
          setOpen(next ? (event.reason === "trigger-hover" ? "hover" : "pinned") : null);
        }
      }}
    >
      <PopoverTrigger
        openOnHover={open !== "pinned"}
        closeDelay={150}
        aria-label={
          details ? `Message details for ${displayName}` : `Contact details for ${displayName}`
        }
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-md align-bottom text-left outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        aria-label={details ? "Message details" : "Contact details"}
        align="start"
        width="md"
        padding="compact"
      >
        <div className="flex items-center gap-2.5">
          <SenderAvatar name={name} email={email} accountId={accountId} />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-foreground">{displayName}</div>
            <div className="truncate text-body text-muted-foreground">{email}</div>
          </div>
        </div>
        {details}
        <div className="-mx-1 mt-3 flex flex-col gap-0.5">
          {onCompose ? (
            <SenderAction
              icon={<SquarePenIcon className="size-4" />}
              label="New message"
              onClick={() => {
                onCompose(email);
                setOpen(null);
              }}
            />
          ) : null}
          {onSearch ? (
            <SenderAction
              icon={<SearchIcon className="size-4" />}
              label="Find emails"
              onClick={() => {
                onSearch(email);
                setOpen(null);
              }}
            />
          ) : null}
          {onAsk ? (
            <SenderAction
              icon={<AgentIcon className="size-4" />}
              label="Ask the agent about them"
              onClick={() => {
                onAsk(email, displayName);
                setOpen(null);
              }}
            />
          ) : null}
          <SenderAction
            icon={<CopyIcon className="size-4" />}
            label="Copy address"
            onClick={copyEmail}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function SenderAction({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-body text-foreground hover:bg-primary/15 margin:hover:bg-accent-surface"
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      {label}
    </button>
  );
}
