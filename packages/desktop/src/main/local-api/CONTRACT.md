# desktop-local-api

Desktop main 的本机 REST API adapter：将当前窗口 Host 的会话与定时任务能力暴露给本机其他 Agent/应用，
是后续 MCP 封装的传输层。会话状态、任务索引、定时任务定义/调度状态和运行态仍由既有 Window Host/CLI runtime 唯一拥有。

不变量：

- 仅监听 loopback/私有网段（wildcard 绑定也按来源地址过滤），不提供 Web 页面或公网入口。
- 所有路由（含 `127.0.0.1` 与 `/v1/health`）必须在路由前校验 `Authorization: Bearer <token>`。
- 每次调用通过现有 Host attachment 转发，使用 `web-remote-replayable` 语义，不新建 Host 或 runtime。
- token/配置/runtime 文件由 main adapter 独占；token 不得进入日志或响应。

完整行为与验收见 [docs/desktop/local-api.md](../../../../../docs/desktop/local-api.md)。
