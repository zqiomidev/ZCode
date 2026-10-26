#!/usr/bin/env node

/**
 * 把 `prepare:remote-assets` 产出的本地 CDN 目录裁剪成“随包资源”。
 *
 * 输入：`<mock-cdn>/releases/<version>/{source-server-release.json, zcode-server-*.tar.gz}`
 * 输出：`<desktop>/bundled-remote-assets/releases/<version>/`（只含所选 target）
 *
 * 为什么必须重写 descriptor：运行时 `resolveLocalDescriptor()` 只要发现 descriptor 列出了
 * 某个 target 但归档文件缺失，就会直接抛"校验失败"，而不会回退 CDN。安装包只带 linux-x64 时
 * 若原样复制含 4 个 target 的 descriptor，连接 macOS 远端会变成一个假故障。
 * 因此这里按实际打入包内的 target 重新生成 descriptor，让它成为包内资源的唯一事实来源。
 *
 * 用法：
 *   pnpm stage:bundled-remote-assets
 *   pnpm stage:bundled-remote-assets -- --targets=linux-x64,linux-arm64
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME,
  resolveBundledRemoteAssetsRoot,
} from "./bundled-remote-assets.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const repoRoot = resolve(desktopRoot, "../..");

/** 与 `packages/shared/src/source-server/release.ts` 的常量保持一致（有单测守护）。 */
export const SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME = "source-server-release.json";

/** 默认只索引 linux-x64：覆盖绝大多数 WSL/SSH 场景，同时把包体增长控制在最小。 */
export const DEFAULT_BUNDLED_REMOTE_TARGETS = Object.freeze(["linux-x64"]);

export function parseTargets(rawValue) {
  const targets = (rawValue ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return targets.length > 0 ? [...new Set(targets)] : [...DEFAULT_BUNDLED_REMOTE_TARGETS];
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function readDescriptor(text, descriptorPath) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`[bundled-remote-assets] descriptor 不是合法 JSON: ${descriptorPath}`, {
      cause: error,
    });
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.archives)) {
    throw new Error(`[bundled-remote-assets] descriptor 结构非法: ${descriptorPath}`);
  }
  return parsed;
}

/**
 * 裁剪并复制 remote assets。
 *
 * @param {{
 *   version: string,
 *   targets?: readonly string[],
 *   sourceRoot?: string,
 *   destRoot?: string,
 *   log?: (...args: unknown[]) => void,
 * }} options
 * @returns {Promise<{ releaseDir: string, archives: Array<{ target: string, fileName: string, sizeBytes: number }>, totalBytes: number }>}
 */
export async function stageBundledRemoteAssets({
  version,
  targets = DEFAULT_BUNDLED_REMOTE_TARGETS,
  sourceRoot = join(desktopRoot, "mock-cdn"),
  destRoot = resolveBundledRemoteAssetsRoot(),
  log = console.log,
} = {}) {
  if (!version) {
    throw new Error("[bundled-remote-assets] version is required");
  }

  const sourceReleaseDir = join(sourceRoot, BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME, version);
  const descriptorPath = join(sourceReleaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME);
  if (!existsSync(descriptorPath)) {
    throw new Error(
      `[bundled-remote-assets] 缺少 ${descriptorPath}；先运行 \`pnpm prepare:remote-assets:linux\` 生成 remote assets`,
    );
  }

  const descriptor = readDescriptor(await readFile(descriptorPath, "utf8"), descriptorPath);
  if (descriptor.version !== version) {
    throw new Error(
      `[bundled-remote-assets] descriptor 版本不匹配：期望 ${version}，实际 ${String(descriptor.version)}`,
    );
  }

  const availableTargets = descriptor.archives.map((archive) => archive.target);
  const selectedArchives = [];
  const missingTargets = [];
  for (const target of targets) {
    const archive = descriptor.archives.find((candidate) => candidate.target === target);
    if (!archive) {
      missingTargets.push(target);
      continue;
    }
    selectedArchives.push(archive);
  }
  if (missingTargets.length > 0) {
    throw new Error(
      `[bundled-remote-assets] descriptor 里没有这些 target: ${missingTargets.join(", ")}；` +
        `当前可用: ${availableTargets.join(", ")}`,
    );
  }

  const destReleaseDir = join(destRoot, BUNDLED_REMOTE_ASSETS_RELEASES_DIR_NAME, version);
  await rm(destReleaseDir, { recursive: true, force: true });
  await mkdir(destReleaseDir, { recursive: true });

  let totalBytes = 0;
  const staged = [];
  for (const archive of selectedArchives) {
    const sourcePath = join(sourceReleaseDir, archive.fileName);
    if (!existsSync(sourcePath)) {
      throw new Error(`[bundled-remote-assets] 缺少归档文件: ${sourcePath}`);
    }

    // 归档是本地 staging 刚写出的产物，这里仍然重算 SHA-256：
    // 包的体积审计只看得到总大小，无法发现“文件被换过但 descriptor 没变”这类坏包。
    const [sourceStat, sourceSha256] = await Promise.all([
      stat(sourcePath),
      sha256File(sourcePath),
    ]);
    if (typeof archive.sizeBytes === "number" && sourceStat.size !== archive.sizeBytes) {
      throw new Error(
        `[bundled-remote-assets] 归档大小与 descriptor 不一致: ${archive.fileName} ` +
          `(descriptor=${archive.sizeBytes}, actual=${sourceStat.size})`,
      );
    }
    if (typeof archive.sha256 === "string" && sourceSha256 !== archive.sha256) {
      throw new Error(
        `[bundled-remote-assets] 归档 SHA-256 与 descriptor 不一致: ${archive.fileName}`,
      );
    }

    await copyFile(sourcePath, join(destReleaseDir, archive.fileName));
    totalBytes += sourceStat.size;
    staged.push({ target: archive.target, fileName: archive.fileName, sizeBytes: sourceStat.size });
    log(`[bundled-remote-assets] + ${archive.target} ${archive.fileName} (${sourceStat.size}B)`);
  }

  // 只保留已打入包内的 target，避免运行时对缺失 target 报“descriptor 校验失败”。
  const trimmedDescriptor = { ...descriptor, archives: selectedArchives };
  await writeFile(
    join(destReleaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME),
    `${JSON.stringify(trimmedDescriptor, null, 2)}\n`,
    "utf8",
  );

  log(`[bundled-remote-assets] staged ${staged.length} archive(s) into ${destReleaseDir}`);
  return { releaseDir: destReleaseDir, archives: staged, totalBytes };
}

async function readRootVersion() {
  const packageJson = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  return String(packageJson.version);
}

function parseArgs(argv) {
  const options = {
    version: undefined,
    targets: parseTargets(process.env["ZCODE_BUNDLED_REMOTE_TARGETS"]),
    sourceRoot: undefined,
    destRoot: undefined,
  };

  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      console.log(
        [
          "用法: node packages/desktop/scripts/stage-bundled-remote-assets.mjs [options]",
          "",
          "  --targets=<a,b>   打入包内的远端 target，默认 linux-x64",
          "  --version=<v>     默认取根 package.json version",
          "  --source=<dir>    默认 packages/desktop/mock-cdn",
          "  --dest=<dir>      默认 packages/desktop/bundled-remote-assets",
        ].join("\n"),
      );
      process.exit(0);
    }
    if (arg.startsWith("--targets=")) {
      options.targets = parseTargets(arg.slice("--targets=".length));
      continue;
    }
    if (arg.startsWith("--version=")) {
      options.version = arg.slice("--version=".length);
      continue;
    }
    if (arg.startsWith("--source=")) {
      options.sourceRoot = resolve(arg.slice("--source=".length));
      continue;
    }
    if (arg.startsWith("--dest=")) {
      options.destRoot = resolve(arg.slice("--dest=".length));
      continue;
    }
    throw new Error(`[bundled-remote-assets] 不支持的参数: ${arg}`);
  }

  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const version = options.version ?? (await readRootVersion());
  await stageBundledRemoteAssets({
    version,
    targets: options.targets,
    ...(options.sourceRoot ? { sourceRoot: options.sourceRoot } : {}),
    ...(options.destRoot ? { destRoot: options.destRoot } : {}),
  });
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (entryHref === import.meta.url) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 自定义错误已经带前缀，这里只给底层错误（ENOENT 等）补前缀，避免出现双前缀。
    console.error(
      message.startsWith("[bundled-remote-assets]")
        ? message
        : `[bundled-remote-assets] ${message}`,
    );
    process.exit(1);
  }
}
