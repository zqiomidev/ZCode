import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type {
  DesktopLocalApiBackend,
  DesktopLocalApiConfig,
  DesktopLocalApiCreateAutomationInput,
  DesktopLocalApiLogger,
  DesktopLocalApiServerHandle,
} from "./contract.js";
import { isLoopbackOrPrivateAddress } from "./localApiAddress.js";
import { LocalApiError } from "./localApiError.js";
import {
  optionalString,
  parseBoolean,
  parseModelSelection,
  parseOptionalBoolean,
  parseOptionalInteger,
  parseOptionalModelSelection,
  parsePositiveInt,
  parseScheduleRule,
  parseTaskMode,
  parseUpdateAutomationBody,
  parseWorkspaceTarget,
  parseWorkspaceTargetFromBodyOrQuery,
  requireString,
} from "./localApiParsing.js";

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  headers?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(body);
}

function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function isAuthorized(request: IncomingMessage, expectedToken: string): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return false;
  const provided = digest(match[1].trim());
  const expected = digest(expectedToken);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new LocalApiError(413, "payload_too_large", "Request body exceeds 1 MiB.");
    }
    chunks.push(buffer);
  }
  if (total === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new LocalApiError(400, "invalid_json", "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LocalApiError(400, "invalid_body", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function decodePathSegment(segment: string, field: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new LocalApiError(400, "invalid_request", `Invalid ${field} encoding.`);
  }
  if (!decoded.trim()) {
    throw new LocalApiError(400, "invalid_request", `"${field}" is required.`);
  }
  return decoded;
}

function mapError(error: unknown): LocalApiError {
  if (error instanceof LocalApiError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && /^Invalid(?:Cron|Automation)/.test(error.name)) {
    return new LocalApiError(400, "invalid_request", message);
  }
  if (message.includes("AUTOMATION_CREATE_LIMIT_REACHED")) {
    return new LocalApiError(409, "automation_limit_reached", message);
  }
  if (/not active|not ready|unavailable|尚未初始化|未就绪/i.test(message)) {
    return new LocalApiError(503, "service_unavailable", message);
  }
  if (/not found|未找到|不存在/i.test(message)) {
    return new LocalApiError(404, "session_not_found", message);
  }
  return new LocalApiError(500, "internal_error", message);
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: { config: DesktopLocalApiConfig; backend: DesktopLocalApiBackend; version: string },
): Promise<void> {
  if (!isLoopbackOrPrivateAddress(request.socket.remoteAddress)) {
    sendError(response, 403, "forbidden", "Only loopback/private network clients are allowed.");
    return;
  }
  if (!isAuthorized(request, options.config.token)) {
    sendJson(
      response,
      401,
      { error: { code: "unauthorized", message: "Missing or invalid bearer token." } },
      { "www-authenticate": "Bearer" },
    );
    return;
  }

  const url = new URL(request.url ?? "/", "http://localhost");
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method ?? "GET";
  if (method === "OPTIONS") {
    sendError(response, 405, "method_not_allowed", "CORS preflight is not supported.");
    return;
  }

  if (pathname === "/v1/health") {
    if (method !== "GET") {
      throw new LocalApiError(405, "method_not_allowed", "Use GET /v1/health.");
    }
    sendJson(response, 200, {
      ok: true,
      service: "zcode-desktop-local-api",
      version: options.version,
    });
    return;
  }

  if (pathname === "/v1/sessions") {
    if (method === "GET") {
      const query = Object.fromEntries(url.searchParams.entries());
      const target = parseWorkspaceTarget(query);
      const limit = parsePositiveInt(query.limit, "limit", 200);
      const sessions = await options.backend.listSessions({
        ...target,
        ...(limit !== undefined ? { limit } : {}),
      });
      sendJson(response, 200, { sessions });
      return;
    }
    if (method === "POST") {
      const body = await readJsonBody(request);
      const target = parseWorkspaceTarget(body);
      const mode = parseTaskMode(body.mode);
      const model = optionalString(body.model, "model");
      const thoughtLevel = optionalString(body.thoughtLevel, "thoughtLevel");
      const content = optionalString(body.content, "content");
      const result = await options.backend.createSession({
        ...target,
        ...(mode ? { mode } : {}),
        ...(model ? { model } : {}),
        ...(thoughtLevel ? { thoughtLevel } : {}),
        ...(content ? { content } : {}),
      });
      sendJson(response, 201, result);
      return;
    }
    throw new LocalApiError(405, "method_not_allowed", "Use GET or POST /v1/sessions.");
  }

  if (pathname === "/v1/automations") {
    if (method === "GET") {
      const query = Object.fromEntries(url.searchParams.entries());
      const target = parseWorkspaceTarget(query);
      const automations = await options.backend.listAutomations(target);
      sendJson(response, 200, { automations });
      return;
    }
    if (method === "POST") {
      const body = await readJsonBody(request);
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
      const recurring = parseOptionalBoolean(body.recurring, "recurring");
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
      return;
    }
    throw new LocalApiError(405, "method_not_allowed", "Use GET or POST /v1/automations.");
  }

  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "v1" && segments[1] === "automations" && segments[2]) {
    const automationId = decodePathSegment(segments[2], "automationId");
    if (segments.length === 3) {
      if (method === "GET") {
        const query = Object.fromEntries(url.searchParams.entries());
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
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(request);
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
        return;
      }
      if (method === "DELETE") {
        const query = Object.fromEntries(url.searchParams.entries());
        const source = query.workspacePath ? query : await readJsonBody(request);
        const target = parseWorkspaceTarget(source);
        const deleted = await options.backend.deleteAutomation({ ...target, automationId });
        if (!deleted) {
          throw new LocalApiError(
            404,
            "automation_not_found",
            `Automation not found: ${automationId}`,
          );
        }
        sendJson(response, 200, { ok: true, automationId });
        return;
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
        if (method !== "POST") {
          throw new LocalApiError(
            405,
            "method_not_allowed",
            `Use POST /v1/automations/:automationId/${action}.`,
          );
        }
        const body = await readJsonBody(request);
        const target = parseWorkspaceTargetFromBodyOrQuery(body, url);
        if (action === "enabled") {
          const enabled = parseBoolean(body.enabled, "enabled");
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
          return;
        }
        if (action === "restart") {
          const ok = await options.backend.restartAutomation({ ...target, automationId });
          if (!ok) {
            throw new LocalApiError(
              404,
              "automation_not_found",
              `Automation not found: ${automationId}`,
            );
          }
          sendJson(response, 200, { ok: true, automationId });
          return;
        }
        const result = await options.backend.runAutomationNow({ ...target, automationId });
        if (!result) {
          throw new LocalApiError(
            404,
            "automation_not_found",
            `Automation not found: ${automationId}`,
          );
        }
        sendJson(response, 200, { ok: true, automationId, status: result.status });
        return;
      }
      if (action === "runs") {
        if (method !== "GET") {
          throw new LocalApiError(
            405,
            "method_not_allowed",
            "Use GET /v1/automations/:automationId/runs.",
          );
        }
        const query = Object.fromEntries(url.searchParams.entries());
        const target = parseWorkspaceTarget(query);
        const runs = await options.backend.listAutomationRuns({ ...target, automationId });
        if (runs === null) {
          throw new LocalApiError(
            404,
            "automation_not_found",
            `Automation not found: ${automationId}`,
          );
        }
        sendJson(response, 200, { runs });
        return;
      }
    }
    if (segments.length === 5 && segments[3] === "runs") {
      if (method !== "DELETE") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use DELETE /v1/automations/:automationId/runs/:runId.",
        );
      }
      const runId = decodePathSegment(segments[4] ?? "", "runId");
      const query = Object.fromEntries(url.searchParams.entries());
      const source = query.workspacePath ? query : await readJsonBody(request);
      const target = parseWorkspaceTarget(source);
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
      return;
    }
  }

  if (segments[0] === "v1" && segments[1] === "sessions" && segments[2]) {
    const sessionId = decodePathSegment(segments[2], "sessionId");
    if (segments.length === 3) {
      if (method !== "GET") {
        throw new LocalApiError(405, "method_not_allowed", "Use GET /v1/sessions/:sessionId.");
      }
      const query = Object.fromEntries(url.searchParams.entries());
      const target = parseWorkspaceTarget(query);
      const messageLimit = parsePositiveInt(query.messageLimit, "messageLimit", 200);
      const result = await options.backend.getSession({
        ...target,
        sessionId,
        ...(messageLimit !== undefined ? { messageLimit } : {}),
      });
      if (!result) {
        throw new LocalApiError(404, "session_not_found", `Session not found: ${sessionId}`);
      }
      sendJson(response, 200, result);
      return;
    }
    if (segments.length === 4 && segments[3] === "messages") {
      if (method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use POST /v1/sessions/:sessionId/messages.",
        );
      }
      const body = await readJsonBody(request);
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
      return;
    }
    if (segments.length === 4 && segments[3] === "cancel") {
      if (method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use POST /v1/sessions/:sessionId/cancel.",
        );
      }
      const body = await readJsonBody(request);
      const source =
        typeof body.workspacePath === "string"
          ? body
          : Object.fromEntries(url.searchParams.entries());
      const target = parseWorkspaceTarget(source);
      await options.backend.cancelSession({ ...target, sessionId });
      sendJson(response, 200, { ok: true, sessionId });
      return;
    }
    if (segments.length === 4 && segments[3] === "model") {
      if (method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use POST /v1/sessions/:sessionId/model.",
        );
      }
      const body = await readJsonBody(request);
      const target = parseWorkspaceTarget(body);
      const thoughtLevel = optionalString(body.thoughtLevel, "thoughtLevel");
      const modelSelection = parseModelSelection(body, thoughtLevel);
      const configOptions = await options.backend.setModel({
        ...target,
        sessionId,
        modelSelection,
      });
      sendJson(response, 200, { ok: true, sessionId, configOptions });
      return;
    }
    if (segments.length === 4 && segments[3] === "permissions") {
      if (method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use POST /v1/sessions/:sessionId/permissions.",
        );
      }
      const body = await readJsonBody(request);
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
      return;
    }
    if (segments.length === 4 && segments[3] === "elicitations") {
      if (method !== "POST") {
        throw new LocalApiError(
          405,
          "method_not_allowed",
          "Use POST /v1/sessions/:sessionId/elicitations.",
        );
      }
      const body = await readJsonBody(request);
      const target = parseWorkspaceTarget(body);
      const requestId = requireString(body.requestId, "requestId");
      const action = requireString(body.action, "action");
      if (action !== "accept" && action !== "decline" && action !== "cancel") {
        throw new LocalApiError(
          400,
          "invalid_request",
          '"action" must be accept, decline, or cancel.',
        );
      }
      let content: Record<string, unknown> | undefined;
      if (body.content !== undefined && body.content !== null) {
        if (typeof body.content !== "object" || Array.isArray(body.content)) {
          throw new LocalApiError(400, "invalid_request", '"content" must be a JSON object.');
        }
        content = body.content as Record<string, unknown>;
      }
      const ok = await options.backend.respondElicitation({
        ...target,
        sessionId,
        requestId,
        action,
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
      return;
    }
  }

  throw new LocalApiError(404, "not_found", `Unknown route: ${method} ${pathname}`);
}

export function startLocalApiServer(options: {
  config: DesktopLocalApiConfig;
  backend: DesktopLocalApiBackend;
  version: string;
  logger: DesktopLocalApiLogger;
}): Promise<DesktopLocalApiServerHandle> {
  if (!options.config.enabled) {
    return Promise.reject(new Error("local API is disabled"));
  }
  if (!options.config.token) {
    return Promise.reject(new Error("local API token is required"));
  }
  if (!isLoopbackOrPrivateAddress(options.config.host) && !isAllowedWildcard(options.config.host)) {
    return Promise.reject(new Error("local API host must be loopback/private or wildcard"));
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response, {
      config: options.config,
      backend: options.backend,
      version: options.version,
    }).catch((error: unknown) => {
      const mapped = mapError(error);
      if (mapped.status >= 500) {
        options.logger.warn(`[local-api] request failed: ${mapped.message}`);
      }
      if (!response.headersSent) {
        sendError(response, mapped.status, mapped.code, mapped.message);
      } else {
        response.end();
      }
    });
  });
  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      const port =
        typeof address === "object" && address && typeof address.port === "number"
          ? address.port
          : options.config.port;
      const urlHost = formatUrlHost(options.config.host);
      const url = `http://${urlHost}:${port}`;
      options.logger.info(`[local-api] listening on ${url}`);
      resolve({
        url,
        host: options.config.host,
        port,
        close: () =>
          new Promise<void>((closeResolve) => {
            server.close(() => closeResolve());
            server.closeAllConnections?.();
          }),
      });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: options.config.host, port: options.config.port });
  });
}

function isAllowedWildcard(host: string): boolean {
  return host === "0.0.0.0" || host === "::";
}

function formatUrlHost(host: string): string {
  if (host === "0.0.0.0") return "127.0.0.1";
  if (host === "::") return "[::1]";
  return host.includes(":") ? `[${host}]` : host;
}
