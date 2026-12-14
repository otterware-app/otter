import { lazy, Suspense, useEffect } from "react";
import {
  endTour,
  getSetupStage,
  markSetUp,
  offerTour,
  useTourRequested,
} from "../onboarding/onboarding";
import type { HomeAgent } from "./use-agent";
import type { HomeRoutes } from "./use-routes";

const Tour = lazy(() => import("../onboarding/tour").then((m) => ({ default: m.Tour })));

export function HomeTour({
  ready,
  routes,
  agent,
  showSidebar,
  selectedMessageId,
}: {
  ready: boolean;
  routes: HomeRoutes;
  agent: HomeAgent;
  showSidebar: () => void;
  selectedMessageId: string | null;
}) {
  const { dismissOverlay, initialized } = routes;
  const { agentPanelOpen, openChat, closeChat } = agent;
  useEffect(() => {
    if (!ready || getSetupStage()) return;
    markSetUp();
    offerTour();
  }, [ready]);
  const tourRequested = useTourRequested();
  useEffect(() => {
    if (!tourRequested) return;
    dismissOverlay();
    showSidebar();
  }, [tourRequested, dismissOverlay, showSidebar]);

  if (!tourRequested || !initialized) return null;
  return (
    <Suspense fallback={null}>
      <Tour
        actions={{
          agentOpen: agentPanelOpen,
          setAgentOpen: (open) => (open ? openChat() : closeChat()),
          openMessage: () => {
            if (selectedMessageId) return;
            const row =
              document.querySelector<HTMLElement>(
                "[data-message-row]:not([data-draft]):not([data-unread])",
              ) ?? document.querySelector<HTMLElement>("[data-message-row]:not([data-draft])");
            row?.click();
          },
        }}
        onClose={endTour}
      />
    </Suspense>
  );
}
