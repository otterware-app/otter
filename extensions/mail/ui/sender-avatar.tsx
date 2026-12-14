import { useQuery } from "@tanstack/react-query";
import { Avatar, AvatarFallback, AvatarImage } from "@otter/ui/components/avatar";
import { cn } from "@otter/ui/lib/utils";
import { mailApi } from "../client/api.ts";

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
  const photo = photoQuery.data;
  const source = (name ?? "").trim() || email;
  const hue = hueFor(normalizedEmail);
  return (
    <Avatar
      aria-hidden
      size={size === "md" ? "xl" : size === "sm" ? "md" : "xs"}
      shape={photo?.isLogo ? "square" : "round"}
      className={cn(size === "xs" && photo?.isLogo && "rounded-sm", className)}
    >
      {photo?.dataUrl ? (
        <AvatarImage
          src={photo.dataUrl}
          alt=""
          className={photo.isLogo ? "bg-white object-contain" : undefined}
        />
      ) : null}
      <AvatarFallback
        className="text-white"
        style={{
          background: `linear-gradient(155deg, oklch(65% 0.11 ${hue}), oklch(45% 0.10 ${hue}))`,
        }}
      >
        {Array.from(source)[0]?.toUpperCase() ?? "?"}
      </AvatarFallback>
    </Avatar>
  );
}
