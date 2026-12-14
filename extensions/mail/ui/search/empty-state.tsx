import { useMemo, useState } from "react";
import { ClockIcon, MailIcon, PaperclipIcon, StarIcon, XIcon } from "lucide-react";
import type { MailAccount } from "../../client/types.ts";
import { forgetSearch, recentSearches, rememberSearch } from "../../client/gmail-query.ts";
import { SenderAvatar } from "../sender-avatar";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useMailSearchProfile } from "../../client/search-profile.ts";
import { messagesQuery } from "../../client/hooks.ts";
import { activeMailboxes } from "./filters";
import { frequentSenders } from "./people";
import { filterChip } from "@otter/ui/components/chip";

function RecentSearches({ owner, onPick }: { owner: string | null; onPick: (q: string) => void }) {
  const [recent, setRecent] = useState<string[]>(() => recentSearches(owner).slice(0, 6));
  if (!recent.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="pb-1 text-xs font-medium text-muted-foreground">Recent searches</span>
      {recent.map((q) => (
        <div
          key={q}
          className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-accent-surface"
        >
          <button
            type="button"
            onClick={() => onPick(q)}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-foreground">{q}</span>
          </button>
          <button
            type="button"
            aria-label={`Remove "${q}" from recent searches`}
            onClick={() => {
              forgetSearch(q, owner);
              setRecent(recentSearches(owner).slice(0, 6));
            }}
            className="shrink-0 rounded-sm p-0.5 text-faint-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

function People({
  accounts,
  primary,
  scopeKey,
  onPick,
}: {
  accounts: MailAccount[];
  primary: MailAccount;
  scopeKey: string;
  onPick: (q: string) => void;
}) {
  const inbox = useInfiniteQuery(messagesQuery(primary.id, "INBOX", undefined, scopeKey));
  const people = useMemo(
    () =>
      frequentSenders(
        primary.id,
        accounts,
        inbox.data?.pages.flatMap((page) => page.messages) ?? [],
      ),
    [inbox.data, accounts, primary.id],
  );
  if (!people.length) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="pb-1 text-xs font-medium text-muted-foreground">People</span>
      {people.map((p) => (
        <button
          key={p.email}
          type="button"
          onClick={() => onPick(`from:${p.email}`)}
          className="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent-surface"
        >
          <SenderAvatar accountId={primary.id} email={p.email} name={p.name} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-foreground">{p.name}</div>
            {p.name !== p.email ? (
              <div className="truncate text-xs text-muted-foreground">{p.email}</div>
            ) : null}
          </div>
        </button>
      ))}
    </div>
  );
}

export function SearchEmptyState({
  accounts,
  scope,
  onPickQuery,
}: {
  accounts: MailAccount[];
  scope: string[];
  onPickQuery: (q: string) => void;
}) {
  const profile = useMailSearchProfile();
  const { selected, stars: usesStars } = activeMailboxes(accounts, scope);
  const primary = selected[0];
  const pick = (q: string) => {
    rememberSearch(q, profile?.userId);
    onPickQuery(q);
  };
  const quickFilters = [
    { label: "Unread", token: "is:unread", icon: <MailIcon className="size-3.5" /> },
    {
      label: usesStars ? "Starred" : "Flagged",
      token: "is:starred",
      icon: <StarIcon className="size-3.5" />,
    },
    {
      label: "Attachments",
      token: "has:attachment",
      icon: <PaperclipIcon className="size-3.5" />,
    },
    { label: "Last 7 days", token: "newer_than:7d", icon: <ClockIcon className="size-3.5" /> },
  ];

  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted-foreground">Quick filters</span>
        <div className="flex flex-wrap gap-1.5">
          {quickFilters.map((f) => (
            <button
              key={f.token}
              type="button"
              onClick={() => pick(f.token)}
              className={filterChip(false)}
            >
              {f.icon}
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {profile?.userId !== undefined && (
        <RecentSearches key={profile.scopeKey} owner={profile.userId} onPick={pick} />
      )}
      {profile && primary && (
        <People primary={primary} accounts={accounts} scopeKey={profile.scopeKey} onPick={pick} />
      )}
    </div>
  );
}
