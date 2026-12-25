import type { IncomingMessage, ServerResponse } from "node:http";
import type { DesktopLocalApiBackend, DesktopLocalApiCreateAutomationInput } from "./contract.js";
import { decodePathSegment, queryRecord, readJsonBody, sendJson } from "./localApiHttp.js";
import { LocalApiError } from "./localApiError.js";
import { paginate } from "./localApiPagination.js";
import {
  assertAllowedFields,
  hasWorkspaceSelector,
  optionalString,
  parseOptionalBoolean,
  parseOptionalInteger,
  parseOptionalModelSelection,
  parsePaginationQuery,
  parseScheduleRule,
  parseTaskMode,
  parseUpdateAutomationBody,
  parseWorkspaceTarget,
  requireString,
} from "./localApiParsing.js";

const TARGET_FIELDS = ["workspacePath", "workspaceIdentity", "projectId"] as const;

function targetFromBodyOrQuery(
  body: Record<string, unknown>,
  query: Record<string, string>,
): ReturnType<typeof parseWorkspaceTarget> {
  return parseWorkspaceTarget(hasWorkspaceSelector(body) ? body : query);
}

export async function handleAutomationRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  pathname: string,
  segments: string[],
  options: { backend: DesktopLocalApiBackend },
): Promise<boolean> {
  if (pathname === "/v1/automations") {
    if (request.method === "GET") {
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS, "limit", "cursor"], "query");
      const target = parseWorkspaceTarget(query);
      const pagination = parsePaginationQuery(query);
      const automations = await options.backend.listAutomations(target);
      const page = paginate(automations, pagination);
      sendJson(response, 200, {
        automations: page.items,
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
        "title",
        "prompt",
        "cronExpr",
        "relativeDelayMinutes",
        "scheduleRule",
        "modelSelection",
        "model",
        "thoughtLevel",
        "mode",
        "recurring",
        "maxRuns",
        "endAt",
      ]);
      const target = parseWorkspaceTarget(body);
      const title = requireString(body.title, "title");
      const prompt = requireString(body.prompt, "prompt");
      const cronExpr = optionalString(body.cronExpr, "cronExpr");
      const relativeDelayMinutes = parseOptionalInteger(
        body.relativeDelayMinutes,
        "relativeDelayMinutes",
        { min: 1, max: 525_600 },
      );
      const scheduleRule =
        body.scheduleRule === undefined || body.scheduleRule === null
          ? undefined
          : parseScheduleRule(body.scheduleRule);
      if (!cronExpr && relativeDelayMinutes === undefined && !scheduleRule) {
        throw new LocalApiError(
          400,
          "invalid_request",
          '"cronExpr", "relativeDelayMinutes", or "scheduleRule" is required.',
        );
      }
      const modelSelection = parseOptionalModelSelection(body);
      const mode = parseTaskMode(body.mode);
      const parsedRecurring = parseOptionalBoolean(body.recurring, "recurring");
      const recurring = parsedRecurring ?? (relativeDelayMinutes !== undefined ? false : undefined);
      const maxRuns = parseOptionalInteger(body.maxRuns, "maxRuns", { min: 1 });
      const endAt = parseOptionalInteger(body.endAt, "endAt", { min: 0 });
      const input: DesktopLocalApiCreateAutomationInput = {
        ...target,
        title,
        prompt,
        // 相对延迟与 scheduleRule 由服务层生成权威调度规则；缺少 cronExpr 时只提供兼容占位。
        cronExpr: cronExpr ?? "0 0 * * *",
        ...(relativeDelayMinutes !== undefined ? { relativeDelayMinutes } : {}),
        ...(scheduleRule ? { scheduleRule } : {}),
        ...(modelSelection ? { modelSelection } : {}),
        ...(mode ? { mode } : {}),
        ...(recurring !== undefined ? { recurring } : {}),
        ...(maxRuns !== undefined ? { maxRuns } : {}),
        ...(endAt !== undefined ? { endAt } : {}),
      };
      const automation = await options.backend.createAutomation(input);
      sendJson(response, 201, { automation });
      return true;
    }
    throw new LocalApiError(405, "method_not_allowed", "Use GET or POST /v1/automations.");
  }

  if (segments[0] !== "v1" || segments[1] !== "automations" || !segments[2]) return false;
  const automationId = decodePathSegment(segments[2], "automationId");

  if (segments.length === 3) {
    if (request.method === "GET") {
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS], "query");
      const target = parseWorkspaceTarget(query);
      const automation = await options.backend.getAutomation({ ...target, automationId });
      if (!automation) {
        throw new LocalApiError(
          404,
          "automation_not_found",
          `Automation not found: ${automationId}`,
        );
      }
      sendJson(response, 200, { automation });
      return true;
    }
    if (request.method === "PATCH") {
      const query = queryRecord(url);
      assertAllowedFields(query, [], "query");
      const body = await readJsonBody(request);
      assertAllowedFields(body, [
        ...TARGET_FIELDS,
        "title",
        "cronExpr",
        "prompt",
        "modelSelection",
        "mode",
        "recurring",
        "maxRuns",
        "endAt",
        "scheduleRule",
        "scheduleEditedByUser",
      ]);
      const input = parseUpdateAutomationBody(body, automationId);
      const automation = await options.backend.updateAutomation(input);
      if (!automation) {
        throw new LocalApiError(
          404,
          "automation_not_found",
          `Automation not found: ${automationId}`,
        );
      }
      sendJson(response, 200, { automation });
      return true;
    }
    if (request.method === "DELETE") {
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS], "query");
      const body = hasWorkspaceSelector(query) ? {} : await readJsonBody(request);
      assertAllowedFields(body, [...TARGET_FIELDS]);
      const target = targetFromBodyOrQuery(body, query);
      const deleted = await options.backend.deleteAutomation({ ...target, automationId });
      if (!deleted) {
        throw new LocalApiError(
          404,
          "automation_not_found",
          `Automation not found: ${automationId}`,
        );
      }
      sendJson(response, 200, { ok: true, automationId });
      return true;
    }
    throw new LocalApiError(
      405,
      "method_not_allowed",
      "Use GET, PATCH, or DELETE /v1/automations/:automationId.",
    );
  }

  if (segments.length === 4) {
    const action = segments[3];
    if (action === "enabled" || action === "restart" || action === "run") {
      if (request.method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          `Use POST /v1/automations/:automationId/${action}.`,
        );
      }
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS], "query");
      const body = await readJsonBody(request);
      assertAllowedFields(
        body,
        action === "enabled" ? [...TARGET_FIELDS, "enabled"] : [...TARGET_FIELDS],
      );
      const target = targetFromBodyOrQuery(body, query);
      if (action === "enabled") {
        const enabled = parseOptionalBoolean(body.enabled, "enabled");
        if (enabled === undefined) {
          throw new LocalApiError(400, "invalid_request", '"enabled" is required.');
        }
        const ok = await options.backend.setAutomationEnabled({
          ...target,
          automationId,
          enabled,
        });
        if (!ok) {
          throw new LocalApiError(
            404,
            "automation_not_found",
            `Automation not found: ${automationId}`,
          );
        }
        sendJson(response, 200, { ok: true, automationId, enabled });
        return true;
      }
      if (action === "restart") {
        const result = await options.backend.restartAutomation({ ...target, automationId });
        if (result === "not_found") {
          throw new LocalApiError(
            404,
            "automation_not_found",
            `Automation not found: ${automationId}`,
          );
        }
        if (result === "not_failed") {
          throw new LocalApiError(
            409,
            "automation_not_failed",
            `Automation is not in failed state: ${automationId}`,
          );
        }
        sendJson(response, 200, { ok: true, automationId });
        return true;
      }
      const result = await options.backend.runAutomationNow({ ...target, automationId });
      if (!result) {
        throw new LocalApiError(
          404,
          "automation_not_found",
          `Automation not found: ${automationId}`,
        );
      }
      sendJson(response, 200, {
        ok: true,
        automationId,
        status: result.status,
        ...(result.runId ? { runId: result.runId } : {}),
        ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      });
      return true;
    }
    if (action === "runs") {
      if (request.method !== "GET") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use GET /v1/automations/:automationId/runs.",
        );
      }
      const query = queryRecord(url);
      assertAllowedFields(query, [...TARGET_FIELDS, "limit", "cursor"], "query");
      const target = parseWorkspaceTarget(query);
      const pagination = parsePaginationQuery(query);
      const runs = await options.backend.listAutomationRuns({ ...target, automationId });
      if (runs === null) {
        throw new LocalApiError(
          404,
          "automation_not_found",
          `Automation not found: ${automationId}`,
        );
      }
      const page = paginate(runs, pagination);
      sendJson(response, 200, {
        runs: page.items,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      });
      return true;
    }
    return false;
  }

  if (segments.length === 5 && segments[3] === "runs") {
    if (request.method !== "DELETE") {
      throw new LocalApiError(
        405,
        "method_not_allowed",
        "Use DELETE /v1/automations/:automationId/runs/:runId.",
      );
    }
    const runId = decodePathSegment(segments[4] ?? "", "runId");
    const query = queryRecord(url);
    assertAllowedFields(query, [...TARGET_FIELDS], "query");
    const body = hasWorkspaceSelector(query) ? {} : await readJsonBody(request);
    assertAllowedFields(body, [...TARGET_FIELDS]);
    const target = targetFromBodyOrQuery(body, query);
    const deleted = await options.backend.deleteAutomationRun({
      ...target,
      automationId,
      runId,
    });
    if (!deleted) {
      throw new LocalApiError(
        404,
        "automation_run_not_found",
        `Automation run not found: ${runId}`,
      );
    }
    sendJson(response, 200, { ok: true, automationId, runId });
    return true;
  }

  return false;
}
