import { type ServerRequest } from "./codex-app-server.ts";
import { logger } from "@otter/otter-desktop/extension-kit";
import type { ApprovalDecision, ApprovalRequest } from "@otter/core/extension-kit";
import { type CodexSettings } from "./settings.ts";
import { type Session, type ActiveTurn } from "./session.ts";

export function threadConfig(settings: CodexSettings) {
  switch (settings.runtimeMode) {
    case "approval-required":
      return { approvalPolicy: "untrusted", sandbox: "read-only" };
    case "auto-accept-edits":
      return { approvalPolicy: "on-request", sandbox: "workspace-write" };
    default:
      return { approvalPolicy: "never", sandbox: "danger-full-access" };
  }
}

export function turnPolicy(settings: CodexSettings) {
  const { approvalPolicy, sandbox } = threadConfig(settings);
  const sandboxPolicy =
    sandbox === "read-only"
      ? { type: "readOnly", networkAccess: false }
      : sandbox === "workspace-write"
        ? {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: true,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          }
        : { type: "dangerFullAccess" };
  return { approvalPolicy, sandboxPolicy };
}

export function approvalResponse(
  request: ServerRequest,
  decision: ApprovalDecision | "cancel",
): unknown {
  if (request.method === "item/permissions/requestApproval") {
    const granted = decision === "once" || decision === "session" || decision === "always";
    return {
      permissions: granted ? request.params.permissions : {},
      scope: decision === "once" ? "turn" : "session",
    };
  }
  // Legacy v1 approvals speak ReviewDecision.
  if (request.method === "execCommandApproval" || request.method === "applyPatchApproval") {
    return {
      decision:
        decision === "once"
          ? "approved"
          : decision === "session" || decision === "always"
            ? "approved_for_session"
            : decision === "cancel"
              ? "abort"
              : { denied: { rejection: "The user declined." } },
    };
  }
  return {
    decision:
      decision === "once"
        ? "accept"
        : decision === "session" || decision === "always"
          ? "acceptForSession"
          : decision === "cancel"
            ? "cancel"
            : "decline",
  };
}

function toApproval(request: ServerRequest): ApprovalRequest | null {
  const p = request.params;
  const id = String(request.id);
  const reason = typeof p.reason === "string" && p.reason ? p.reason : undefined;
  const choices: ApprovalDecision[] = ["once", "session", "deny"];
  switch (request.method) {
    case "item/commandExecution/requestApproval":
      return {
        id,
        kind: "command",
        title: "Command approval",
        detail: String(p.command ?? ""),
        reason,
        choices,
      };
    case "execCommandApproval":
      return {
        id,
        kind: "command",
        title: "Command approval",
        detail: Array.isArray(p.command) ? p.command.join(" ") : String(p.command ?? ""),
        reason,
        choices,
      };
    case "item/fileChange/requestApproval":
    case "applyPatchApproval": {
      const files =
        p.fileChanges && typeof p.fileChanges === "object" ? Object.keys(p.fileChanges) : [];
      const detail = files.length > 0 ? files.join("\n") : String(p.grantRoot ?? "");
      return {
        id,
        kind: "fileChange",
        title: "File change approval",
        detail: detail || undefined,
        reason,
        choices,
      };
    }
    case "item/permissions/requestApproval":
      return {
        id,
        kind: "permission",
        title: "Permission approval",
        detail: JSON.stringify(p.permissions ?? {}, null, 2),
        reason,
        choices,
      };
    default:
      return null;
  }
}

export function handleServerRequest(session: Session, request: ServerRequest): void {
  const approval = toApproval(request);
  const turn = session.turn;
  if (approval && turn) {
    turn.approvals.set(approval.id, request);
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
    return;
  }
  logger.info("agent", "codex server request answered empty", {
    method: request.method,
  });
  if (approval) session.server.respond(request.id, approvalResponse(request, "deny"));
  else if (request.method === "item/tool/requestUserInput")
    session.server.respond(request.id, { answers: {} });
  else if (request.method === "mcpServer/elicitation/request")
    session.server.respond(request.id, { action: "decline" });
  else session.server.respond(request.id, {});
}

export function settleApprovals(
  session: Session,
  turn: ActiveTurn,
  decision: ApprovalDecision | "cancel",
): void {
  for (const [id, request] of turn.approvals) {
    session.server.respond(request.id, approvalResponse(request, decision));
    turn.emit({
      requestId: turn.requestId,
      type: "approvalResolved",
      approvalId: id,
    });
  }
  turn.approvals.clear();
}
