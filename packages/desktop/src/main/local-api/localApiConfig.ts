import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  DesktopLocalApiConfig,
  DesktopLocalApiLogger,
  DesktopLocalApiRuntimeInfo,
} from "./contract.js";
import { isAllowedLocalApiBindHost, normalizeLocalApiHost } from "./localApiAddress.js";

const CONFIG_FILE_NAME = "local-api.json";
const RUNTIME_FILE_NAME = "local-api.runtime.json";

export function createLocalApiToken(): string {
  return randomBytes(32).toString("base64url");
}

function parsePort(value: unknown, source: string): number {
  const port =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid local API port from ${source}`);
  }
  return port;
}

function parseEnabled(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "1" || normalized === "true") return true;
    if (normalized === "0" || normalized === "false") return false;
  }
  return fallback;
}

function normalizeConfig(raw: unknown, source: string): DesktopLocalApiConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`invalid local API config from ${source}`);
  }
  const record = raw as Record<string, unknown>;
  const enabled = parseEnabled(record.enabled, true);
  const host = normalizeLocalApiHost(
    typeof record.host === "string" && record.host.trim() ? record.host : "127.0.0.1",
  );
  if (!isAllowedLocalApiBindHost(host)) {
    throw new Error(`local API host "${host}" is not loopback/private`);
  }
  const port = parsePort(record.port ?? 0, source);
  const token = typeof record.token === "string" ? record.token.trim() : "";
  if (enabled && !token) {
    throw new Error(`local API token is required from ${source}`);
  }
  return { enabled, host, port, token };
}

async function writePrivateJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    await chmod(filePath, 0o600).catch(() => {});
  }
}

export async function loadOrCreateLocalApiConfig(options: {
  configDir: string;
  env?: Record<string, string | undefined>;
  logger: DesktopLocalApiLogger;
}): Promise<DesktopLocalApiConfig> {
  const env = options.env ?? process.env;
  const envEnabled = env.ZCODE_LOCAL_API_ENABLED?.trim();
  if (envEnabled === "0" || envEnabled?.toLowerCase() === "false") {
    return { enabled: false, host: "127.0.0.1", port: 0, token: "" };
  }

  await mkdir(options.configDir, { recursive: true });
  const configPath = join(options.configDir, CONFIG_FILE_NAME);
  let rawConfig: unknown;
  try {
    const content = await readFile(configPath, "utf8");
    rawConfig = JSON.parse(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    rawConfig = {
      enabled: true,
      host: "127.0.0.1",
      port: 0,
      token: createLocalApiToken(),
    };
    await writePrivateJson(configPath, rawConfig);
    options.logger.info(`[local-api] created config at ${configPath}`);
  }

  const fileConfig = normalizeConfig(rawConfig, configPath);
  const hostOverride = env.ZCODE_LOCAL_API_HOST?.trim();
  const envConfig = normalizeConfig(
    {
      enabled: parseEnabled(envEnabled, fileConfig.enabled),
      host: hostOverride || fileConfig.host,
      port: env.ZCODE_LOCAL_API_PORT?.trim() ? env.ZCODE_LOCAL_API_PORT : fileConfig.port,
      token: env.ZCODE_LOCAL_API_TOKEN?.trim() || fileConfig.token,
    },
    "environment",
  );
  return envConfig;
}

export async function writeLocalApiRuntimeInfo(
  configDir: string,
  info: DesktopLocalApiRuntimeInfo,
): Promise<string> {
  await mkdir(configDir, { recursive: true });
  const filePath = join(configDir, RUNTIME_FILE_NAME);
  await writePrivateJson(filePath, info);
  return filePath;
}

export async function removeLocalApiRuntimeInfo(configDir: string): Promise<void> {
  await rm(join(configDir, RUNTIME_FILE_NAME), { force: true }).catch(() => {});
}
