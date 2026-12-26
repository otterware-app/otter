import { useState, type ReactNode } from "react";
import { cn } from "@otter/ui/lib/utils";

// Base UI's image and root each schedule a layout update per photo. Mounting many
// pictures as queries settle can exhaust React's nested update limit.
export function MailPhoto({
  src,
  isLogo,
  children,
}: {
  src?: string | null;
  isLogo?: boolean;
  children: ReactNode;
}) {
  const [loaded, setLoaded] = useState(false);
  if (!src) return children;
  return (
    <>
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        draggable={false}
        hidden={!loaded}
        className={cn("size-full", isLogo ? "bg-white object-contain" : "object-cover")}
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(false)}
      />
      {!loaded && children}
    </>
  );
}
