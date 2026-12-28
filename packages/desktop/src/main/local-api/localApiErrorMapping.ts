import { LocalApiError } from "./localApiError.js";

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mapReasonCode(reasonCode: string, message: string): LocalApiError | null {
  if (reasonCode === "proto.sessionNotFound" || reasonCode === "proto.session-not-found") {
    return new LocalApiError(404, "session_not_found", "Session not found.");
  }
  if (reasonCode === "project.session-lineage-invalid") {
    return new LocalApiError(404, "session_not_found", "Session not found in this workspace.");
  }
  if (reasonCode === "proto.commandConflict") {
    return new LocalApiError(
      409,
      "command_conflict",
      message || "Command conflicts with an earlier request.",
    );
  }
  if (reasonCode === "proto.staleRevision" || reasonCode === "proto.staleLogEpoch") {
    return new LocalApiError(409, "command_conflict", "Session state changed; retry the request.");
  }
  if (reasonCode === "provider.notInRegistry" || reasonCode === "modelUnavailable") {
    return new LocalApiError(400, "invalid_model", "The requested model is not available.");
  }
  if (reasonCode === "project.not-found") {
    return new LocalApiError(404, "project_not_found", "Project not found.");
  }
  if (reasonCode === "project.deleted") {
    return new LocalApiError(409, "project_deleted", "Project has been deleted.");
  }
  if (reasonCode === "project.cwd-not-in-roots") {
    return new LocalApiError(
      400,
      "project_root_mismatch",
      "Workspace does not belong to the project.",
    );
  }
  if (reasonCode === "project.creation-id-conflict") {
    return new LocalApiError(
      409,
      "command_conflict",
      "Creation command conflicts with an existing session.",
    );
  }
  if (reasonCode.startsWith("fault.")) {
    return new LocalApiError(
      409,
      "command_conflict",
      message || "Command was rejected by the session runtime.",
    );
  }
  return null;
}

/**
 * 稳定错误映射：优先使用错误对象上的结构化 reasonCode/code，再退回少量兼容文案，
 * 避免把“会话不存在/命令冲突”映射成 500，也避免把内部 5xx 原文透传给调用方。
 */
export function mapLocalApiError(error: unknown): LocalApiError {
  if (error instanceof LocalApiError) return error;
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error ?? "Unknown error");
  const record = readRecord(error);
  const ack = readRecord(record?.ack);
  const code = typeof record?.code === "string" ? record.code : "";
  if (
    code === "REMOTE_WORKSPACE_UNAVAILABLE" ||
    code === "REMOTE_SESSION_MISSING" ||
    code === "REMOTE_SESSION_OFFLINE" ||
    /remote workspace is not connected/i.test(message)
  ) {
    return new LocalApiError(
      503,
      "remote_workspace_unavailable",
      "Remote workspace is not connected.",
    );
  }
  const reasonCode =
    (typeof ack?.reasonCode === "string" && ack.reasonCode) ||
    (typeof record?.reasonCode === "string" && record.reasonCode) ||
    code;

  if (/^Invalid(?:Cron|Automation)/.test(name)) {
    return new LocalApiError(400, "invalid_request", message);
  }
  if (reasonCode) {
    const mapped = mapReasonCode(reasonCode, message);
    if (mapped) return mapped;
  }
  if (message.includes("AUTOMATION_CREATE_LIMIT_REACHED")) {
    return new LocalApiError(409, "automation_limit_reached", "Automation limit reached.");
  }
  if (
    message.includes("project.session-lineage-invalid") ||
    message.includes("proto.sessionNotFound") ||
    message.includes("project.remote-project-required") ||
    /session workspace does not match|topic task workspace mismatch/i.test(message)
  ) {
    return new LocalApiError(404, "session_not_found", "Session not found.");
  }
  if (/sessionId already exists/i.test(message)) {
    return new LocalApiError(409, "session_exists", "Session already exists.");
  }
  if (message.includes("proto.commandConflict") || /Command ID was already used/i.test(message)) {
    return new LocalApiError(409, "command_conflict", "Command conflicts with an earlier request.");
  }
  if (message.includes("project.not-found")) {
    return new LocalApiError(404, "project_not_found", "Project not found.");
  }
  if (message.includes("project.cwd-not-in-roots") || message.includes("project_root_mismatch")) {
    return new LocalApiError(
      400,
      "project_root_mismatch",
      "Workspace does not belong to the project.",
    );
  }
  if (message.includes("project.deleted")) {
    return new LocalApiError(409, "project_deleted", "Project has been deleted.");
  }
  if (message.includes("project.creation-id-conflict")) {
    return new LocalApiError(
      409,
      "command_conflict",
      "Creation command conflicts with an existing session.",
    );
  }
  if (
    /provider\.notInRegistry|modelUnavailable|model-not-found|\bmodel not found\b|\bmodel provider not found\b|invalid model|unsupported model|invalid thought|thought level.*(invalid|unsupported)/i.test(
      message,
    )
  ) {
    return new LocalApiError(
      400,
      "invalid_model",
      "The requested model or reasoning level is not supported.",
    );
  }
  if (
    /ZCODE_AGENT_RUNTIME_UNAVAILABLE|Automation immediate dispatcher is unavailable|not active|not ready|unavailable|尚未初始化|未就绪/i.test(
      message,
    )
  ) {
    return new LocalApiError(
      503,
      "service_unavailable",
      "Desktop host service is not available yet.",
    );
  }
  if (/not found|未找到|不存在/i.test(message)) {
    return new LocalApiError(404, "not_found", "Requested resource was not found.");
  }
  // 未识别的内部错误不暴露原始 message；调用方只看到通用错误，详情由主进程日志记录。
  return new LocalApiError(500, "internal_error", "Internal server error.");
}
