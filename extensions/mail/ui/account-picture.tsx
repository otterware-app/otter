import { Avatar, AvatarFallback } from "@otter/ui/components/avatar";
import {
  getAccountColor,
  getAccountDisplayName,
  getAccountPicture,
} from "@otter/client/account-style";
import { MailPhoto } from "./mail-photo";
import type { MailAccount } from "../client/types.ts";

export function AccountPicture({
  account,
  className,
}: {
  account: MailAccount;
  className?: string;
}) {
  const picture = getAccountPicture(account);
  return (
    <Avatar className={className} aria-hidden>
      <MailPhoto key={picture} src={picture}>
        <AvatarFallback
          className="font-bold leading-none text-white"
          style={{ background: getAccountColor(account) }}
        >
          {(getAccountDisplayName(account)[0] ?? "?").toUpperCase()}
        </AvatarFallback>
      </MailPhoto>
    </Avatar>
  );
}
