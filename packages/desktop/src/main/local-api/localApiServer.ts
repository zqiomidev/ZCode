import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type {
  DesktopLocalApiBackend,
  DesktopLocalApiConfig,
  DesktopLocalApiLogger,
  DesktopLocalApiServerHandle,
} from "./contract.js";
import { isLoopbackOrPrivateAddress } from "./localApiAddress.js";
import { handleAutomationRoutes } from "./localApiAutomationRoutes.js";
import { mapLocalApiError } from "./localApiErrorMapping.js";
import { isAuthorized, queryRecord, sendError, sendJson } from "./localApiHttp.js";
import { LocalApiError } from "./localApiError.js";
import { paginate } from "./localApiPagination.js";
import { assertAllowedFields, parsePaginationQuery } from "./localApiParsing.js";
import { handleSessionRoutes } from "./localApiSessionRoutes.js";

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
    assertAllowedFields(queryRecord(url), [], "query");
    sendJson(response, 200, {
      ok: true,
      service: "zcode-desktop-local-api",
      version: options.version,
    });
    return;
  }

  if (pathname === "/v1/projects") {
    if (method !== "GET") {
      throw new LocalApiError(405, "method_not_allowed", "Use GET /v1/projects.");
    }
    const query = queryRecord(url);
    assertAllowedFields(query, ["limit", "cursor"], "query");
    const pagination = parsePaginationQuery(query);
    const projects = await options.backend.listProjects();
    const page = paginate(projects, pagination);
    sendJson(response, 200, {
      projects: page.items,
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    });
    return;
  }

  const segments = pathname.split("/").filter(Boolean);
  if (
    await handleSessionRoutes(request, response, url, pathname, segments, {
      backend: options.backend,
    })
  ) {
    return;
  }
  if (
    await handleAutomationRoutes(request, response, url, pathname, segments, {
      backend: options.backend,
    })
  ) {
    return;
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
      const mapped = mapLocalApiError(error);
      if (mapped.status >= 500) {
        const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        options.logger.warn(`[local-api] request failed (${mapped.code}): ${detail}`);
      }
      if (!response.headersSent) {
        sendError(response, mapped.status, mapped.code, mapped.message, mapped.details);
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
