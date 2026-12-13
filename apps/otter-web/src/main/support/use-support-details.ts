import { ipc } from "@otter/client/bridge";
import { useEffect, useRef, useState } from "react";
import {
  supportError,
  type SupportAgent,
  type SupportDiagnostics,
  type SupportError,
  type SupportTerminals,
} from "@otter/shared/support";
import { features } from "../features";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";

function useRendererErrors() {
  const rendererErrors = useRef<SupportError[]>([]);
  useEffect(() => {
    const record = (text: string) => {
      const summary = supportError(new Date().toISOString(), "renderer", text);
      if (summary) rendererErrors.current = [...rendererErrors.current, summary].slice(-10);
    };
    const onError = (event: ErrorEvent) =>
      record(event.error instanceof Error ? (event.error.stack ?? event.message) : event.message);
    const onRejection = (event: PromiseRejectionEvent) =>
      record(
        event.reason instanceof Error
          ? (event.reason.stack ?? event.reason.message)
          : String(event.reason),
      );
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  return rendererErrors;
}

export type SupportDetails = ReturnType<typeof useSupportDetails>;

export function useSupportDetails(open: boolean, describing: boolean) {
  const rendererErrors = useRendererErrors();
  const [diagnostics, setDiagnostics] = useState<SupportDiagnostics | null>();
  const [agents, setAgents] = useState<SupportAgent[]>();
  const [terminals, setTerminals] = useState<SupportTerminals | null>(null);
  const collect = open && describing;

  if (!collect && diagnostics !== undefined) setDiagnostics(undefined);
  if (!open && agents) setAgents(undefined);
  if (!open && terminals) setTerminals(null);

  useEffect(() => {
    if (!collect) return;
    const controller = new AbortController();
    const read = attempt(() => ipc("support:diagnostics")).pipe(
      Effect.match({
        onSuccess: (snapshot) =>
          setDiagnostics({
            ...snapshot,
            errors: [...snapshot.errors, ...rendererErrors.current].slice(-50),
          }),
        onFailure: () => setDiagnostics(null),
      }),
    );
    void Effect.runPromiseExit(read, { signal: controller.signal });
    return () => controller.abort();
  }, [collect, rendererErrors]);

  useEffect(() => {
    if (!open || !features.externalAgent) return;
    const controller = new AbortController();
    const available = Effect.all(
      [
        attempt(() => ipc("support:terminals")).pipe(
          Effect.match({ onSuccess: setTerminals, onFailure: () => setTerminals(null) }),
        ),
        attempt(() => ipc("support:agents")).pipe(
          Effect.match({ onSuccess: setAgents, onFailure: () => setAgents([]) }),
        ),
      ],
      { concurrency: 2, discard: true },
    );
    void Effect.runPromiseExit(available, { signal: controller.signal });
    return () => controller.abort();
  }, [open]);

  return {
    diagnostics: diagnostics ?? null,
    loading: collect && diagnostics === undefined,
    unavailable: collect && diagnostics === null,
    agents: agents ?? [],
    agentsLoading: features.externalAgent && agents === undefined,
    terminals,
    setTerminals,
  };
}
