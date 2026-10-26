/**
 * 随包 remote assets 的路径约定（打包期唯一来源）。
 *
 * 目录布局刻意与开发态 `mock-cdn` 完全同构：
 *
 *   bundled-remote-assets/releases/<version>/source-server-release.json
 *   bundled-remote-assets/releases/<version>/zcode-server-<target>.tar.gz
 *
 * 因此主进程可以直接把这个目录当成 `mockCdnDir` 使用（见
 * `src/main/bundledRemoteAssets.ts`），运行时不需要新增任何下载/安装逻辑：
 * WSL / SSH 仍然走既有的 local-download-upload 链路，只是资源来源从官方 CDN 变成安装包内文件。
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 仓库内的 staging 目录（不进 git，不参与普通构建）。 */
const BUNDLED_REMOTE_ASSETS_DIR_NAME = "bundled-remote-assets";

/** 安装包 resources 下的目录名，主进程按这个名字解析。 */
export const BUNDLED_REMOTE_ASSETS_RESOURCE_NAME = "remote-assets";

/** 本地 CDN 根的子目录名，与开发态 mock-cdn 的 `releases/<version>` 保持一致。 */
export const BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME = "releases";

export function resolveBundledRemoteAssetsRoot() {
  return resolve(desktopRoot, BUNDLED_REMOTE_ASSETS_DIR_NAME);
}

/**
 * 生成 electron-builder `extraResources` 条目。
 *
 * staging 目录不存在时返回空数组：没有执行 staging 的构建（CI、日常打包）
 * 完全不受影响，包内也不会多出任何 remote 资源。
 */
export function bundledRemoteAssetsExtraResources({
  version,
  root = resolveBundledRemoteAssetsRoot(),
} = {}) {
  if (!version) {
    throw new Error("[bundled-remote-assets] version is required");
  }

  const releaseDir = resolve(root, BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME, version);
  if (!existsSync(releaseDir)) {
    return [];
  }

  return [
    {
      from: releaseDir,
      to: `${BUNDLED_REMOTE_ASSETS_RESOURCE_NAME}/${BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME}/${version}`,
    },
  ];
}
