# 随包 Remote Assets（免官方 CDN）

## 背景

默认情况下，Desktop 连接 WSL / SSH 远端时由 Host 先从官方 CDN 下载远端运行时归档
（`source-server-release.json` + `zcode-server-<target>.tar.gz`），再按 `local-download-upload`
上传到远端安装。私有/离线环境（内网 WSL、无外网 SSH 目标）需要把这份归档直接放进安装包。

## 方案

复用既有的"本地 CDN 根"通道（`mockCdnDir`），不新增下载、上传或安装逻辑。

包内布局与开发态 `mock-cdn` 同构：

```text
<install>/resources/remote-assets/
  releases/<version>/
    source-server-release.json
    zcode-server-linux-x64.tar.gz
```

主进程在打包态检测到该目录时，把它作为 `mockCdnDir` 下发给 Host；
`resolveSourceServerReleaseAsset()` 的 `local-download-upload` 分支随即命中本地归档，
远端安装链路不变。

## 组成

- `packages/desktop/scripts/stage-bundled-remote-assets.mjs`
  输入 `packages/desktop/mock-cdn/releases/<version>/`，复制所选 target 并**重写 descriptor**。
- `packages/desktop/scripts/bundled-remote-assets.mjs`
  路径约定与 `extraResources` 条目生成；staging 目录不存在时返回空数组。
- `packages/desktop/src/main/bundledRemoteAssets.ts`
  运行时解析 `resources/remote-assets/releases/<version>`。
- `scripts/package-windows.mjs`（`pnpm package:win`）
  一键入口：国内镜像 + 正式身份 + remote assets staging + electron-builder。

## 为什么必须重写 descriptor

`resolveLocalDescriptor()` 只要发现 descriptor 列出了某个 target 但归档文件缺失，就会直接抛
"校验失败"，不会回退 CDN。安装包只带 `linux-x64` 时若原样复制含 4 个 target 的 descriptor，
连接 macOS 远端会变成一个假故障。因此 staging 按实际打入包内的 target 重新生成 descriptor，
让它成为包内资源的唯一事实来源。

## 开关

两个开关都是运行期变量（主进程读取），不需要重新打包：

- `ZCODE_DISABLE_BUNDLED_REMOTE_ASSETS=1`：忽略包内资源，回到官方 CDN。
- `ZCODE_REMOTE_ASSET_CDN_DISABLED=1`：不下发任何 CDN 基址；包内缺目标平台时明确失败而非联网。

## 使用

```bash
# 只打 linux-x64（默认）
pnpm package:win

# WSL 同时覆盖 arm64
pnpm package:win -- --remote-targets=linux-x64,linux-arm64

# 已有 desktop/out，只要重新出包
pnpm package:win -- --skip-install --skip-build
```

产物：`packages/desktop/dist/ZCode-<version>-win-x64.exe`。

一键脚本做三件事：国内镜像（npm registry / Electron runtime / electron-builder binaries 全走
npmmirror）、正式身份（`ZCODE_ENV=production` + `ZCODE_PREVIEW_IDENTITY=0`）、remote assets
staging。**不要绕过它直接跑 `pnpm bundle:desktop`**：`.env*` 里没有 `ZCODE_ENV`，缺了它会静默
落回 test 环境 → `ZCode Preview` + `_TEST` 后缀 + 测试内置 provider 配置。这两个值都是编译期
常量，装完再改环境变量无效，只能重打。

### Windows 打包与 winCodeSign（符号链接）问题

`electron-builder.config.js` 固定了 `toolsets: { winCodeSign: "1.1.0" }`。原因：Windows 打包要用
rcedit 改写 exe 图标/版本资源，而未配置 toolsets 时会走 legacy 分支下载 `winCodeSign-2.6.0.7z`；
该归档包含 macOS 的 `libcrypto.dylib` / `libssl.dylib` 符号链接，普通 Windows 账户没有
`SeCreateSymbolicLinkPrivilege`，7z 解包以 `exit status 2` 中断整次打包。

这与代码签名无关：没有证书时签名本身已被 electron-builder 跳过（日志里的 `signing with signtool.exe`
只是无条件打印，随后 `signFile` 直接返回 false）。`CSC_IDENTITY_AUTO_DISCOVERY` 只影响证书自动发现，
不解决这个问题。固定 1.1.0 toolset 后只下载 761 kB 的 `rcedit-windows` 归档，不含任何符号链接。

脚本默认仍注入 `CSC_IDENTITY_AUTO_DISCOVERY=false`，避免机器上恰好装了证书时打包过程中触发签名。
确需正式签名时加 `--sign`，并满足：证书 + Windows“开发者模式”或管理员终端。此前的失败可能留下
半解包缓存，可清理：`%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\*`。

## GitHub Actions

`.github/workflows/windows-ci.yml` 的 `build-windows` job 在构建 Windows 安装包时一并打包
Linux x86-64 远端资源：

- 执行 `pnpm package:win -- --skip-install --remote-targets=linux-x64`，不再传
  `--skip-remote-assets`；一键脚本把 `--targets=linux-x64` 传给 remote assets staging，
  只构建并发布 `linux-x64`，不产出 `linux-arm64`。安装包内
  `resources/remote-assets/releases/<version>/` 只包含 `source-server-release.json` 与
  `zcode-server-linux-x64.tar.gz`。
- 额外上传独立 artifact `zcode-remote-assets-linux-x64`：内容为
  `packages/desktop/bundled-remote-assets/`（即裁剪后的 `releases/<version>/` 单目标 CDN 组），
  可直接用于离线分发或上传到自建 CDN；不包含 linux-arm64 或其它平台。
- Windows 安装包仍上传为 `zcode-windows-x64`（`packages/desktop/dist/*.exe`）。

## 边界

- 只覆盖默认的 `local-download-upload` 安装策略（WSL 天然如此，SSH 默认如此）。
  SSH 选择 `remote-download` 时仍要求远端能直接访问归档 URL，随包资源不参与。
- 包内没有的远端平台默认回退官方 CDN；需要"绝不联网"时叠加 `ZCODE_REMOTE_ASSET_CDN_DISABLED=1`。
- 每个 linux target 的归档包含目标 Node 运行时与 server bundle，会让安装包相应增大；
  默认只打 `linux-x64` 以控制体积（`bundles` 体积审计上限 500 MiB）。

## 验证

- `packages/desktop/test/bundledRemoteAssets.test.ts`：目录识别、开关语义、descriptor 裁剪、
  缺 target/缺 staging 的失败路径，以及与 `@zcode/shared` descriptor 文件名的契约一致性。
- 打包后手工确认：`<install>/resources/remote-assets/releases/<version>/` 存在且只含所选 target；
  断开外网后连接 WSL / SSH，仍能完成远端运行时安装。
