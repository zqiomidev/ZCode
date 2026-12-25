import type { IncomingMessage, ServerResponse } from "node:http";
import type { DesktopLocalApiBackend } from "./contract.js";
import { decodePathSegment, queryRecord, readJsonBody, sendJson } from "./localApiHttp.js";
import { LocalApiError } from "./localApiError.js";
import { paginate } from "./localApiPagination.js";
import {
  assertAllowedFields,
  hasWorkspaceSelector,
  optionalString,
  parseElicitationContent,
  parseModelSelection,
  parseOptionalQueryInt,
  parsePaginationQuery,
  parseTaskMode,
  parseWorkspaceTarget,
  requireString,
} from "./localApiParsing.js";

const TARGET_FIELDS = ["workspacePath", "workspaceIdentity", "projectId"] as const;
const WAIT_POLL_INTERVAL_MS = 500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function targetFromBodyOrQuery(
  body: Record<string, unknown>,
  query: Record<string, string>,
): ReturnType<typeof parseWorkspaceTarget> {
  return parseWorkspaceTarget(hasWorkspaceSelector(body) ? body : query);
}

export async function handleSessionRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  pathname: string,
  segments: string[],
  options: { backend: DesktopLocalApiBackend },
): Promise<boolean> {
  if (pathname === "/v1/sessions") {
    if (request.method === "GET") {
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS, "limit", "cursor"], "query");
      const target = parseWorkspaceTarget(query);
      const pagination = parsePaginationQuery(query);
      const sessions = await options.backend.listSessions(target);
      const page = paginate(sessions, pagination);
      sendJson(response, 200, {
        sessions: page.items,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      });
      return true;
    }
    if (request.method === "POST") {
      const query = queryRecord(url);
      assertAllowedFields(query, [], "query");
      const body = await readJsonBody(request);
      assertAllowedFields(body, [
        ...TARGET_FIELDS,
        "mode",
        "model",
        "thoughtLevel",
        "content",
        "idempotencyKey",
      ]);
      const target = parseWorkspaceTarget(body);
      const mode = parseTaskMode(body.mode);
      const model = optionalString(body.model, "model");
      const thoughtLevel = optionalString(body.thoughtLevel, "thoughtLevel");
      const content = optionalString(body.content, "content");
      const idempotencyKey = optionalString(body.idempotencyKey, "idempotencyKey");
      const result = await options.backend.createSession({
        ...target,
        ...(mode ? { mode } : {}),
        ...(model ? { model } : {}),
        ...(thoughtLevel ? { thoughtLevel } : {}),
        ...(content ? { content } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      sendJson(response, 201, result);
      return true;
    }
    throw new LocalApiError(405, "method_not_allowed", "Use GET or POST /v1/sessions.");
  }

  if (segments[0] !== "v1" || segments[1] !== "sessions" || !segments[2]) return false;
  const sessionId = decodePathSegment(segments[2], "sessionId");

  if (segments.length === 3) {
    if (request.method !== "GET") {
      throw new LocalApiError(405, "method_not_allowed", "Use GET /v1/sessions/:sessionId.");
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [...TARGET_FIELDS, "messageLimit", "waitMs"], "query");
    const target = parseWorkspaceTarget(query);
    const messageLimit = parseOptionalQueryInt(query.messageLimit, "messageLimit", {
      min: 1,
      max: 500,
    });
    const waitMs = parseOptionalQueryInt(query.waitMs, "waitMs", { min: 0, max: 30_000 }) ?? 0;
    const input = {
      ...target,
      sessionId,
      ...(messageLimit !== undefined ? { messageLimit } : {}),
    };
    let result = await options.backend.getSession(input);
    if (!result) {
      throw new LocalApiError(404, "session_not_found", `Session not found: ${sessionId}`);
    }
    if (waitMs > 0 && result.state === "running") {
      const deadline = Date.now() + waitMs;
      while (!request.destroyed && result.state === "running" && Date.now() < deadline) {
        await delay(Math.min(WAIT_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
        const next = await options.backend.getSession(input);
        if (!next) {
          throw new LocalApiError(404, "session_not_found", `Session not found: ${sessionId}`);
        }
        result = next;
      }
    }
    sendJson(response, 200, result);
    return true;
  }

  if (segments.length !== 4) return false;
  const action = segments[3];

  if (action === "messages") {
    if (request.method !== "POST") {
      throw new LocalApiError(
        405,
        "method_not_allowed",
        "Use POST /v1/sessions/:sessionId/messages.",
      );
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [], "query");
    const body = await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS, "content", "inputId"]);
    const target = parseWorkspaceTarget(body);
    const content = requireString(body.content, "content");
    const inputId = optionalString(body.inputId, "inputId");
    const result = await options.backend.sendMessage({
      ...target,
      sessionId,
      content,
      ...(inputId ? { inputId } : {}),
    });
    sendJson(response, 202, { ...result, accepted: true });
    return true;
  }

  if (action === "cancel") {
    if (request.method !== "POST") {
      throw new LocalApiError(
        405,
        "method_not_allowed",
        "Use POST /v1/sessions/:sessionId/cancel.",
      );
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [...TARGET_FIELDS], "query");
    const body = await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS]);
    const target = targetFromBodyOrQuery(body, query);
    await options.backend.cancelSession({ ...target, sessionId });
    sendJson(response, 200, { ok: true, sessionId });
    return true;
  }

  if (action === "model") {
    if (request.method !== "POST") {
      throw new LocalApiError(405, "method_not_allowed", "Use POST /v1/sessions/:sessionId/model.");
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [], "query");
    const body = await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS, "modelSelection", "model", "thoughtLevel"]);
    const target = parseWorkspaceTarget(body);
    const thoughtLevel = optionalString(body.thoughtLevel, "thoughtLevel");
    const modelSelection = parseModelSelection(body, thoughtLevel);
    const configOptions = await options.backend.setModel({
      ...target,
      sessionId,
      modelSelection,
    });
    sendJson(response, 200, { ok: true, sessionId, configOptions });
    return true;
  }

  if (action === "permissions") {
    if (request.method !== "POST") {
      throw new LocalApiError(
        405,
        "method_not_allowed",
        "Use POST /v1/sessions/:sessionId/permissions.",
      );
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [], "query");
    const body = await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS, "requestId", "optionId"]);
    const target = parseWorkspaceTarget(body);
    const requestId = requireString(body.requestId, "requestId");
    const optionId = requireString(body.optionId, "optionId");
    const ok = await options.backend.respondPermission({
      ...target,
      sessionId,
      requestId,
      optionId,
    });
    if (!ok) {
      throw new LocalApiError(
        409,
        "permission_not_found",
        `Pending permission option not found: ${requestId}/${optionId}`,
      );
    }
    sendJson(response, 200, { ok: true, sessionId });
    return true;
  }

  if (action === "elicitations") {
    if (request.method !== "POST") {
      throw new LocalApiError(
        405,
        "method_not_allowed",
        "Use POST /v1/sessions/:sessionId/elicitations.",
      );
    }
    const query = queryRecord(url);
    assertAllowedFields(query, [], "query");
    const body = await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS, "requestId", "action", "content"]);
    const target = parseWorkspaceTarget(body);
    const requestId = requireString(body.requestId, "requestId");
    const actionValue = requireString(body.action, "action");
    if (actionValue !== "accept" && actionValue !== "decline" && actionValue !== "cancel") {
      throw new LocalApiError(
        400,
        "invalid_request",
        '"action" must be accept, decline, or cancel.',
      );
    }
    const content = parseElicitationContent(body.content);
    const ok = await options.backend.respondElicitation({
      ...target,
      sessionId,
      requestId,
      action: actionValue,
      ...(content ? { content } : {}),
    });
    if (!ok) {
      throw new LocalApiError(
        409,
        "elicitation_not_found",
        `Pending elicitation not found: ${requestId}`,
      );
    }
    sendJson(response, 200, { ok: true, sessionId });
    return true;
  }

  return false;
}
