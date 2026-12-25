import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { modelSelectionSchema, parseModelPickerValue, type ModelSelection } from "@zcode/shared";
import type {
  DesktopLocalApiBackend,
  DesktopLocalApiConfig,
  DesktopLocalApiLogger,
  DesktopLocalApiServerHandle,
} from "./contract.js";
import { isLoopbackOrPrivateAddress } from "./localApiAddress.js";

const MAX_BODY_BYTES = 1024 * 1024;
const TASK_MODES = new Set([
  "default",
  "yolo",
  "guarded",
  "plan",
  "edit",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "autoEdit",
  "build",
]);

class LocalApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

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

function requireString(
  value: unknown,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  if (typeof value !== "string") {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a string.`);
  }
  const trimmed = value.trim();
  if (!options.allowEmpty && !trimmed) {
    throw new LocalApiError(400, "invalid_request", `"${field}" is required.`);
  }
  return trimmed;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a string.`);
  }
  return value.trim() || undefined;
}

function parsePositiveInt(value: unknown, field: string, max?: number): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new LocalApiError(400, "invalid_request", `"${field}" must be a positive integer.`);
  }
  return max !== undefined ? Math.min(parsed, max) : parsed;
}

function parseWorkspaceTarget(source: Record<string, unknown>) {
  const workspacePath = requireString(source.workspacePath, "workspacePath");
  const workspaceIdentity = optionalString(source.workspaceIdentity, "workspaceIdentity");
  return {
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  };
}

function parseTaskMode(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !TASK_MODES.has(value)) {
    throw new LocalApiError(400, "invalid_request", `"mode" is not a supported task mode.`);
  }
  return value as Parameters<DesktopLocalApiBackend["createSession"]>[0]["mode"];
}

function parseModelSelection(
  body: Record<string, unknown>,
  thoughtLevel: string | undefined,
): ModelSelection {
  const hasStructured =
    body.modelSelection !== undefined && body.modelSelection !== null;
  const hasModelString = body.model !== undefined && body.model !== null;
  if (hasStructured && (hasModelString || thoughtLevel !== undefined)) {
    throw new LocalApiError(
      400,
      "invalid_request",
      'Use either "modelSelection" or "model"/"thoughtLevel", not both.',
    );
  }

  let selection: ModelSelection;
  if (hasStructured) {
    const parsed = modelSelectionSchema.safeParse(body.modelSelection);
    if (!parsed.success) {
      throw new LocalApiError(
        400,
        "invalid_request",
        `"modelSelection" is invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    selection = parsed.data;
  } else {
    const model = requireString(body.model, "model");
    try {
      selection = parseModelPickerValue(model);
    } catch (error) {
      throw new LocalApiError(
        400,
        "invalid_request",
        error instanceof Error ? error.message : "Invalid model.",
      );
    }
  }

  if (thoughtLevel !== undefined) {
    selection = {
      ...selection,
      options: { ...(selection.options ?? {}), reasoningLevel: thoughtLevel },
    };
  }
  return selection;
}

function decodeSessionId(segment: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new LocalApiError(400, "invalid_request", "Invalid session id encoding.");
  }
  if (!decoded.trim()) {
    throw new LocalApiError(400, "invalid_request", '"sessionId" is required.');
  }
  return decoded;
}

function mapError(error: unknown): LocalApiError {
  if (error instanceof LocalApiError) return error;
  const message = error instanceof Error ? error.message : String(error);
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

  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "v1" && segments[1] === "sessions" && segments[2]) {
    const sessionId = decodeSessionId(segments[2]);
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
        throw new LocalApiError(409, "elicitation_not_found", `Pending elicitation not found: ${requestId}`);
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
