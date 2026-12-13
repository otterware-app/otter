import { ArrowRightIcon, KeyboardIcon, LayersIcon, ZapIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@otter/ui/components/button";

import { AgentIcon } from "../shell/agent-icon";
import otterIconUrl from "../assets/otter-icon.png";
import { shortcutText } from "../keybindings/keys";
import { useOtterSignIn } from "../settings/otter-sign-in";
import { SignInLink } from "./sign-in-link";
import { StepHeader } from "./step-controls";

const PILLARS: { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: <ZapIcon />,
    title: "Instant, even offline",
    body: "Your mail is kept on this device, so every folder, conversation and search opens at once.",
  },
  {
    icon: <KeyboardIcon />,
    title: "Made for the keyboard",
    body: `Gmail's shortcuts out of the box, each one yours to remap, and ${shortcutText("mod+k")} for everything else.`,
  },
  {
    icon: <AgentIcon />,
    title: "Your agents, right here",
    body: "Bring your own agents, and hand them the conversation in front of you.",
  },
  {
    icon: <LayersIcon />,
    title: "Every mailbox and calendar",
    body: "Gmail, Outlook and IMAP side by side, Google and Outlook calendars beside them.",
  },
];

export function WelcomeStep({ onStart }: { onStart: () => void }) {
  const signIn = useOtterSignIn();
  return (
    <div className="flex flex-col items-center">
      <img
        src={otterIconUrl}
        alt=""
        className="mb-6 size-20 rounded-[22%] shadow-[0_12px_32px_-12px_rgb(0_0_0/0.5)]"
      />
      <StepHeader
        title="Welcome to Otter"
        description="Your daily work, with your agents: mail, calendar and more in one calm app. A minute of setup and you're in."
      />
      <div className="grid w-full grid-cols-2 gap-3">
        {PILLARS.map((p) => (
          <div
            key={p.title}
            className="flex gap-3 rounded-xl border border-border/60 bg-card p-4 [&_svg]:size-4"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-surface text-foreground">
              {p.icon}
            </span>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-foreground">{p.title}</span>
              <span className="text-body leading-[18px] text-muted-foreground">{p.body}</span>
            </div>
          </div>
        ))}
      </div>
      <Button variant="primary" size="xl" className="mt-9" onClick={onStart}>
        Get started
        <ArrowRightIcon />
      </Button>
      {/* Its line is kept while the account state loads, so nothing shifts. */}
      <div className="mt-5 h-5">
        <SignInLink signIn={signIn} />
      </div>
    </div>
  );
}
