import type {
  DesktopLocalApiConfig,
  DesktopLocalApiLogger,
  DesktopLocalApiServerHandle,
} from "./contract.js";
import { createDesktopLocalApiBackend } from "./localApiBackend.js";
import type { DesktopLocalApiHostServicesContext } from "./localApiBackend.js";
import {
  loadOrCreateLocalApiConfig,
  removeLocalApiRuntimeInfo,
  writeLocalApiRuntimeInfo,
} from "./localApiConfig.js";
import {
  createDesktopLocalApiHostServices,
  type DesktopLocalApiHostPortLease,
} from "./localApiHostServices.js";
import { startLocalApiServer } from "./localApiServer.js";

export type {
  DesktopLocalApiAutomationBackend,
  DesktopLocalApiAutomationIdInput,
  DesktopLocalApiBackend,
  DesktopLocalApiCancelSessionInput,
  DesktopLocalApiConfig,
  DesktopLocalApiCreateAutomationInput,
  DesktopLocalApiCreateSessionInput,
  DesktopLocalApiDeleteAutomationRunInput,
  DesktopLocalApiElicitationResponseInput,
  DesktopLocalApiGetSessionInput,
  DesktopLocalApiGetSessionResult,
  DesktopLocalApiLogger,
  DesktopLocalApiPermissionResponseInput,
  DesktopLocalApiPrimaryRootStatus,
  DesktopLocalApiProjectBackend,
  DesktopLocalApiProjectConnectionStatus,
  DesktopLocalApiProjectInfo,
  DesktopLocalApiProjectRoot,
  DesktopLocalApiRestartAutomationResult,
  DesktopLocalApiRunAutomationNowResult,
  DesktopLocalApiRuntimeInfo,
  DesktopLocalApiSendMessageInput,
  DesktopLocalApiSessionBackend,
  DesktopLocalApiSessionSnapshot,
  DesktopLocalApiSessionState,
  DesktopLocalApiSetAutomationEnabledInput,
  DesktopLocalApiSetModelInput,
  DesktopLocalApiServerHandle,
  DesktopLocalApiTaskMeta,
  DesktopLocalApiUpdateAutomationInput,
  LocalApiWorkspaceTarget,
  ResolvedLocalApiWorkspaceTarget,
} from "./contract.js";
export {
  isAllowedLocalApiBindHost,
  isLoopbackOrPrivateAddress,
  normalizeLocalApiHost,
} from "./localApiAddress.js";
export { createLocalApiToken, loadOrCreateLocalApiConfig } from "./localApiConfig.js";
export { createDesktopLocalApiBackend } from "./localApiBackend.js";
export type { DesktopLocalApiHostServicesContext } from "./localApiBackend.js";
export { startLocalApiServer } from "./localApiServer.js";

export interface StartDesktopLocalApiOptions {
  configDir: string;
  env?: Record<string, string | undefined>;
  version: string;
  logger: DesktopLocalApiLogger;
  acquireHostPort: (
    context?: DesktopLocalApiHostServicesContext,
  ) => Promise<DesktopLocalApiHostPortLease>;
}

export async function startDesktopLocalApi(
  options: StartDesktopLocalApiOptions,
): Promise<DesktopLocalApiServerHandle | null> {
  const config: DesktopLocalApiConfig = await loadOrCreateLocalApiConfig({
    configDir: options.configDir,
    env: options.env,
    logger: options.logger,
  });
  if (!config.enabled) {
    options.logger.info("[local-api] disabled by configuration");
    return null;
  }

  const backend = createDesktopLocalApiBackend({
    withServices: createDesktopLocalApiHostServices({
      acquirePort: options.acquireHostPort,
    }),
  });
  let handle: DesktopLocalApiServerHandle;
  try {
    handle = await startLocalApiServer({
      config,
      backend,
      version: options.version,
      logger: options.logger,
    });
  } catch (error) {
    options.logger.warn("[local-api] failed to start", error);
    return null;
  }

  try {
    await writeLocalApiRuntimeInfo(options.configDir, {
      host: handle.host,
      port: handle.port,
      url: handle.url,
      updatedAt: Date.now(),
    });
  } catch (error) {
    options.logger.warn("[local-api] failed to write runtime info", error);
  }

  let closed = false;
  return {
    url: handle.url,
    host: handle.host,
    port: handle.port,
    close: async () => {
      if (closed) return;
      closed = true;
      await handle.close();
      await removeLocalApiRuntimeInfo(options.configDir);
    },
  };
}
