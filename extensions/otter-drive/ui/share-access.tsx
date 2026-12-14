import type { ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, GlobeIcon, LockIcon, UsersIcon } from "lucide-react";
import {
  ROLE_LABEL,
  SHARE_ROLES,
  linkDescription,
  personAccess,
} from "@otter/shared/drive-sharing";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import type { AccessEntry, DrivePerson, ShareRole, Sharing } from "../shared/api";
import { Avatar } from "./drive-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";

export function ShareAccess({
  data,
  error,
  userId,
  busy,
  onPersonChange,
  onLinkChange,
}: {
  data: Sharing | undefined;
  error: string | null;
  userId: string | undefined;
  busy: boolean;
  onPersonChange: (entry: AccessEntry, role: ShareRole | null) => void;
  onLinkChange: (role: ShareRole | null) => void;
}) {
  const isDrive = data?.resource.folderKind === "shared";
  const isMyDrive = data?.resource.folderKind === "personal";
  return (
    <>
      <section aria-label="People with access">
        <h3 className="mb-1.5 text-sm font-medium text-foreground">
          {isDrive ? "Members" : "People with access"}
        </h3>
        {error ? (
          <p className="py-3 text-sm text-destructive-foreground">{error}</p>
        ) : !data ? (
          <div className="flex flex-col gap-3 py-1.5" aria-hidden>
            {[0, 1].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="size-8 animate-pulse rounded-full bg-muted" />
                <div className="h-3 w-40 animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        ) : (
          <ul className="-mx-2 flex flex-col">
            <PersonRow
              person={data.owner}
              you={data.owner.userId === userId}
              trailing={<span className="pe-2 text-body text-muted-foreground">Owner</span>}
            />
            {!isDrive && data.drive.kind === "shared" ? (
              <li className="flex items-center gap-3 rounded-lg px-2 py-1.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <UsersIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-foreground">
                    Members of {data.drive.name}
                  </div>
                  <div className="truncate text-body text-muted-foreground">
                    {data.drive.memberCount} {data.drive.memberCount === 1 ? "person" : "people"}
                  </div>
                </div>
                <span className="pe-2 text-body text-muted-foreground">Shared drive</span>
              </li>
            ) : null}
            {data.people.map((entry) => {
              const { self, canRemove, canChangeRole } = personAccess(data, entry, userId);
              return (
                <PersonRow
                  key={entry.id}
                  person={entry}
                  you={self}
                  note={
                    entry.inheritedFrom
                      ? `Access from “${entry.inheritedFrom.name}”`
                      : entry.viaLink
                        ? "Opened the link"
                        : entry.userId
                          ? null
                          : "Hasn't signed in yet"
                  }
                  trailing={
                    canRemove ? (
                      <RoleMenu
                        value={entry.role}
                        disabled={busy}
                        roles={canChangeRole ? SHARE_ROLES : []}
                        removeLabel={self ? "Remove my access" : "Remove access"}
                        onChange={(next) => onPersonChange(entry, next)}
                        ghost
                      />
                    ) : (
                      <span className="pe-2 text-body text-muted-foreground">
                        {ROLE_LABEL[entry.role]}
                      </span>
                    )
                  }
                />
              );
            })}
          </ul>
        )}
      </section>

      {data && !isDrive && !isMyDrive ? (
        <section aria-label="General access">
          <h3 className="mb-1.5 text-sm font-medium text-foreground">General access</h3>
          <GeneralAccess sharing={data} busy={busy} onChange={onLinkChange} />
        </section>
      ) : null}
    </>
  );
}

function PersonRow({
  person,
  you,
  note,
  trailing,
}: {
  person: DrivePerson;
  you: boolean;
  note?: string | null;
  trailing: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 rounded-lg px-2 py-1.5">
      <Avatar person={person} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-foreground">
          {person.name || person.email}
          {you ? <span className="text-muted-foreground"> (you)</span> : null}
        </div>
        <div className="truncate text-body text-muted-foreground">
          {person.name ? person.email : null}
          {person.name && note ? " · " : null}
          {note}
        </div>
      </div>
      {trailing}
    </li>
  );
}

export function RoleMenu({
  value,
  onChange,
  disabled,
  ghost = false,
  roles = SHARE_ROLES,
  removeLabel,
}: {
  value: ShareRole;
  /** null removes. */
  onChange: (role: ShareRole | null) => void;
  disabled?: boolean;
  ghost?: boolean;
  roles?: ShareRole[];
  removeLabel?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            variant={ghost ? "ghost" : "outline"}
            size="sm"
            className="h-8 gap-1 rounded-pill px-2.5 data-popup-open:control-pressed"
          />
        }
      >
        {ROLE_LABEL[value]}
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {roles.map((role) => (
          <DropdownMenuItem
            key={role}
            icon={role === value ? <CheckIcon /> : <span className="size-4" />}
            onClick={() => onChange(role)}
            className="h-auto py-1.5"
          >
            <span className="block">{ROLE_LABEL[role]}</span>
            <span className="block text-xs text-muted-foreground">
              {role === "viewer"
                ? "Opens and downloads"
                : "Also edits, uploads versions and shares"}
            </span>
          </DropdownMenuItem>
        ))}
        {removeLabel ? (
          <>
            {roles.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              variant="destructive"
              icon={<span className="size-4" />}
              onClick={() => onChange(null)}
            >
              {removeLabel}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function GeneralAccess({
  sharing,
  busy,
  onChange,
}: {
  sharing: Sharing;
  busy: boolean;
  onChange: (role: ShareRole | null) => void;
}) {
  const link = sharing.link;
  const label = link ? "Anyone with the link" : "Restricted";
  return (
    <div className="flex flex-col gap-2">
      <div className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full",
            link ? "bg-success/12 text-success-foreground" : "bg-muted text-muted-foreground",
          )}
        >
          {link ? <GlobeIcon className="size-4" /> : <LockIcon className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          {sharing.canShare ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={busy}
                className="-ms-1.5 flex h-6 items-center gap-1 rounded-md px-1.5 text-sm font-medium text-foreground outline-none hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring data-popup-open:control-pressed"
              >
                {label}
                <ChevronDownIcon className="size-3.5 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-64">
                <DropdownMenuItem
                  icon={<LockIcon />}
                  onClick={() => link && onChange(null)}
                  className="h-auto py-1.5"
                >
                  <span className="block">Restricted</span>
                  <span className="block text-xs text-muted-foreground">
                    Only people with access can open it
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<GlobeIcon />}
                  onClick={() => !link && onChange("viewer")}
                  className="h-auto py-1.5"
                >
                  <span className="block">Anyone with the link</span>
                  <span className="block text-xs text-muted-foreground">
                    Anyone with the link can view it, no sign-in needed
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <div className="text-sm font-medium text-foreground">{label}</div>
          )}
          <div className="text-body text-muted-foreground">{linkDescription(sharing)}</div>
        </div>
        {link ? (
          sharing.canShare ? (
            <RoleMenu
              value={link.role}
              disabled={busy}
              onChange={(next) => next && next !== link.role && onChange(next)}
              ghost
            />
          ) : (
            <span className="pe-2 text-body text-muted-foreground">{ROLE_LABEL[link.role]}</span>
          )
        ) : null}
      </div>
      {sharing.inheritedLink ? (
        <p className="flex items-center gap-1.5 text-body text-muted-foreground">
          <UsersIcon className="size-3.5 shrink-0" />
          Anyone with the link to “{sharing.inheritedLink.folderName}” can also{" "}
          {sharing.inheritedLink.role === "editor" ? "edit" : "view"} it.
        </p>
      ) : null}
    </div>
  );
}
