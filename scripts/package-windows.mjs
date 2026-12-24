#!/usr/bin/env node

/**
 * Windows 安装包一键构建（面向开源/私有构建）。
 *
 * 这个入口只做三件"容易打错"的事，其余全部复用既有脚本：
 *
 * 1. 国内镜像：npm registry / Electron runtime / electron-builder binaries 三个源统一走 npmmirror，
 *    避免首次构建卡在 GitHub（远端 Node dist 默认已经是 cdn.npmmirror.com，无需覆盖）。
 * 2. 正式身份：显式注入 `ZCODE_ENV=production` + `ZCODE_PREVIEW_IDENTITY=0`。
 *    `.env*` 里没有 ZCODE_ENV，缺了它构建会静默落回 test → `ZCode Preview` + `_TEST` 后缀，
 *    并且使用测试内置 provider 配置。这两个值都是编译期常量，装完再改环境变量无效。
 * 3. 随包 remote assets：staging 出远端运行时归档并裁剪成包内资源，
 *    WSL/SSH 连接不再依赖官方 CDN（默认只打 linux-x64）。
 *
 * 用法：
 *   pnpm package:win
 *   pnpm package:win -- --arch=arm64
 *   pnpm package:win -- --remote-targets=linux-x64,linux-arm64
 *   pnpm package:win -- --skip-install --skip-remote-assets
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "./spawn-command.mjs";
import {
  resolveDesktopProductFlavor,
  resolveDesktopProductIdentity,
} from "../packages/desktop/scripts/desktop-product-identity.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const desktopRoot = join(repoRoot, "packages", "desktop");
const pnpmCommand = "pnpm";
// 与 bundle.mjs 保持同一输出目录来源，避免自定义 ZCODE_DESKTOP_DIST_DIR 时找不到产物。
const desktopDistDirName = process.env.ZCODE_DESKTOP_DIST_DIR || "dist";

const DOMESTIC_NPM_REGISTRY = "https://registry.npmmirror.com";
const DOMESTIC_ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/";
const DOMESTIC_ELECTRON_BUILDER_BINARIES_MIRROR =
  "https://registry.npmmirror.com/-/binary/electron-builder-binaries/";

const ARCH_ALIASES = new Map([
  ["x64", "x64"],
  ["amd64", "x64"],
  ["arm64", "arm64"],
  ["aarch64", "arm64"],
]);

function parseArgs(argv) {
  const options = {
    arch: process.env.ZCODE_TARGET_ARCH ?? "x64",
    remoteTargets: process.env.ZCODE_BUNDLED_REMOTE_TARGETS ?? "linux-x64",
    skipInstall: false,
    skipBuild: false,
    skipRemoteAssets: false,
    useDomesticMirrors: true,
    enableSigning: false,
    registry: undefined,
    dryRun: false,
  };

  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      console.log(
        [
          "用法: node scripts/package-windows.mjs [options]",
          "",
          "  --arch=<x64|arm64>            目标架构，默认 x64",
          "  --remote-targets=<a,b>        随包 remote assets 的远端 target，默认 linux-x64",
          "  --skip-install                不执行 pnpm install",
          "  --skip-build                  不执行 pnpm build:bootstrap",
          "  --skip-remote-assets          不 staging / 不随包 remote assets（走官方 CDN）",
          "  --sign                        保留 electron-builder 签名（需要证书 + 符号链接权限）",
          "  --no-mirror                   不使用国内镜像预设",
          "  --registry=<url>              覆盖 npm registry",
          "  --dry-run                     只打印步骤，不执行",
        ].join("\n"),
      );
      process.exit(0);
    }
    if (arg === "--skip-install") {
      options.skipInstall = true;
      continue;
    }
    if (arg === "--skip-build") {
      options.skipBuild = true;
      continue;
    }
    if (arg === "--skip-remote-assets") {
      options.skipRemoteAssets = true;
      continue;
    }
    if (arg === "--no-mirror") {
      options.useDomesticMirrors = false;
      continue;
    }
    if (arg === "--sign") {
      options.enableSigning = true;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg.startsWith("--arch=")) {
      options.arch = arg.slice("--arch=".length);
      continue;
    }
    if (arg.startsWith("--remote-targets=")) {
      options.remoteTargets = arg.slice("--remote-targets=".length);
      continue;
    }
    if (arg.startsWith("--registry=")) {
      options.registry = arg.slice("--registry=".length);
      continue;
    }
    throw new Error(`[package:win] 不支持的参数: ${arg}`);
  }

  const arch = ARCH_ALIASES.get(options.arch.trim().toLowerCase());
  if (!arch) {
    throw new Error(`[package:win] 不支持的 arch: ${options.arch}（可选 x64 / arm64）`);
  }
  options.arch = arch;
  return options;
}

function assertNodeVersion({ dryRun = false } = {}) {
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (Number.isFinite(major) && major >= 24) {
    return;
  }
  const detail = `需要 Node.js 24+，当前 ${process.versions.node}`;
  // dry-run 只打印步骤，允许在别的 Node 版本上先看计划；真正构建必须 fail-fast。
  if (dryRun) {
    console.warn(`[package:win] ${detail}（dry-run 不阻断）`);
    return;
  }
  throw new Error(`[package:win] ${detail}`);
}

/**
 * 构建期环境：身份 + 镜像。
 * 必须同时给到 install/build/staging/bundle 每一步，否则 Electron 下载、内置 provider 配置
 * 与 electron-builder 的 productName/appId 会取自不同来源。
 */
function resolveBuildEnv(options) {
  const env = {
    ...process.env,
    // 正式身份：两个轴都要显式给，缺 ZCODE_ENV 会静默变成 test + Preview。
    ZCODE_ENV: "production",
    ZCODE_PREVIEW_IDENTITY: "0",
  };

  // 本地私有构建默认关签名：不主动发现证书，避免"机器上恰好装了证书"时打包过程中弹签名/失败。
  // 注意：winCodeSign 解包失败与签名无关（无证书时签名本就被跳过），真正原因是 rcedit 走了
  // legacy toolset，已在 electron-builder.config.js 的 `toolsets.winCodeSign` 修掉。
  // 需要签名的场景用 --sign 显式打开（要求：证书 + 开发者模式或管理员权限）。
  if (options.enableSigning) {
    delete env.CSC_IDENTITY_AUTO_DISCOVERY;
  } else {
    env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  }

  if (options.useDomesticMirrors) {
    const registry = options.registry?.trim() || DOMESTIC_NPM_REGISTRY;
    env.npm_config_registry = registry;
    env.NPM_CONFIG_REGISTRY = registry;
    env.ELECTRON_MIRROR = DOMESTIC_ELECTRON_MIRROR;
    env.npm_config_electron_mirror = DOMESTIC_ELECTRON_MIRROR;
    env.ELECTRON_BUILDER_BINARIES_MIRROR = DOMESTIC_ELECTRON_BUILDER_BINARIES_MIRROR;
    env.npm_config_electron_builder_binaries_mirror = DOMESTIC_ELECTRON_BUILDER_BINARIES_MIRROR;
  } else if (options.registry?.trim()) {
    env.npm_config_registry = options.registry.trim();
    env.NPM_CONFIG_REGISTRY = options.registry.trim();
  }

  return env;
}

function assertReleaseIdentity(env) {
  const flavor = resolveDesktopProductFlavor(env);
  if (flavor !== "production") {
    throw new Error(
      `[package:win] 期望正式身份，实际 ${flavor}；请检查 ZCODE_ENV / ZCODE_PREVIEW_IDENTITY`,
    );
  }
  return resolveDesktopProductIdentity(env);
}

function buildSteps(options) {
  const steps = [];
  if (!options.skipInstall) {
    steps.push({
      label: "pnpm install",
      command: pnpmCommand,
      args: ["install", "--config.confirmModulesPurge=false"],
    });
  }
  if (!options.skipBuild) {
    steps.push({
      label: "build workspace packages",
      command: pnpmCommand,
      args: ["build:bootstrap"],
    });
  }
  if (!options.skipRemoteAssets) {
    // 只构建所选远端 target，避免打 linux-x64 时顺带产出 arm64 归档。
    steps.push({
      label: "stage remote assets (linux)",
      command: pnpmCommand,
      args: [
        "--filter",
        "@zcode/server-cli",
        "stage:remote-assets",
        "--linux",
        `--targets=${options.remoteTargets}`,
      ],
    });
    steps.push({
      label: `bundle remote assets (${options.remoteTargets})`,
      command: process.execPath,
      args: [
        join(desktopRoot, "scripts", "stage-bundled-remote-assets.mjs"),
        `--targets=${options.remoteTargets}`,
      ],
    });
  }
  steps.push({
    label: `electron-builder (win/${options.arch})`,
    command: pnpmCommand,
    args: ["bundle:desktop", "--", "--os", "win", "--arch", options.arch],
  });
  return steps;
}

function findWindowsArtifact(arch) {
  const distDir = join(desktopRoot, desktopDistDirName);
  if (!existsSync(distDir)) return null;
  const candidates = readdirSync(distDir)
    .filter((name) => name.toLowerCase().endsWith(".exe"))
    .filter((name) => name.toLowerCase().includes(`-win-${arch}`))
    .map((name) => ({
      name,
      path: join(distDir, name),
      mtimeMs: statSync(join(distDir, name)).mtimeMs,
    }))
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  return candidates[0] ?? null;
}

/**
 * 包体是最终事实：extraResources 没生效时安装包会静默回落到官方 CDN，
 * 因此打包结束后直接检查 unpacked 目录，避免“构建成功但资源没进去”。
 */
function verifyBundledRemoteAssetsInPackage(arch) {
  const rootPackageJson = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const version = String(rootPackageJson.version);
  const unpackedDirName = arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked";
  const releaseDir = join(
    desktopRoot,
    desktopDistDirName,
    unpackedDirName,
    "resources",
    "remote-assets",
    "releases",
    version,
  );
  if (!existsSync(releaseDir)) {
    throw new Error(
      `[package:win] 包内缺少 remote assets: ${releaseDir}；` +
        "如果本次就是不想随包，请加 --skip-remote-assets",
    );
  }
  console.log(`[package:win] bundled remote assets: ${releaseDir}`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  assertNodeVersion({ dryRun: options.dryRun });

  const env = resolveBuildEnv(options);
  const identity = assertReleaseIdentity(env);
  const steps = buildSteps(options);

  const mirrorLabel = options.useDomesticMirrors
    ? `domestic (${env.npm_config_registry})`
    : "system default";
  const remoteAssetsLabel = options.skipRemoteAssets ? "disabled" : options.remoteTargets;

  console.log(`[package:win] target=win/${options.arch}`);
  console.log(
    `[package:win] ZCODE_ENV=${env.ZCODE_ENV} productName=${identity.productName} appId=${identity.appId}`,
  );
  console.log(`[package:win] mirrors=${mirrorLabel}`);
  console.log(`[package:win] bundled remote assets=${remoteAssetsLabel}`);
  console.log(`[package:win] code signing=${options.enableSigning ? "enabled" : "disabled"}`);
  if (options.enableSigning) {
    console.warn(
      "[package:win] 已开启签名：需要本机存在代码签名证书，且 Windows 开发者模式或管理员权限" +
        "（winCodeSign 解包要创建符号链接，否则 7z 报 exit status 2）",
    );
  }
  console.log(`[package:win] steps: ${steps.map((step) => step.label).join(" -> ")}`);

  if (options.dryRun) {
    for (const step of steps) {
      console.log(`[package:win] dry-run: ${step.command} ${step.args.join(" ")}`);
    }
    return;
  }

  for (const step of steps) {
    const startedAt = Date.now();
    console.log(`\n[package:win] === ${step.label} ===`);
    runCommand(step.command, step.args, { cwd: repoRoot, env });
    const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`[package:win] ${step.label} done in ${elapsedSeconds}s`);
  }

  const artifact = findWindowsArtifact(options.arch);
  if (!artifact) {
    throw new Error("[package:win] 未找到 .exe 产物，请检查 electron-builder 输出");
  }
  if (/preview|_test/i.test(artifact.name)) {
    throw new Error(
      `[package:win] 产物名带 Preview/_TEST 标识（${artifact.name}），说明身份注入没有生效`,
    );
  }
  if (!options.skipRemoteAssets) {
    verifyBundledRemoteAssetsInPackage(options.arch);
  }

  console.log(`\n[package:win] artifact: ${artifact.path}`);
  console.log(
    "[package:win] 如要彻底禁止官方 CDN 回退：启动前设置 ZCODE_REMOTE_ASSET_CDN_DISABLED=1",
  );
  console.log("[package:win] 如需临时改回官方 CDN：设置 ZCODE_DISABLE_BUNDLED_REMOTE_ASSETS=1");
}

try {
  main();
} catch (error) {
  console.error(`[package:win] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
