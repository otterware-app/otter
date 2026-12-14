import { GlobeIcon } from "lucide-react";
import { useState } from "react";
import { Spinner } from "@otter/ui/components/spinner";

export function BrowserTabIcon({
  tab,
  className = "size-3.5",
}: {
  tab: { favicon?: string | null; loading?: boolean };
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (tab.loading) return <Spinner className="size-3.5 text-current" />;
  if (tab.favicon && failed !== tab.favicon) {
    return (
      <img
        src={tab.favicon}
        alt=""
        draggable={false}
        className={className}
        onError={() => setFailed(tab.favicon ?? null)}
      />
    );
  }
  return <GlobeIcon className={className} />;
}
