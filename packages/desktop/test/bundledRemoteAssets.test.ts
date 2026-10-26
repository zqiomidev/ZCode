import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME } from "@zcode/shared";
import {
  bundledRemoteAssetsExtraResources,
  BUNDLED_REMOTE_ASSETS_RESOURCE_NAME,
} from "../scripts/bundled-remote-assets.mjs";
import {
  DEFAULT_BUNDLED_REMOTE_TARGETS,
  SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME as STAGING_DESCRIPTOR_FILE_NAME,
  parseTargets,
  stageBundledRemoteAssets,
} from "../scripts/stage-bundled-remote-assets.mjs";
import {
  DISABLE_BUNDLED_REMOTE_ASSETS_ENV,
  DISABLE_REMOTE_ASSET_CDN_ENV,
  isRemoteAssetCdnDisabled,
  resolveBundledRemoteAssetsDir,
} from "../src/main/bundledRemoteAssets.js";

const temporaryRoots: string[] = [];

async function createTemporaryRoot(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `zcode-${label}-`));
  temporaryRoots.push(root);
  return root;
}

function sha256(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

interface ArchiveFixture {
  target: string;
  fileName: string;
  content: Buffer;
}

async function writeReleaseFixture(options: {
  releaseDir: string;
  version: string;
  archives: ArchiveFixture[];
}): Promise<void> {
  await mkdir(options.releaseDir, { recursive: true });
  const descriptor = {
    schemaVersion: 1,
    version: options.version,
    archives: options.archives.map((archive) => ({
      target: archive.target,
      version: options.version,
      fileName: archive.fileName,
      sha256: sha256(archive.content),
      sizeBytes: archive.content.byteLength,
      urls: [archive.fileName],
    })),
  };
  await writeFile(
    join(options.releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME),
    `${JSON.stringify(descriptor, null, 2)}\n`,
    "utf8",
  );
  for (const archive of options.archives) {
    await writeFile(join(options.releaseDir, archive.fileName), archive.content);
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("bundledRemoteAssets", () => {
  it("staging 脚本使用的 descriptor 文件名与共享契约一致", () => {
    expect(STAGING_DESCRIPTOR_FILE_NAME).toBe(SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME);
  });

  it("只有当前版本目录存在时才把包内目录当成本地 CDN 根", async () => {
    const resourcesPath = await createTemporaryRoot("bundled-assets");
    const bundledRoot = join(resourcesPath, BUNDLED_REMOTE_ASSETS_RESOURCE_NAME);

    expect(resolveBundledRemoteAssetsDir({ resourcesPath, version: "1.2.3" })).toBeUndefined();

    await mkdir(join(bundledRoot, "releases", "1.2.3"), { recursive: true });
    expect(resolveBundledRemoteAssetsDir({ resourcesPath, version: "1.2.3" })).toBe(bundledRoot);
    // 版本不匹配时不能返回旧目录，否则会把上一版归档当成当前版本上传。
    expect(resolveBundledRemoteAssetsDir({ resourcesPath, version: "1.2.4" })).toBeUndefined();
  });

  it("显式关闭开关可以回退到 CDN", async () => {
    const resourcesPath = await createTemporaryRoot("bundled-assets-disable");
    await mkdir(join(resourcesPath, BUNDLED_REMOTE_ASSETS_RESOURCE_NAME, "releases", "1.2.3"), {
      recursive: true,
    });

    expect(
      resolveBundledRemoteAssetsDir({
        resourcesPath,
        version: "1.2.3",
        env: { [DISABLE_BUNDLED_REMOTE_ASSETS_ENV]: "1" },
      }),
    ).toBeUndefined();
  });

  it("CDN 关闭开关只在明确的真值下生效", () => {
    expect(isRemoteAssetCdnDisabled({})).toBe(false);
    expect(isRemoteAssetCdnDisabled({ [DISABLE_REMOTE_ASSET_CDN_ENV]: "0" })).toBe(false);
    expect(isRemoteAssetCdnDisabled({ [DISABLE_REMOTE_ASSET_CDN_ENV]: "true" })).toBe(true);
  });
});

describe("bundledRemoteAssetsExtraResources", () => {
  it("没有 staging 产物时不增加任何打包条目", async () => {
    const root = await createTemporaryRoot("bundled-assets-empty");
    expect(bundledRemoteAssetsExtraResources({ version: "1.2.3", root })).toEqual([]);
  });

  it("有 staging 产物时映射到 resources/remote-assets/releases/<version>", async () => {
    const root = await createTemporaryRoot("bundled-assets-entry");
    await mkdir(join(root, "releases", "1.2.3"), { recursive: true });

    expect(bundledRemoteAssetsExtraResources({ version: "1.2.3", root })).toEqual([
      {
        from: join(root, "releases", "1.2.3"),
        to: `${BUNDLED_REMOTE_ASSETS_RESOURCE_NAME}/releases/1.2.3`,
      },
    ]);
  });
});

describe("stageBundledRemoteAssets", () => {
  const version = "9.9.9";
  const linuxX64 = {
    target: "linux-x64",
    fileName: "zcode-server-linux-x64.tar.gz",
    content: Buffer.from("linux-x64-archive"),
  };
  const darwinArm64 = {
    target: "darwin-arm64",
    fileName: "zcode-server-darwin-arm64.tar.gz",
    content: Buffer.from("darwin-arm64-archive"),
  };

  it("默认只打 linux-x64", () => {
    expect([...DEFAULT_BUNDLED_REMOTE_TARGETS]).toEqual(["linux-x64"]);
    expect(parseTargets("")).toEqual(["linux-x64"]);
    expect(parseTargets(" linux-x64 , linux-arm64 ")).toEqual(["linux-x64", "linux-arm64"]);
  });

  it("只复制选中 target，并重写 descriptor 丢掉未打进去的 target", async () => {
    const sourceRoot = await createTemporaryRoot("stage-source");
    const destRoot = await createTemporaryRoot("stage-dest");
    const releaseDir = join(sourceRoot, "releases", version);
    await writeReleaseFixture({ releaseDir, version, archives: [linuxX64, darwinArm64] });

    const result = await stageBundledRemoteAssets({
      version,
      targets: ["linux-x64"],
      sourceRoot,
      destRoot,
      log: () => undefined,
    });

    expect(result.archives.map((archive) => archive.target)).toEqual(["linux-x64"]);
    expect(result.totalBytes).toBe(linuxX64.content.byteLength);

    const stagedDescriptor = JSON.parse(
      await readFile(join(result.releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME), "utf8"),
    );
    // 缺 target 会让运行时 resolveLocalDescriptor 直接抛校验错误，所以 descriptor 必须一起裁剪。
    expect(stagedDescriptor.version).toBe(version);
    expect(stagedDescriptor.archives.map((archive: { target: string }) => archive.target)).toEqual([
      "linux-x64",
    ]);
    const stagedArchive = await readFile(join(result.releaseDir, linuxX64.fileName));
    expect(sha256(stagedArchive)).toBe(sha256(linuxX64.content));
  });

  it("descriptor 缺少请求的 target 时明确失败", async () => {
    const sourceRoot = await createTemporaryRoot("stage-missing-target");
    const destRoot = await createTemporaryRoot("stage-missing-target-dest");
    const releaseDir = join(sourceRoot, "releases", version);
    await writeReleaseFixture({ releaseDir, version, archives: [linuxX64] });

    await expect(
      stageBundledRemoteAssets({
        version,
        targets: ["linux-arm64"],
        sourceRoot,
        destRoot,
        log: () => undefined,
      }),
    ).rejects.toThrow(/linux-arm64/);
  });

  it("没有 staging 产物时提示先跑 remote assets 准备", async () => {
    const sourceRoot = await createTemporaryRoot("stage-empty-source");
    const destRoot = await createTemporaryRoot("stage-empty-dest");

    await expect(
      stageBundledRemoteAssets({
        version,
        targets: ["linux-x64"],
        sourceRoot,
        destRoot,
        log: () => undefined,
      }),
    ).rejects.toThrow(/prepare:remote-assets:linux/);
  });
});
