# Desktop Local REST API

桌面端暴露会话能力的本机 REST API，供本机其他 Agent/应用调用，后续可再封装为 MCP。

## 目标与边界

- 仅 Desktop main 进程提供；不是 `zcode --web`，不启动 Web/Server runtime，不提供浏览器页面。
- 调用复用当前桌面窗口唯一的 Window Host 服务面（`web-remote-replayable` attachment），
  不新建 Host、Agent runtime 或会话状态所有者。
- 默认监听 `127.0.0.1`（自动端口），也支持在配置中绑定私有局域网地址；拒绝公网绑定和公网来源。
- 不依赖 ZCode 账号登录、JWT、Relay V2 或设备注册。
- 所有请求（包括 `127.0.0.1` 和 `/v1/health`）必须携带 `Authorization: Bearer <token>`。
  禁止 query/cookie token 和无鉴权本机白名单。

## 配置

默认配置文件：`{dataBaseDir}/.zcode/v2/local-api.json`，首次启动自动生成（权限 0600）：

```json
{
  "enabled": true,
  "host": "127.0.0.1",
  "port": 0,
  "token": "<generated>"
}
```

- `port: 0` 表示系统分配端口，实际端口写入同目录 `local-api.runtime.json`；也可配置固定端口。
- 环境变量覆盖：`ZCODE_LOCAL_API_ENABLED=0|1`、`ZCODE_LOCAL_API_HOST`、`ZCODE_LOCAL_API_PORT`、
  `ZCODE_LOCAL_API_TOKEN`。
- 地址只允许 loopback、RFC1918 私有网段、IPv6 ULA/link-local，或 wildcard（`0.0.0.0`/`::`）；
  wildcard 监听时仍按请求来源地址做 loopback/私有网段过滤。
- token 缺失或非法配置时 fail-closed，不启动服务并记录警告（不记录 token）。

## 状态与生命周期

- 配置与运行时文件由 Desktop main 的本地 API adapter 独占；Host 只提供既有服务。
- 每次 API 调用临时向当前窗口 Host 建立本地 attachment，调用结束立即释放；
  窗口/Host 尚未就绪或应用退出时返回 503 / 停止监听。
- 无界面创建会话使用 `deferPersistenceUntilFirstPrompt`：空会话在首次输入接纳时统一持久化
  session 主记录，避免 `session_input` 外键早于主记录写入。
- 请求不持久化会话状态；会话、任务和运行态仍由既有 Host/CLI runtime 唯一拥有。
- 外部客户端统一使用 `web-remote-replayable` 语义，不改变桌面 `desktop-continuous` 主链路。

## REST 协议

所有响应均为 JSON；错误统一为 `{ "error": { "code": string, "message": string } }`。

| 方法与路径                                                                                 | 说明                                                |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `GET /v1/health`                                                                           | 健康检查                                            |
| `GET /v1/sessions?workspacePath=...&workspaceIdentity=...&limit=...`                       | 列出工作区任务/会话                                 |
| `POST /v1/sessions`                                                                        | 创建会话；可同时携带 `content` 发送首条消息         |
| `GET /v1/sessions/:sessionId?workspacePath=...&workspaceIdentity=...&messageLimit=...`     | 读取会话快照与是否运行中                            |
| `POST /v1/sessions/:sessionId/messages`                                                    | 发送消息到已有会话（先恢复会话再提交）              |
| `POST /v1/sessions/:sessionId/cancel`                                                      | 停止当前生成                                        |
| `POST /v1/sessions/:sessionId/model`                                                       | 切换会话模型与思考档位                              |
| `POST /v1/sessions/:sessionId/permissions`                                                 | 应答快照中 `runtime.pendingPermissions` 的权限请求  |
| `POST /v1/sessions/:sessionId/elicitations`                                                | 应答快照中 `runtime.pendingElicitations` 的提问请求 |
| `GET /v1/automations?workspacePath=...&workspaceIdentity=...`                              | 列出工作区定时任务                                  |
| `POST /v1/automations`                                                                     | 创建定时任务                                        |
| `GET /v1/automations/:automationId?workspacePath=...&workspaceIdentity=...`                | 读取定时任务                                        |
| `PATCH /v1/automations/:automationId`                                                      | 修改定时任务                                        |
| `DELETE /v1/automations/:automationId?workspacePath=...&workspaceIdentity=...`             | 删除定时任务                                        |
| `POST /v1/automations/:automationId/enabled`                                               | 暂停/恢复定时任务                                   |
| `POST /v1/automations/:automationId/restart`                                               | 重启失败定时任务                                    |
| `POST /v1/automations/:automationId/run`                                                   | 立即运行定时任务                                    |
| `GET /v1/automations/:automationId/runs?workspacePath=...&workspaceIdentity=...`           | 列出运行历史                                        |
| `DELETE /v1/automations/:automationId/runs/:runId?workspacePath=...&workspaceIdentity=...` | 删除单条运行历史                                    |

`POST /v1/sessions` 请求字段：`workspacePath`（必填）、`workspaceIdentity?`、`mode?`、`model?`、
`thoughtLevel?`、`content?`。返回 `{ session, prompt?: { inputId } }`。

`POST /v1/sessions/:sessionId/messages` 请求字段：`workspacePath`（必填）、`workspaceIdentity?`、
`content`（必填非空）、`inputId?`。返回 `{ sessionId, inputId }`（HTTP 202）。

`POST /v1/sessions/:sessionId/model` 请求字段：`workspacePath`（必填）、`workspaceIdentity?`，以及
以下二选一：

- `modelSelection`: `{ providerId, modelId, options?: { reasoningLevel? } }`
- `model`: `providerId/modelId` 或 `providerId/modelId$<reasoningLevel>`，可配合 `thoughtLevel?`

返回 `{ ok: true, sessionId, configOptions }`，其中 `configOptions` 为切换后的权威配置列表。

`GET /v1/sessions/:sessionId` 返回 `{ session: ZCodeTaskSnapshot, running: boolean }`；
不存在返回 404。会话运行状态通过 task service 的 active task 集合判断，客户端可轮询直到 `running=false`。

`POST /v1/sessions/:sessionId/permissions` 请求字段：`workspacePath`（必填）、`workspaceIdentity?`、
`requestId`、`optionId`；后端从当前快照的 pending permission 选项解析真实 response 后回执。
`POST /v1/sessions/:sessionId/elicitations` 请求字段：`workspacePath`、`requestId`、
`action`（`accept | decline | cancel`）、可选 `content` 对象。

### 定时任务

定时任务复用 Desktop 既有 `AutomationService`、`desktopCronScheduler` 与 Window Host 派发链路，
本机 API 不新建调度器，也不持有第二份任务状态；写入后由现有 scheduler 轮询触发，桌面端退出后不会触发。
远程 workspace 定时任务当前不支持，`workspacePath` 仅指向本机工作区。

`POST /v1/automations` 请求字段：

- `workspacePath`（必填）、`workspaceIdentity?`
- `title`（必填非空）、`prompt`（必填非空）
- 调度：`cronExpr?`（五段 cron）、`relativeDelayMinutes?`（1-525600，一次性相对延迟）或
  `scheduleRule?`；后两者可省略 `cronExpr`，由服务层生成兼容 cron 表达式
- `modelSelection?` 或 `model?` + `thoughtLevel?`（二选一，语义同会话模型切换）
- `mode?`（权限模式）、`recurring?`（默认 true）、`maxRuns?`、`endAt?`

返回 `201 { automation }`。定时任务绑定到 `workspacePath`，每次触发由 Host 在该工作区创建新会话执行 prompt，
并继承所选模型/思考档位/权限模式。

`PATCH /v1/automations/:automationId`：请求体必须携带 `workspacePath`，且至少包含一个可修改字段：
`title`、`cronExpr`、`prompt`、`modelSelection`（可传 `null` 清空）、`mode`（可传 `null` 恢复工作区默认）、
`recurring`、`maxRuns`（可传 `null`）、`endAt`（可传 `null`）、`scheduleRule`（可传 `null` 恢复普通 cron）、
`scheduleEditedByUser`。返回 `{ automation }`；不存在或不属于该工作区返回 404。

`POST /v1/automations/:automationId/enabled` 请求字段：`workspacePath`、`workspaceIdentity?`、`enabled`（布尔）。
`POST /v1/automations/:automationId/restart` 请求字段：`workspacePath`、`workspaceIdentity?`。
`POST /v1/automations/:automationId/run` 请求字段：`workspacePath`、`workspaceIdentity?`；返回
`{ ok: true, automationId, status: "queued" | "duplicate" }`，立即派发复用当前 Host 的 manual run 链路。
`GET /v1/automations/:automationId/runs` 返回 `{ runs }`；`DELETE .../runs/:runId` 删除运行历史。

定时任务接口只支持创建新会话的定时任务，不暴露 `targetTaskId` 绑定已有会话、`intervalUnit`/`interval`
长间隔 carrier 或 `additionalDirectories`；需要长间隔时直接传 `scheduleRule`。

## 调用示例

```bash
# 读取 token 和动态端口
TOKEN=$(node -e "console.log(require(process.env.HOME + '/.zcode/v2/local-api.json').token)")
BASE=$(node -e "console.log(require(process.env.HOME + '/.zcode/v2/local-api.runtime.json').url)")

curl -H "Authorization: Bearer $TOKEN" "$BASE/v1/health"

curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"workspacePath":"D:/Workplace/Codes/ZCode","content":"总结当前仓库结构"}' \
  "$BASE/v1/sessions"

curl -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/sessions/<sessionId>?workspacePath=D:/Workplace/Codes/ZCode"

curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"workspacePath":"D:/Workplace/Codes/ZCode","content":"继续"}' \
  "$BASE/v1/sessions/<sessionId>/messages"

curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"workspacePath":"D:/Workplace/Codes/ZCode","model":"zai-standard-api/GLM-5.4","thoughtLevel":"max"}' \
  "$BASE/v1/sessions/<sessionId>/model"

# 创建每分钟触发的定时任务并查看运行历史
curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"workspacePath":"D:/Workplace/Codes/ZCode","title":"仓库巡检","prompt":"检查当前仓库状态","cronExpr":"* * * * *","mode":"guarded"}' \
  "$BASE/v1/automations"

curl -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/automations/<automationId>/runs?workspacePath=D:/Workplace/Codes/ZCode"
```

注意：`127.0.0.1` 同样必须携带 `Authorization: Bearer <token>`；没有 query/cookie 鉴权旁路。
`running=false` 表示当前轮次结束，可再次读取快照获取完整回复。

## 已支持与限制

已支持：会话列表与快照读取（含消息、运行态、待审批权限与提问）、创建会话并发送首条消息、
向已有会话发送文本消息、停止生成、模型与思考档位切换、权限选项审批、提问应答；
定时任务的创建/读取/修改/删除/启停/重启/立即运行与运行历史管理（同时可配置工作区、模型、
思考档位和权限模式）。

暂不提供：实时事件流（SSE/WebSocket，当前需轮询）、附件/图片消息、模型目录与账户登录管理、
会话重命名/删除/归档/置顶/分叉/导航、远程 workspace（SSH/WSL）定向路由；
`GET` 快照中的 `configOptions` 已列出当前可用模型与档位，可作为模型切换的输入来源。
定时任务不提供 `targetTaskId` 既有会话绑定、`intervalUnit`/`interval` carrier、远程 workspace 调度与
`additionalDirectories`；桌面端未运行时不会触发定时调度。

## 安全规则

- 使用常量时间比较 token；错误/缺失 token 在路由前返回 401。
- 请求体上限 1 MiB；非法 JSON 返回 400；未知路由 404；方法不匹配 405。
- 不返回 `Access-Control-Allow-Origin`，不写 token 或敏感正文到日志。
- 收到非 loopback/私网来源请求直接 403（即使绑定在 wildcard 地址）。

## 验收

- 单测覆盖：配置默认值/环境变量覆盖/非法公网地址拒绝；缺 token、错 token、query token 在
  `127.0.0.1` 上均 401；带正确 header 才可访问；路由校验与错误码；后端 create/list/get/send/cancel
  的 `web-remote-replayable` 语义和请求参数；定时任务路由参数校验与后端 `zcodeAgentService` 调用。
- 本地起服务使用 fake backend 实测真实 HTTP 请求；不依赖 Electron 或模型服务。
- 桌面开发版运行时验证：创建相对延迟定时任务后由现有 scheduler 自动触发并生成 run/session；
  验证立即运行、启停、修改、运行历史和删除。
