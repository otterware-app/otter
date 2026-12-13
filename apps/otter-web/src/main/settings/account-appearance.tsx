import {
  ACCOUNT_COLOR_PALETTE,
  getAccountColor,
  getAccountDisplayName,
  getAccountPicture,
} from "@otter/client/account-style";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { Avatar, AvatarFallback, AvatarImage } from "@otter/ui/components/avatar";
import { IconButton } from "@otter/ui/components/button";
import { keyboardOnlyFocus } from "@otter/ui/components/dropdown-menu";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

export function AccountAvatar({
  account,
  size = "md",
}: {
  account: MailAccount;
  size?: "md" | "lg";
}) {
  const displayName = getAccountDisplayName(account);
  const picture = getAccountPicture(account);
  return (
    <span className="relative shrink-0">
      <Avatar size={size}>
        {picture ? (
          <AvatarImage src={picture} alt={displayName} referrerPolicy="no-referrer" />
        ) : null}
        <AvatarFallback
          className="font-bold text-white"
          style={{ background: getAccountColor(account) }}
        >
          {(displayName[0] ?? "?").toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span
        aria-hidden
        className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card"
        style={{ backgroundColor: getAccountColor(account) }}
      />
    </span>
  );
}

export function MailboxColorPicker({
  color,
  label,
  onPick,
}: {
  color: string;
  label: string;
  onPick: (color: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HintTooltip label="Color">
        <PopoverTrigger render={<IconButton label={label} />}>
          <span
            className="size-3.5 rounded-full ring-1 ring-inset ring-black/10"
            style={{ backgroundColor: color }}
          />
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        align="end"
        sideOffset={6}
        padding="none"
        finalFocus={keyboardOnlyFocus}
        className="rounded-xl before:rounded-[calc(var(--radius-xl)-1px)]"
      >
        <div className="grid grid-cols-5 gap-1.5 p-2.5">
          {ACCOUNT_COLOR_PALETTE.map((swatch) => {
            const picked = swatch.toLowerCase() === color.toLowerCase();
            return (
              <button
                key={swatch}
                type="button"
                aria-label={`Use ${swatch}`}
                onClick={() => {
                  onPick(swatch);
                  setOpen(false);
                }}
                className="flex size-6 cursor-pointer items-center justify-center rounded-full outline-none ring-offset-2 ring-offset-popover transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-focus-ring"
                style={{ backgroundColor: swatch }}
              >
                {picked ? <CheckIcon className="size-3.5 text-white" strokeWidth={3} /> : null}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** An account without mail has no mail sync to report: only whether it's signed in. */
export function SignInState({ account }: { account: MailAccount }) {
  return <span className="shrink-0">{account.signedOut ? "Signed out" : "Signed in"}</span>;
}
