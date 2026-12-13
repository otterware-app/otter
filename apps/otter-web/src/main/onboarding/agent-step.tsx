import { CheckIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import {
  isProviderUsable,
  useAgentProviders,
  useSetProvidersState,
} from "@otter/extension-agents/client/agent-providers";
import type { ProvidersState } from "@otter/extension-agents/client/api";
import { useChats } from "@otter/extension-agents/client/chat-store";
import { useHandlers } from "@otter/client/use-latest";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

import {
  PROVIDER_STATUS_DOT,
  AgentFace,
  ProviderIcon,
  providerSummary,
} from "@otter/extension-agents/ui/agent-providers";
import { agentContribution } from "../extensions/registry";
import { showSignIn, SignInControl, useOtterSignIn } from "../settings/otter-sign-in";
import { agentChoices, type AgentChoice } from "./agent-choice";
import { ShortcutKeys } from "./keycap";
import { StepHeader, SectionTitle } from "./step-controls";

export function AgentStep({ firstRun }: { firstRun: boolean }) {
  const signIn = useOtterSignIn();
  const state = useAgentProviders().data;
  return (
    <>
      <StepHeader
        title="Meet your agent"
        description="It works beside your mail: ask about what you're reading, find that one email, or have it draft the reply. It asks before it changes anything."
      />
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-6">
        <ExampleChat />
        <div className="flex flex-col">
          <SectionTitle>Choose who answers</SectionTitle>
          {showSignIn(signIn) ? (
            <div className="flex flex-col items-start gap-3 px-1">
              <p className="text-body text-pretty text-muted-foreground">
                Your agents are in your Otter account. Sign in to add them, with the same agents and
                chats on every device.
              </p>
              <SignInControl signIn={signIn} />
            </div>
          ) : !state ? (
            <p className="px-1 text-body text-muted-foreground">Looking for agents…</p>
          ) : (
            <AgentChoices state={state} firstRun={firstRun} />
          )}
          <p className="mt-4 flex items-center gap-2 px-1 text-body text-muted-foreground">
            <ShortcutKeys command="agent.toggle" />
            opens it from anywhere.
          </p>
          <p className="mt-1.5 px-1 text-body text-muted-foreground">
            Add as many as you work with, and set them up, in Settings → Agents.
          </p>
        </div>
      </div>
    </>
  );
}

function ExampleChat() {
  return (
    <div
      aria-hidden
      className="flex flex-col gap-3 self-start rounded-xl border border-border/60 bg-card p-4 text-body leading-5"
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-md bg-accent-surface px-1.5 py-0.5 text-foreground">
          Re: Dinner Saturday?
        </span>
        in context
      </div>
      <div className="ml-auto max-w-[85%] rounded-2xl bg-message px-3 py-2 text-message-foreground">
        What does Maya need from me?
      </div>
      <div className="text-foreground">
        She's hosting at 7 and asks you to bring dessert. She also wants to know if Sam is coming.
      </div>
      <div className="ml-auto max-w-[85%] rounded-2xl bg-message px-3 py-2 text-message-foreground">
        Say yes, tiramisu, and Sam's in.
      </div>
      <div className="flex flex-col gap-1.5 text-foreground">
        <span className="text-xs text-muted-foreground">Saved a draft reply</span>
        <span className="rounded-lg border border-border/60 bg-surface-raised px-3 py-2 text-muted-foreground">
          Count us in! I'll bring tiramisu, and Sam's coming too. See you at 7.
        </span>
      </div>
    </div>
  );
}

function AgentChoices({ state, firstRun }: { state: ProvidersState; firstRun: boolean }) {
  const owner = useChats((s) => s.owner);
  const { commit } = useHandlers({ commit: useSetProvidersState() });
  const [view, setView] = useState<({ owner: typeof owner } & AgentChoice) | null>(null);
  const choices = useMemo(
    () =>
      agentChoices(
        () => !!owner && useChats.getState().owner === owner,
        commit,
        (changed) => setView({ owner, ...changed }),
      ),
    [commit, owner],
  );
  useLayoutEffect(() => choices.mount(), [choices]);
  useEffect(() => {
    if (firstRun) void choices.suggest(state);
  }, [firstRun, choices, state]);
  const adding = view?.owner === owner && view.adding;
  const connecting = view?.owner === owner ? view.connecting : null;
  return (
    <div className="flex flex-col gap-2">
      {state.providers.map((p) => {
        const usable = isProviderUsable(p);
        const Connect = usable ? undefined : agentContribution(p.kind)?.Connect;
        const connectable = Boolean(Connect);
        const selected = usable && state.selected === p.id;
        const open = connectable && connecting?.id === p.id;
        return (
          <div
            key={p.id}
            className={cn(
              "rounded-xl border bg-card",
              selected
                ? "border-focus-ring ring-1 ring-focus-ring"
                : usable || connectable
                  ? "border-border/60 hover:border-input"
                  : "border-border/60",
            )}
          >
            <button
              type="button"
              aria-pressed={usable ? selected : undefined}
              aria-expanded={connectable ? open : undefined}
              disabled={adding || (!usable && !connectable)}
              onClick={() => (connectable ? choices.toggle(p.id) : void choices.pick(p.id))}
              className="flex w-full cursor-pointer items-start gap-3 rounded-xl px-3.5 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-default"
            >
              <span className="flex h-5 shrink-0 items-center">
                <AgentFace provider={p} className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm text-foreground">{p.name}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", PROVIDER_STATUS_DOT[p.status])}
                  />
                  <span className="truncate">{providerSummary(p).headline}</span>
                </span>
              </span>
              {selected ? (
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
              ) : connectable ? (
                <span className="mt-0.5 shrink-0 text-body text-foreground">
                  {open ? "Cancel" : "Connect"}
                </span>
              ) : null}
            </button>
            {open && Connect ? (
              <Connect state={state} provider={p} onConnected={connecting.complete} />
            ) : null}
          </div>
        );
      })}
      {state.kinds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
          <span className="text-body text-muted-foreground">
            {state.providers.length > 0 ? "Add another:" : "Add one:"}
          </span>
          {state.kinds.map((k) => (
            <Button
              key={k.kind}
              size="sm"
              disabled={adding}
              onClick={() => void choices.add(k.kind, Boolean(agentContribution(k.kind)?.Connect))}
            >
              <ProviderIcon kind={k.kind} className="size-3.5" />
              {k.name}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
