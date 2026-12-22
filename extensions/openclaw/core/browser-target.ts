import { isNonEmptyString, nonEmptyStringOf, stringOf, TOOL_CALL_PART_TYPES } from "./rows.ts";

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

const saysScreencastUnsupported = (value: unknown): boolean =>
  typeof value === "string" && /SCREENCAST_UNSUPPORTED/i.test(value);

function serialized(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function isScreencastUnsupported(error: unknown): boolean {
  if (!error) return false;
  if (saysScreencastUnsupported(String(error))) return true;
  if (typeof error !== "object") return false;
  const { code, message, details, cause } = error as Record<string, unknown>;
  return (
    [code, message, serialized(details)].some(saysScreencastUnsupported) ||
    isScreencastUnsupported(cause)
  );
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

interface BrowserToolCall {
  target: "node" | "host";
  url?: string;
  callId?: string;
  targetId?: string;
  profile?: string;
  changesTab: boolean;
  closesTab: boolean;
}

const OPENCLAW_MCP_PREFIX = /^mcp__openclaw(?:[-_]browser)?__/i;
const MAX_TOOL_WRAPPERS = 4;

function unwrappedTool(
  name: string,
  args: Record<string, unknown> | undefined,
  wrappersLeft = MAX_TOOL_WRAPPERS,
): { name: string; args: Record<string, unknown> | undefined } {
  if (wrappersLeft === 0) return { name, args };
  if (OPENCLAW_MCP_PREFIX.test(name))
    return unwrappedTool(name.replace(OPENCLAW_MCP_PREFIX, ""), args, wrappersLeft - 1);
  if (name === "tool_call" && typeof args?.id === "string")
    return unwrappedTool(args.id, argsObjectOf(args.args), wrappersLeft - 1);
  return { name, args };
}

function tabEffectOf(
  name: string,
  args: Record<string, unknown>,
): Pick<BrowserToolCall, "changesTab" | "closesTab"> {
  const nameSuffix = name.match(/browser[.:/]([\w-]+)$/i)?.[1];
  const action = (nonEmptyStringOf(args.action) ?? nameSuffix ?? "").trim().toLowerCase();
  const request = args.request as Record<string, unknown> | undefined;
  const requestKind = nonEmptyStringOf(request?.kind)?.trim().toLowerCase();
  const closesTab =
    CLOSE_BROWSER_ACTIONS.has(action) || (action === "act" && requestKind === "close");
  return { closesTab, changesTab: closesTab || TAB_CHANGING_BROWSER_ACTIONS.has(action) };
}

function browserToolCallOf(part: Record<string, unknown>): BrowserToolCall | undefined {
  if (typeof part.type !== "string" || !TOOL_CALL_PART_TYPES.has(part.type)) return undefined;
  const { name, args = {} } = unwrappedTool(
    stringOf(part.name) ?? "",
    argsObjectOf(part.arguments ?? part.input),
  );
  if (!isOpenClawBrowserTool(name)) return undefined;
  return {
    target: isNodeBrowserTarget(args.target, args.node) ? "node" : "host",
    url: stringOf(args.targetUrl) ?? stringOf(args.url),
    callId: nonEmptyStringOf(part.id),
    targetId: nonEmptyStringOf(args.targetId),
    profile: nonEmptyStringOf(args.profile),
    ...tabEffectOf(name, args),
  };
}

interface HostTab {
  targetId: string;
  profile?: string;
  url?: string;
}

export type SessionBrowserTarget =
  | ({ kind: "host" } & HostTab)
  | { kind: "node"; url?: string }
  | { kind: "pending"; url?: string }
  | { kind: "none" };

type ReportedTab = { isNode: boolean; targetId?: string; profile?: string; url?: string };

type RecordedCall = BrowserToolCall & { rowIndex: number; resolved: boolean };

function reportedTabOf(row: Record<string, unknown>): ReportedTab | undefined {
  const tab = (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
  if (!tab) return undefined;
  return {
    isNode: isNodeBrowserTarget(tab.target, tab.node),
    targetId: stringOf(tab.targetId),
    profile: stringOf(tab.profile),
    url: stringOf(tab.url),
  };
}

function hostTabOf(tab: ReportedTab | undefined): HostTab | undefined {
  if (!tab || tab.isNode || tab.targetId === undefined) return undefined;
  return { targetId: tab.targetId, profile: tab.profile, url: tab.url };
}

const isToolResultError = (row: Record<string, unknown>): boolean => {
  if (row.isError === true) return true;
  const details = row.details as { ok?: unknown; error?: unknown } | undefined;
  return details?.ok === false || isNonEmptyString(details?.error);
};

class BrowserHistory {
  private calls: RecordedCall[] = [];
  private openTabs: HostTab[] = [];
  private lastUsed: { kind: "none" } | { kind: "host" } | { kind: "node"; url?: string } = {
    kind: "none",
  };
  private lastResolvedRow = -1;

  read(row: Record<string, unknown>, rowIndex: number): void {
    const tab = reportedTabOf(row);
    if (row.role === "assistant" && Array.isArray(row.content))
      this.recordCalls(row.content as Record<string, unknown>[], rowIndex);
    else if (row.role === "toolResult" || tab) {
      const call = this.callAnsweredBy(row, tab);
      if (call) return this.resolve(call, row, tab);
    }
    if (tab) this.useReportedTab(tab, rowIndex);
  }

  unresolvedCalls(): RecordedCall[] {
    return this.calls.filter((call) => !call.resolved && call.rowIndex >= this.lastResolvedRow);
  }

  lastTarget(): SessionBrowserTarget {
    if (this.lastUsed.kind !== "host") return this.lastUsed;
    const tab = this.openTabs.at(-1);
    return tab ? { kind: "host", ...tab } : { kind: "none" };
  }

  private recordCalls(parts: Record<string, unknown>[], rowIndex: number): void {
    for (const part of parts) {
      const call = browserToolCallOf(part);
      if (call) this.calls.push({ ...call, rowIndex, resolved: false });
    }
  }

  private callAnsweredBy(
    row: Record<string, unknown>,
    tab: ReportedTab | undefined,
  ): RecordedCall | undefined {
    if (isNonEmptyString(row.toolCallId))
      return this.calls.findLast((call) => call.callId === row.toolCallId);
    if (isOpenClawBrowserTool(row.toolName) || tab)
      return this.calls.find((call) => !call.callId && !call.resolved);
    return undefined;
  }

  private resolve(
    call: RecordedCall,
    row: Record<string, unknown>,
    tab: ReportedTab | undefined,
  ): void {
    call.resolved = true;
    this.lastResolvedRow = Math.max(this.lastResolvedRow, call.rowIndex);
    if (call.closesTab && call.target === "host" && !isToolResultError(row))
      return this.closeTab(this.closedTargetId(call, row, tab));
    if (tab) return this.useReportedTab(tab, call.rowIndex, call);
    if (call.target === "node") this.lastUsed = { kind: "node", url: call.url };
  }

  private closedTargetId(
    call: RecordedCall,
    row: Record<string, unknown>,
    tab: ReportedTab | undefined,
  ): string | undefined {
    const { targetId } = (row.details ?? {}) as { targetId?: unknown };
    const lastOfProfile = this.openTabs.findLast((open) => open.profile === call.profile);
    return (
      nonEmptyStringOf(targetId) ??
      hostTabOf(tab)?.targetId ??
      call.targetId ??
      (call.profile ? lastOfProfile?.targetId : undefined) ??
      this.openTabs.at(-1)?.targetId
    );
  }

  private closeTab(targetId: string | undefined): void {
    if (targetId) this.openTabs = this.openTabs.filter((tab) => tab.targetId !== targetId);
    if (this.openTabs.length === 0 && this.lastUsed.kind === "host")
      this.lastUsed = { kind: "none" };
  }

  private useReportedTab(tab: ReportedTab, rowIndex: number, call?: RecordedCall): void {
    const hostTab = hostTabOf(tab);
    if (!tab.isNode && !hostTab) return;
    this.lastResolvedRow = Math.max(this.lastResolvedRow, rowIndex);
    if (!hostTab) {
      this.lastUsed = { kind: "node", url: tab.url ?? call?.url };
      return;
    }
    this.openTabs = this.openTabs.filter((open) => open.targetId !== hostTab.targetId);
    this.openTabs.push(hostTab);
    this.lastUsed = { kind: "host" };
  }
}

function leavesTab(call: BrowserToolCall, tab: HostTab): boolean {
  if (call.changesTab) return true;
  if (call.targetId !== undefined && call.targetId !== tab.targetId) return true;
  return call.profile !== undefined && tab.profile !== undefined && call.profile !== tab.profile;
}

function pendingTargetOf(calls: BrowserToolCall[]): SessionBrowserTarget {
  const url = calls.findLast((call) => call.changesTab && call.url)?.url ?? calls.at(-1)?.url;
  return { kind: "pending", ...(url ? { url } : {}) };
}

export function sessionBrowserTargetOf(rows: Record<string, unknown>[]): SessionBrowserTarget {
  const history = new BrowserHistory();
  rows.forEach((row, i) => history.read(row, i));

  const unresolved = history.unresolvedCalls();
  const lastNodeCall = unresolved.findLastIndex((call) => call.target === "node");
  const hostCalls = unresolved.slice(lastNodeCall + 1);
  const target: SessionBrowserTarget =
    lastNodeCall < 0 ? history.lastTarget() : { kind: "node", url: unresolved[lastNodeCall].url };

  if (hostCalls.length === 0) return target;
  const staysOnTab = target.kind === "host" && !hostCalls.some((call) => leavesTab(call, target));
  return staysOnTab ? target : pendingTargetOf(hostCalls);
}

export function browserTabOf(rows: Record<string, unknown>[]): HostTab | undefined {
  return rows.map((row) => hostTabOf(reportedTabOf(row))).findLast(Boolean);
}

export function nodeBrowserTabOf(rows: Record<string, unknown>[]): { url?: string } | undefined {
  const target = sessionBrowserTargetOf(rows);
  return target.kind === "node" ? { url: target.url } : undefined;
}
