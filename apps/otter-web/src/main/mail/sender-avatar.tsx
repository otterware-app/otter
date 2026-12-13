import { useQuery } from "@tanstack/react-query";
import { mailApi } from "@otter/client/mail/api";

function hueFor(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return ((h % 360) + 360) % 360;
}

export function SenderAvatar({
  name,
  email,
  accountId,
  size = "md",
  className,
}: {
  name?: string;
  email: string;
  accountId?: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const normalizedEmail = email.trim().toLowerCase();
  const photoQuery = useQuery({
    queryKey: ["gmail:senderAvatar", accountId, normalizedEmail],
    queryFn: () => mailApi.getSenderAvatar(accountId!, normalizedEmail),
    enabled: !!accountId && normalizedEmail.includes("@"),
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
    retry: false,
  });
  const photo = photoQuery.data?.dataUrl ?? null;

  const sizeClasses = {
    xs: "size-4 text-3xs rounded-sm",
    sm: "size-6 text-2xs rounded-md",
    md: "size-9 text-sm rounded-lg",
  }[size];

  if (photo) {
    // Transparent logos need a white backing, but painting it under the whole
    // tile leaves a white fringe where the rounded corners antialias. Inset it
    // 1px so the edge blends into the surface instead.
    return (
      <span
        className={[
          "relative shrink-0 select-none overflow-hidden",
          sizeClasses,
          className ?? "",
        ].join(" ")}
        aria-hidden
      >
        <span className="absolute inset-px rounded-[inherit] bg-white" />
        <img
          src={photo}
          alt=""
          draggable={false}
          className="relative block size-full rounded-[inherit] object-cover"
        />
      </span>
    );
  }

  const source = (name ?? "").trim() || email;
  const initial = (source[0] ?? "?").toUpperCase();
  const hue = hueFor(normalizedEmail);
  return (
    <span
      className={[
        "shrink-0 flex items-center justify-center font-medium select-none",
        sizeClasses,
        className ?? "",
      ].join(" ")}
      style={{ backgroundColor: `hsl(${hue} 48% 52%)`, color: "#fff" }}
      aria-hidden
    >
      {initial}
    </span>
  );
}
