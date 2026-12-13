import { useId } from "react";

/** The Browser's mark in the rail: solid when selected, contoured when not (Lucide's globe, ISC). */
export function BrowserModuleIcon({
  selected = true,
  className,
}: {
  selected?: boolean;
  className?: string;
}) {
  const mask = useId();
  const layer = "transition-opacity duration-200 ease-out motion-reduce:transition-none";
  const lines = (
    <>
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </>
  );
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <mask id={mask}>
        <rect width="24" height="24" fill="white" stroke="none" />
        <g stroke="black">{lines}</g>
      </mask>
      <circle
        cx="12"
        cy="12"
        r="10.5"
        fill="currentColor"
        stroke="none"
        mask={`url(#${mask})`}
        className={layer}
        style={{ opacity: selected ? 1 : 0 }}
      />
      <g className={layer} style={{ opacity: selected ? 0 : 1 }}>
        <circle cx="12" cy="12" r="10" />
        {lines}
      </g>
    </svg>
  );
}
