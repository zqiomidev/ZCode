# Remote CDN Assets（独立构建产物）

CI 单独构建并发布 Linux x86-64 的 remote CDN 资源包，不再把该资源打进 Windows 安装包。

## 产物

- 构建命令：`pnpm --filter @zcode/server-cli stage:remote-assets --linux --targets=linux-x64`
- 输出目录：`packages/desktop/mock-cdn/releases/<version>/`
  - `source-server-release.json`（按 `--targets` 裁剪，只包含 `linux-x64`）
  - `zcode-server-linux-x64.tar.gz`
- CI artifact：`zcode-remote-assets-linux-x64`，内容为 `packages/desktop/mock-cdn`（保留 `releases/<version>/` 布局），可直接上传到自建 CDN 或用于离线分发。
- Tag（`v*`）push 是唯一自动构建触发条件；CI 成功后创建 GitHub Release：Windows 安装包 `.exe` 作为 Release 附件直接提供（不再压成 zip），CDN 归档与 descriptor 也以原始文件附件上传；Actions artifact 仅用于工作流内部传递。

## 边界

- Windows 安装包由 `pnpm package:win` 单独构建，只包含应用自身文件，不再打包或校验 remote assets。
- `pnpm prepare:remote-assets:linux` 未指定 `--targets` 时仍构建 `linux-x64` 与 `linux-arm64`；需要单架构时显式传 `--targets=linux-x64`。
- 桌面默认仍从官方 CDN 下载 remote assets；独立 CDN 产物用于自建 CDN、内网镜像或离线分发场景。
