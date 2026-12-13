import { useState } from "react";
import { UsersIcon } from "lucide-react";
import { cn } from "@otter/ui/lib/utils";

import type { DriveFolder, DrivePerson } from "../shared/api";
import { DRIVE } from "./glyph";

const COLORS = ["#ff9500", "#34c759", "#00c7be", "#007aff", "#5856d6", "#af52de", "#ff2d55"];

function colorOf(id: string): string {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length]!;
}

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : words[0]!.slice(0, 2)
  ).toUpperCase();
}

export function DriveMark({
  folder,
  className,
}: {
  folder: Pick<DriveFolder, "id" | "name" | "kind">;
  className?: string;
}) {
  if (folder.kind === "personal")
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground text-background",
          className,
        )}
      >
        <svg viewBox="0 0 1024 1024" className="size-[62%]" aria-hidden>
          <path fill="currentColor" fillRule="evenodd" d={DRIVE} />
        </svg>
      </span>
    );
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-md text-4xs leading-none font-bold text-white select-none",
        className,
      )}
      style={{ background: colorOf(folder.id) }}
    >
      {initialsOf(folder.name)}
    </span>
  );
}

export function SharedMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground",
        className,
      )}
    >
      <UsersIcon className="size-3.5" />
    </span>
  );
}

export function Avatar({ person, className }: { person: DrivePerson; className?: string }) {
  const [failed, setFailed] = useState(false);
  const initial = (person.name || person.email).trim().charAt(0).toUpperCase();
  return person.image && !failed ? (
    <img
      src={person.image}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={cn("size-8 shrink-0 rounded-full object-cover", className)}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-foreground",
        className,
      )}
    >
      {initial}
    </span>
  );
}
