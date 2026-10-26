import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * 随包 remote assets 的运行时解析（主进程唯一入口）。
 *
 * 打包期由 `scripts/stage-bundled-remote-assets.mjs` 把远端运行时归档写进
 * `bundled-remote-assets/releases/<version>/`，electron-builder 再把它映射到
 * `resources/remote-assets/releases/<version>/`。这里的目录形状与开发态 `mock-cdn`
 * 完全一致，所以只需要把它当 `mockCdnDir` 下发，deploy/resolver 侧不需要任何改动。
 */
export const BUNDLED_REMOTE_ASSETS_RESOURCE_NAME = "remote-assets";

/** 显式关闭随包资源（回退到 CDN）。 */
export const DISABLE_BUNDLED_REMOTE_ASSETS_ENV = "ZCODE_DISABLE_BUNDLED_REMOTE_ASSETS";

/**
 * 显式关闭官方 CDN：不再向 Host 下发任何 CDN 基址。
 * 此时若包内缺少目标平台归档，连接会明确失败，而不是静默走官方 CDN。
 */
export const DISABLE_REMOTE_ASSET_CDN_ENV = "ZCODE_REMOTE_ASSET_CDN_DISABLED";

interface BundledRemoteAssetsOptions {
  resourcesPath: string;
  version: string;
  env?: NodeJS.ProcessEnv;
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

/**
 * 返回可直接作为 `mockCdnDir` 的目录；未随包或当前版本目录缺失时返回 undefined。
 * 只在版本目录存在时返回，避免给 Host 一个必然 404 的路径去遮蔽 CDN/cache 回退。
 */
export function resolveBundledRemoteAssetsDir(
  options: BundledRemoteAssetsOptions,
): string | undefined {
  if (isTruthyEnvFlag(options.env?.[DISABLE_BUNDLED_REMOTE_ASSETS_ENV])) {
    return undefined;
  }

  const bundledRoot = join(options.resourcesPath, BUNDLED_REMOTE_ASSETS_RESOURCE_NAME);
  const releaseDir = join(bundledRoot, "releases", options.version);
  return existsSync(releaseDir) ? bundledRoot : undefined;
}

export function isRemoteAssetCdnDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvFlag(env[DISABLE_REMOTE_ASSET_CDN_ENV]);
}
