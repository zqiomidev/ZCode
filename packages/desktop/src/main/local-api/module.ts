/**
 * desktop-local-api 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const desktopLocalApiModule = {
  id: "desktop-local-api",
  requires: ["client", "desktop", "rpc", "services", "shared"],
  provides: ["desktop-local-api"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
