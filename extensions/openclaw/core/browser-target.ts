import { isNonEmptyString, TOOL_CALL_PART_TYPES } from "./rows.ts";

export const NODE_BROWSER_UNSUPPORTED =
  "This chat used a browser on a connected device, not OpenClaw's gateway browser, so it can't be watched live here.";

const EXISTING_CHROME_BROWSER_UNSUPPORTED =
  "Live view isn't available for an existing Chrome session.";

const PLAYWRIGHT_BROWSER_UNSUPPORTED =
  "Live view isn't available because Playwright isn't installed on this OpenClaw gateway.";

const GENERIC_BROWSER_UNSUPPORTED = "Live view isn't available for this browser session.";

function screencastUnsupportedReason(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as { details?: unknown; cause?: unknown };
  if (err.details && typeof err.details === "object") {
    const reason = (err.details as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim()) return reason.trim();
  }
  return err.cause !== undefined ? screencastUnsupportedReason(err.cause) : undefined;
}

export function screencastUnsupportedMessage(error: unknown): string {
  const reason = screencastUnsupportedReason(error);
  const text = `${reason ?? ""} ${String(error ?? "")}`;
  if (/playwright/i.test(text)) return PLAYWRIGHT_BROWSER_UNSUPPORTED;
  if (/existing|chrome|attach/i.test(text)) return EXISTING_CHROME_BROWSER_UNSUPPORTED;
  return GENERIC_BROWSER_UNSUPPORTED;
}

export function isScreencastUnsupported(error: unknown): boolean {
  if (!error) return false;
  if (/SCREENCAST_UNSUPPORTED/i.test(String(error))) return true;
  if (typeof error !== "object") return false;
  const err = error as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
    cause?: unknown;
  };
  if (typeof err.code === "string" && /SCREENCAST_UNSUPPORTED/i.test(err.code)) return true;
  if (typeof err.message === "string" && /SCREENCAST_UNSUPPORTED/i.test(err.message)) return true;
  if (err.details !== undefined) {
    try {
      if (/SCREENCAST_UNSUPPORTED/i.test(JSON.stringify(err.details))) return true;
    } catch {
      // Ignore non-serializable details.
    }
  }
  return err.cause !== undefined && isScreencastUnsupported(err.cause);
}

const isOpenClawBrowserTool = (name: unknown) =>
  typeof name === "string" &&
  /^(?:(?:mcp__)?openclaw(?:[-_]browser)?__)?(?:openclaw[._:-])?browser(?:[.:/][\w-]+)?$/i.test(
    name,
  );

function argsObjectOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const CLOSE_BROWSER_ACTIONS = new Set(["close", "close_tab"]);

const TAB_CHANGING_BROWSER_ACTIONS = new Set([
  "open",
  "new_tab",
  "newtab",
  "focus",
  "switch",
  "switch_tab",
  "select_tab",
  "tabs",
  ...CLOSE_BROWSER_ACTIONS,
]);

const isNodeBrowserTarget = (target: unknown, node: unknown): boolean => {
  const explicit = isNonEmptyString(target) ? target.trim().toLowerCase() : undefined;
  return explicit === "node" || (!explicit && isNonEmptyString(node));
};

/**
 * Unwraps an assistant message's tool-call part (including MCP prefixes and OpenClaw's `tool_call`
 * wrapper, matching `openClawStep`) when it invokes OpenClaw's browser tool.
 */
function browserToolCallOf(part: Record<string, unknown>):
  | {
      target: "node" | "host";
      url?: string;
      callId?: string;
      targetId?: string;
      profile?: string;
      changesTab: boolean;
      closesTab: boolean;
    }
  | undefined {
  if (typeof part.type !== "string" || !TOOL_CALL_PART_TYPES.has(part.type)) return undefined;
  let name = typeof part.name === "string" ? part.name : "";
  let args = argsObjectOf(part.arguments ?? part.input);
  for (let depth = 0; depth < 4; depth++) {
    if (/^mcp__openclaw__/i.test(name)) {
      name = name.replace(/^mcp__openclaw__/i, "");
      continue;
    }
    if (/^mcp__openclaw[-_]browser__/i.test(name)) {
      name = name.replace(/^mcp__openclaw[-_]browser__/i, "");
      continue;
    }
    if (name === "tool_call" && typeof args?.id === "string") {
      name = args.id;
      args = argsObjectOf(args.args);
      continue;
    }
    break;
  }
  if (!isOpenClawBrowserTool(name)) return undefined;
  const url =
    typeof args?.targetUrl === "string"
      ? args.targetUrl
      : typeof args?.url === "string"
        ? args.url
        : undefined;
  const actionFromName = name.match(/browser[.:/]([\w-]+)$/i)?.[1];
  const action = (
    isNonEmptyString(args?.action)
      ? args.action
      : isNonEmptyString(actionFromName)
        ? actionFromName
        : undefined
  )
    ?.trim()
    .toLowerCase();
  const rawRequestKind = (args?.request as Record<string, unknown> | undefined)?.kind;
  const requestKind = isNonEmptyString(rawRequestKind)
    ? rawRequestKind.trim().toLowerCase()
    : undefined;
  const closesTab = Boolean(
    (action && CLOSE_BROWSER_ACTIONS.has(action)) || (action === "act" && requestKind === "close"),
  );
  const changesTab = Boolean(closesTab || (action && TAB_CHANGING_BROWSER_ACTIONS.has(action)));
  return {
    target: isNodeBrowserTarget(args?.target, args?.node) ? "node" : "host",
    url,
    callId: isNonEmptyString(part.id) ? part.id : undefined,
    targetId: isNonEmptyString(args?.targetId) ? args.targetId : undefined,
    profile: isNonEmptyString(args?.profile) ? args.profile : undefined,
    changesTab,
    closesTab,
  };
}

export type SessionBrowserTarget =
  | { kind: "host"; targetId: string; profile?: string; url?: string }
  | { kind: "node"; url?: string }
  | { kind: "pending"; url?: string }
  | { kind: "none" };

const isToolResultError = (row: Record<string, unknown>): boolean => {
  if (row.isError === true) return true;
  const details = row.details as { ok?: unknown; error?: unknown } | undefined;
  return details?.ok === false || isNonEmptyString(details?.error);
};

type BrowserToolCallRecord = NonNullable<ReturnType<typeof browserToolCallOf>> & {
  assistantRowIdx: number;
  resolved: boolean;
};

/**
 * Resolves a session's latest browser target from its history: correlates tool calls with results,
 * tracks closed tabs so a closed target is never re-requested, and checks unresolved calls at or
 * after the latest resolved batch before returning an earlier or sibling open tab.
 */
export function sessionBrowserTargetOf(rows: Record<string, unknown>[]): SessionBrowserTarget {
  const allCalls: BrowserToolCallRecord[] = [];
  const callsById = new Map<string, BrowserToolCallRecord>();
  const pendingAnonymousCalls: BrowserToolCallRecord[] = [];
  const matchedCallByResultRow = new Map<number, BrowserToolCallRecord>();

  // Pass 1: Correlate assistant browser tool calls with their toolResult rows.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.role === "assistant" && Array.isArray(row.content)) {
      const parts = row.content as Record<string, unknown>[];
      for (let j = 0; j < parts.length; j++) {
        const call = browserToolCallOf(parts[j]);
        if (!call) continue;
        const record: BrowserToolCallRecord = { ...call, assistantRowIdx: i, resolved: false };
        allCalls.push(record);
        if (call.callId) callsById.set(call.callId, record);
        else pendingAnonymousCalls.push(record);
      }
      continue;
    }
    const tab = (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
    if (row.role === "toolResult" || tab) {
      let matched: BrowserToolCallRecord | undefined;
      if (isNonEmptyString(row.toolCallId)) {
        matched = callsById.get(row.toolCallId);
      } else if (isOpenClawBrowserTool(row.toolName) || tab) {
        matched = pendingAnonymousCalls.shift();
      }
      if (matched) {
        matched.resolved = true;
        matchedCallByResultRow.set(i, matched);
      }
    }
  }

  // Pass 2: Track open vs closed host tabs and the latest resolved target / assistant batch.
  const openHostTabs: Array<{ targetId: string; profile?: string; url?: string }> = [];
  const closedTargets = new Set<string>();
  let latestResolved: { kind: "none" } | { kind: "host" } | { kind: "node"; url?: string } = {
    kind: "none",
  };
  let latestResolvedBatchIdx = -1;

  const markBatchResolved = (rowIdx: number, matched?: BrowserToolCallRecord) => {
    const batchIdx = matched ? matched.assistantRowIdx : rowIdx;
    if (batchIdx > latestResolvedBatchIdx) latestResolvedBatchIdx = batchIdx;
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const matched = matchedCallByResultRow.get(i);
    const tab = (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
    const isNodeTab = isNodeBrowserTarget(tab?.target, tab?.node);

    if (matched) {
      markBatchResolved(i, matched);
    }

    if (matched?.closesTab && matched.target === "host" && !isToolResultError(row)) {
      const resultTargetId = isNonEmptyString(
        (row.details as { targetId?: unknown } | undefined)?.targetId,
      )
        ? ((row.details as { targetId: string }).targetId as string)
        : typeof tab?.targetId === "string" && !isNodeTab
          ? tab.targetId
          : undefined;
      const closedId =
        resultTargetId ??
        matched.targetId ??
        (matched.profile
          ? openHostTabs.findLast((t) => t.profile === matched.profile)?.targetId
          : undefined) ??
        openHostTabs.at(-1)?.targetId;
      if (closedId) {
        closedTargets.add(closedId);
        const existingIdx = openHostTabs.findIndex((t) => t.targetId === closedId);
        if (existingIdx >= 0) openHostTabs.splice(existingIdx, 1);
      }
      if (openHostTabs.length === 0 && latestResolved.kind === "host") {
        latestResolved = { kind: "none" };
      }
      continue;
    }

    if (isNodeTab || (!tab && matched?.target === "node")) {
      markBatchResolved(i, matched);
      latestResolved = {
        kind: "node",
        url: typeof tab?.url === "string" ? tab.url : matched?.url,
      };
      continue;
    }

    if (typeof tab?.targetId === "string") {
      markBatchResolved(i, matched);
      const entry = {
        targetId: tab.targetId,
        profile: typeof tab.profile === "string" ? tab.profile : undefined,
        url: typeof tab.url === "string" ? tab.url : undefined,
      };
      closedTargets.delete(entry.targetId);
      const existingIdx = openHostTabs.findIndex((t) => t.targetId === entry.targetId);
      if (existingIdx >= 0) openHostTabs.splice(existingIdx, 1);
      openHostTabs.push(entry);
      latestResolved = { kind: "host" };
    }
  }

  // Pass 3: Check unresolved browser calls at or after the latest resolved batch before
  // selecting an earlier or sibling resolved tab.
  let seenHostCall = false;
  let seenTabChangingHostCall = false;
  let pendingUrl: string | undefined;
  let pendingTabChangingUrl: string | undefined;
  const unresolvedHostCalls: BrowserToolCallRecord[] = [];
  for (let i = allCalls.length - 1; i >= 0; i--) {
    const call = allCalls[i];
    if (call.resolved || call.assistantRowIdx < latestResolvedBatchIdx) continue;
    if (call.target === "node") {
      const url = pendingTabChangingUrl ?? pendingUrl;
      return seenHostCall
        ? { kind: "pending", ...(url ? { url } : {}) }
        : { kind: "node", url: call.url };
    }
    if (!seenHostCall && call.url) pendingUrl = call.url;
    if (call.changesTab) {
      seenTabChangingHostCall = true;
      if (!pendingTabChangingUrl && call.url) pendingTabChangingUrl = call.url;
    }
    seenHostCall = true;
    unresolvedHostCalls.push(call);
  }
  const resolvedPendingUrl = pendingTabChangingUrl ?? pendingUrl;

  if (latestResolved.kind === "node") {
    return seenHostCall
      ? { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) }
      : { kind: "node", url: latestResolved.url };
  }

  const activeHostTab = openHostTabs.findLast((t) => !closedTargets.has(t.targetId));
  if (latestResolved.kind === "host" && activeHostTab) {
    const switchesTab =
      seenTabChangingHostCall ||
      unresolvedHostCalls.some(
        (call) =>
          (call.targetId !== undefined && call.targetId !== activeHostTab.targetId) ||
          (call.profile !== undefined &&
            activeHostTab.profile !== undefined &&
            call.profile !== activeHostTab.profile),
      );
    if (switchesTab) {
      return { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) };
    }
    return {
      kind: "host",
      targetId: activeHostTab.targetId,
      profile: activeHostTab.profile,
      url: activeHostTab.url,
    };
  }

  return seenHostCall
    ? { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) }
    : { kind: "none" };
}

/** The tab the session's agent browsed in last, as its browser tool reported it. */
export function browserTabOf(
  rows: Record<string, unknown>[],
): { targetId: string; profile?: string; url?: string } | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const tab = (rows[i].details as { browserTab?: Record<string, unknown> } | undefined)
      ?.browserTab;
    if (typeof tab?.targetId === "string" && !isNodeBrowserTarget(tab.target, tab.node))
      return {
        targetId: tab.targetId,
        profile: typeof tab.profile === "string" ? tab.profile : undefined,
        url: typeof tab.url === "string" ? tab.url : undefined,
      };
  }
}

/** The latest paired-node / attached desktop browser target when it is the session's active target. */
export function nodeBrowserTabOf(rows: Record<string, unknown>[]): { url?: string } | undefined {
  const target = sessionBrowserTargetOf(rows);
  return target.kind === "node" ? { url: target.url } : undefined;
}
