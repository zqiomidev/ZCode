# desktop-local-api

Desktop main 的本机 REST API adapter：将当前窗口 Host 的项目、会话与定时任务能力暴露给本机其他 Agent/应用，
是后续 MCP 封装的传输层。项目归属、会话状态、任务索引、定时任务定义/调度状态和运行态仍由既有
ProjectService/Window Host/CLI runtime 唯一拥有。

不变量：

- 仅监听 loopback/私有网段（wildcard 绑定也按来源地址过滤），不提供 Web 页面或公网入口。
- 所有路由（含 `127.0.0.1` 与 `/v1/health`）必须在路由前校验 `Authorization: Bearer <token>`。
- 本机会话复用当前窗口 Host 的 `local` scope attachment；远程 workspace（SSH/WSL/Docker/Server）
  会话管理复用当前窗口已连接的 remote logical session，未打开时在来源在线且解析到远程项目时复用
  既有项目导航链路准备 mobile-only session，再建立 remote scope attachment；不新建 Host、独立远程连接
  或 runtime。来源离线/无法准备返回 503 `remote_workspace_unavailable`。定时任务仍仅支持本机 workspace。
- 每次调用通过现有 Host attachment 转发，使用 `web-remote-replayable` 语义，不新建 Host 或 runtime。
- token/配置/runtime 文件由 main adapter 独占；token 不得进入日志或响应。
- 错误以稳定 `code` 与 HTTP 4xx/5xx 表达，优先使用底层结构化 reasonCode；5xx 响应不透传内部原文。
- 会话创建可用 `idempotencyKey` 走 V4 createSession 幂等命令与 Host 创建回执；会话归属、项目解析与
  请求校验只在本 adapter 层完成，不维护第二份业务状态。

完整行为与验收见 [docs/desktop/local-api.md](../../../../../docs/desktop/local-api.md)。
