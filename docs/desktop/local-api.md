# Desktop Local REST API

桌面端暴露会话能力的本机 REST API，供本机其他 Agent/应用调用，后续可再封装为 MCP。

## 目标与边界

- 仅 Desktop main 进程提供；不是 `zcode --web`，不启动 Web/Server runtime，不提供浏览器页面。
- 调用复用当前桌面窗口唯一的 Window Host 服务面（`web-remote-replayable` attachment），
  不新建 Host、Agent runtime 或会话状态所有者。
- 默认监听 `127.0.0.1`（自动端口），也支持在配置中绑定私有局域网地址；拒绝公网绑定和公网来源。
- 不依赖 ZCode 账号登录、JWT、Relay V2 或设备注册。
- 所有请求（包括 `127.0.0.1` 和 `/v1/health`）必须携带 `Authorization: Bearer <token>`。
  禁止 query/cookie token 和无鉴权本机白名单。鉴权先于路由和方法校验，因此未授权 `OPTIONS` 也返回 401。
- 支持本机 workspace 与已登记远程 workspace（SSH/WSL/Docker/Server Source）会话管理：
  远程调用优先复用当前窗口已连接的 remote logical session；尚未打开时，在来源在线且能解析到远程
  项目的条件下，复用既有项目导航准备链路创建 mobile-only remote logical session（不新建 Host、
  不新建远程连接、不打开桌面 tab），再建立 remote scope attachment。来源离线或无法准备时返回
  503 `remote_workspace_unavailable`。
- 定时任务仍只支持本机 workspace；远程目标返回 400 `remote_workspace_unsupported`。

## 配置

默认配置文件：`{dataBaseDir}/.zcode/v2/local-api.json`，首次启动自动生成（POSIX 权限 0600）：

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
- Windows 下配置文件位于当前用户数据目录，依赖用户配置目录 ACL 隔离；不通过 POSIX chmod 表达权限。

## 状态与生命周期

- 配置与运行时文件由 Desktop main 的本地 API adapter 独占；Host 只提供既有服务。
- 每次 API 调用临时向当前窗口 Host 建立 attachment：
  - 本机 workspace 使用 `local` scope，调用结束立即释放。
  - 远程 workspace 先解析目标，再复用当前窗口已连接的 remote logical session；需要时经项目导航
    准备 mobile-only remote logical session，随后建立 `remote` scope attachment，调用结束立即释放。
    不创建新远程连接或 Agent runtime，会话状态仍由 Host/远端 runtime 唯一拥有。
- 窗口/Host 尚未就绪或应用退出时返回 503 / 停止监听；远程来源离线、未找到可准备项目或准备失败返回
  503 `remote_workspace_unavailable`。
- 无界面创建会话使用 `deferPersistenceUntilFirstPrompt`：空会话在首次输入接纳时统一持久化
  session 主记录，避免 `session_input` 外键早于主记录写入。携带 `idempotencyKey` 创建会话时改走
  V4 `createSession` 幂等命令与 Host 创建回执，重试复用同一会话。
- 请求不持久化会话状态；会话、任务和运行态仍由既有 Host/CLI runtime 唯一拥有。
- 外部客户端统一使用 `web-remote-replayable` 语义，不改变桌面 `desktop-continuous` 主链路。

## 通用协议约定

所有响应均为 JSON。成功响应为对应资源对象；失败统一为：

```json
{
  "error": {
    "code": "stable_code",
    "message": "human readable message",
    "details": { "optional": "structured recovery data" }
  }
}
```

稳定错误码与状态码：

| HTTP | code                                                                                    | 场景                                                                    |
| ---- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 400  | `invalid_request` / `invalid_json` / `invalid_body`                                     | 参数校验失败、未知字段、非法 JSON/JSON 非对象                           |
| 400  | `project_root_mismatch` / `project_workspace_missing`                                   | `workspacePath`/`workspaceIdentity` 不属于指定项目，或项目没有可用 root |
| 400  | `remote_workspace_unsupported`                                                          | 远程 workspace 不支持的操作（当前为定时任务）                           |
| 400  | `invalid_model`                                                                         | 模型选择/思考档位无法被 runtime 接受                                    |
| 401  | `unauthorized`                                                                          | 缺失或错误 Bearer token                                                 |
| 403  | `forbidden`                                                                             | 非 loopback/私网来源                                                    |
| 404  | `session_not_found`                                                                     | 会话不存在、已删除或不属于目标 workspace                                |
| 404  | `project_not_found` / `automation_not_found` / `automation_run_not_found` / `not_found` | 目标资源或路由不存在                                                    |
| 405  | `method_not_allowed`                                                                    | 路径存在但方法不支持；`OPTIONS` 始终拒绝 CORS 预检                      |
| 409  | `permission_not_found` / `elicitation_not_found`                                        | 待处理交互已结束或不存在                                                |
| 409  | `command_conflict` / `session_exists`                                                   | 幂等键被用于不同请求，或同名会话已存在                                  |
| 409  | `automation_not_failed`                                                                 | 仅允许重启 `failed` 状态的定时任务                                      |
| 409  | `automation_limit_reached`                                                              | 本机定时任务数量达到上限                                                |
| 413  | `payload_too_large`                                                                     | 请求体超过 1 MiB                                                        |
| 500  | `internal_error` / `session_prompt_failed`                                              | 未预期内部错误；创建会话后首条消息失败时 `details` 带 `sessionId`       |
| 503  | `service_unavailable`                                                                   | Host/运行时尚未就绪或不可用                                             |
| 503  | `remote_workspace_unavailable`                                                          | 远程 workspace 当前未连接或来源离线                                     |

- 5xx 响应正文不返回内部错误原文；详细原因只写入主进程日志。
- 请求体与查询参数均严格校验，出现未声明字段返回 400 `invalid_request`。
- 列表接口统一使用 `limit`（默认 200，最大 500；超限或非正整数返回 400）和 `cursor`（不透明游标）。
  响应返回 `nextCursor`（有下一页时）；游标非法返回 400 `invalid_request`。
- 所有需要 workspace 的接口都接受以下目标选择器（至少提供一个）：
  - `workspacePath`（可选 `workspaceIdentity`）
  - `projectId`
  - `workspaceIdentity`（远程 identity 可直接定位目标，路径从 identity 解析）
  - 同时提供时，`workspacePath` 与 `workspaceIdentity`/项目归属必须一致；只提供 `projectId` 时使用项目主目录。
  - 远程 identity 格式为 `remote:ssh:<host>:<port>:<username>:<posixPath>`、
    `remote:wsl:<distro>[:<user>]:<posixPath>` 等，必须使用统一解析器解析，不手写拼接。
- 本机 `workspacePath` 按 Host 路径规则规范化；Windows 下正斜杠/大小写变体在匹配现有项目 root 时
  会归一为项目保存的规范路径。远程路径按 POSIX 规则规范化，区分大小写；同一路径命中多个远端 Host
  时必须显式提供 `workspaceIdentity` 或 `projectId`，否则返回 400 `invalid_request`。
- `workspaceIdentity` 仍按 `workspaceIdentity.trim() || workspacePath` 参与身份隔离；远程目标返回的
  规范 `workspaceIdentity` 由已登记 `hostId` 与规范化远程 root 构造。

## REST 协议

| 方法与路径                                                                                 | 说明                                                                   |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `GET /v1/health`                                                                           | 健康检查                                                               |
| `GET /v1/projects?limit=...&cursor=...`                                                    | 列出本机与已登记远程未删除项目、主目录、root 状态与全部 roots          |
| `GET /v1/sessions?workspacePath=...\|projectId=...&limit=...&cursor=...`                   | 列出工作区任务/会话                                                    |
| `POST /v1/sessions`                                                                        | 创建会话；可携带 `content` 发送首条消息、`idempotencyKey` 保证重试幂等 |
| `GET /v1/sessions/:sessionId?workspacePath=...\|projectId=...&messageLimit=...&waitMs=...` | 读取快照、运行状态；可等待运行结束                                     |
| `POST /v1/sessions/:sessionId/messages`                                                    | 发送消息到已有会话（先恢复会话再提交）                                 |
| `POST /v1/sessions/:sessionId/cancel`                                                      | 停止当前生成；冷会话先恢复校验，缺失返回 404                           |
| `POST /v1/sessions/:sessionId/model`                                                       | 切换会话模型与思考档位                                                 |
| `POST /v1/sessions/:sessionId/permissions`                                                 | 应答快照中 `runtime.pendingPermissions` 的权限请求                     |
| `POST /v1/sessions/:sessionId/elicitations`                                                | 应答快照中 `runtime.pendingElicitations` 的提问请求                    |
| `GET /v1/automations?...&limit=...&cursor=...`                                             | 列出工作区定时任务                                                     |
| `POST /v1/automations`                                                                     | 创建定时任务                                                           |
| `GET /v1/automations/:automationId?...`                                                    | 读取定时任务                                                           |
| `PATCH /v1/automations/:automationId`                                                      | 修改定时任务                                                           |
| `DELETE /v1/automations/:automationId?...`                                                 | 删除定时任务                                                           |
| `POST /v1/automations/:automationId/enabled`                                               | 暂停/恢复定时任务                                                      |
| `POST /v1/automations/:automationId/restart`                                               | 重启失败定时任务（非 failed 返回 409）                                 |
| `POST /v1/automations/:automationId/run`                                                   | 立即运行定时任务，返回 `runId` 与同步派发得到的 `sessionId`            |
| `GET /v1/automations/:automationId/runs?...&limit=...&cursor=...`                          | 列出运行历史                                                           |
| `DELETE /v1/automations/:automationId/runs/:runId?...`                                     | 删除单条运行历史                                                       |

### 项目

`GET /v1/projects` 返回 `{ projects, nextCursor? }`，每项包含：

- `projectId`、`name`、`hostId`、`pinned`
- `workspacePath`：项目主目录；无 root 的空项目为 `null`
- `workspaceIdentity?`：远程项目主目录的规范 workspace identity（本机项目省略）
- `connectionStatus?`：远程 Host 当前连接投影 `online | connecting | offline`（本机项目省略）
- `primaryRootStatus?`：`available | missing | unavailable`（由 Host 只读探测）
- `roots`：`{ rootPath, isPrimary, position, workspaceIdentity? }[]`

项目集合与会话侧栏一致：本机项目直接来自 Host 项目服务；远程项目来自 Host 远程项目目录入口，
在线时使用远端项目服务实时快照，离线时回退目录缓存（`connectionStatus` 标记离线）。
客户端可先用 `projectId`、`workspaceIdentity` 或 `workspacePath` 列出/管理会话；远程 workspace
会话操作要求远程来源在线，首次调用会按解析到的项目通过现有项目导航链路准备 mobile-only logical
session 并建立 remote scope attachment。本接口只读，不接受远程凭据、不做独立重连或移动项目。

### 会话

`GET /v1/sessions` 返回 `{ sessions, nextCursor? }`，每条会话即 `ZCodeTaskMeta`，并附带可解析出的
`projectId?`。返回的 `taskId` 即会话 ID。

`POST /v1/sessions` 请求字段：

- 目标：`workspacePath?`、`workspaceIdentity?`、`projectId?`（至少一个）
- `mode?`、`content?`
- 模型：`modelSelection?`，或 `model?`（`providerId/modelId` 或 `providerId/modelId$<reasoningLevel>`）
  配合 `thoughtLevel?`
- `idempotencyKey?`：客户端生成的幂等键；相同键重试复用同一 `sessionId` 与首条输入。
  若相同键携带了冲突内容，返回 409 `command_conflict`。

`workspacePath`/`workspaceIdentity` 匹配现有未删除项目的任意 root 时写入对应 `projectId`。
本机会话走 local scope Host attachment；远程会话（SSH/WSL/Docker/Server）复用当前窗口已连接的
remote logical session，未打开时在来源在线且解析到远程项目时经项目导航准备 mobile-only session，
再走 remote scope attachment；不保存远程凭据，不新建 Host 或桌面 tab。
返回 `201 { session, prompt?: { inputId } }`，其中 `session` 带 `projectId?`。创建成功但首条消息失败时，
返回底层映射后的 4xx 或 500 `session_prompt_failed`，`error.details` 始终包含已生成的 `sessionId` 与
`inputId`，客户端可继续向该会话发送或在相同 `idempotencyKey` 下重试。

`GET /v1/sessions/:sessionId` 返回：

```json
{
  "session": { "meta": { "taskId": "...", "projectId": "..." }, "messages": [], "runtime": {} },
  "running": true,
  "state": "running"
}
```

- `state`：`running | waiting_for_user | completed | error | idle`。
- `running=true` 覆盖 Host active task、快照 `meta.status=running`、`runtime.activeTurnKind` 与待处理
  权限/提问；`waiting_for_user` 表示仍在等待用户应答。
- `messageLimit` 仅返回尾部消息窗口；`snapshot.history` 描述截断前消息总数。
- `waitMs`（0-30000）在 `state=running` 时长轮询等待本轮结束；进入 `waiting_for_user`、终态或超时立即返回。
- `session.configOptions` 是模型/模式/思考档位的权威投影；`session.meta.mode/model` 是持久化提示。
- 不存在、已删除或跨 workspace 的会话返回 404 `session_not_found`。

`POST /v1/sessions/:sessionId/messages` 请求字段：目标、`content`（必填非空）、`inputId?`。
返回 `202 { sessionId, inputId, accepted: true }`。相同 `inputId` 与相同内容重试幂等；不同内容复用
`inputId` 返回 409 `command_conflict`。

`POST /v1/sessions/:sessionId/cancel` 请求字段：目标。返回 `200 { ok: true, sessionId }`。

`POST /v1/sessions/:sessionId/model` 请求字段：目标，以及以下二选一：

- `modelSelection`: `{ providerId, modelId, options?: { reasoningLevel? } }`
- `model`: `providerId/modelId` 或 `providerId/modelId$<reasoningLevel>`，可配合 `thoughtLevel?`

返回 `{ ok: true, sessionId, configOptions }`。无法被 runtime 接受的模型/档位返回 400 `invalid_model`。

`POST /v1/sessions/:sessionId/permissions` 请求字段：目标、`requestId`、`optionId`。
后端从当前快照的 pending permission 选项解析真实 response 后回执；不存在或已处理返回 409
`permission_not_found`。

`POST /v1/sessions/:sessionId/elicitations` 请求字段：目标、`requestId`、`action`
（`accept | decline | cancel`）、可选 `content`。先校验当前快照的 `pendingElicitations`，支持冷会话恢复；
不存在或已处理返回 409 `elicitation_not_found`。`content` 为 AskUserQuestion/plan approval 的规范结构：

```json
{
  "answers": { "<问题文本>": "答案" },
  "annotations": { "<问题文本>": { "preview": "...", "notes": "..." } }
}
```

- `answers` 的值可为字符串或字符串数组（多选）；`annotations` 的值只能包含 `preview`/`notes` 字符串。
- 兼容字段：`answer`（单题答案）、`answer_<index>`（按题号答案）。
- 其他字段拒绝 400 `invalid_request`。

### 定时任务

定时任务复用 Desktop 既有 `AutomationService`、`desktopCronScheduler` 与 Window Host 派发链路，
本机 API 不新建调度器，也不持有第二份任务状态；写入后由现有 scheduler 轮询触发，桌面端退出后不会触发。
远程 workspace 定时任务不支持，远程目标明确返回 400 `remote_workspace_unsupported`。

`POST /v1/automations` 请求字段：

- 目标选择器（`workspacePath?`/`workspaceIdentity?`/`projectId?`）
- `title`（必填非空）、`prompt`（必填非空）
- 调度：`cronExpr?`（五段 cron）、`relativeDelayMinutes?`（1-525600，一次性相对延迟）或
  `scheduleRule?`；三者至少提供一个。`relativeDelayMinutes` 未显式传 `recurring` 时默认 `recurring=false`；
  与 `recurring=true`、`maxRuns`、`scheduleRule` 同时提交返回 400。
- `scheduleRule` 的 `anchorAt` 可由服务端基于真实时间覆盖；客户端省略时按当前时间生成。
- 模型：`modelSelection?` 或 `model?` + `thoughtLevel?`（二选一，语义同会话模型切换）
- `mode?`（权限模式）、`recurring?`（默认 true）、`maxRuns?`、`endAt?`

返回 `201 { automation }`。`workspacePath` 匹配本机现有未删除项目的任意 root 时写入对应 `projectId`；
只传 `projectId` 时使用项目主目录。后续派发的新会话继承 `projectId`、模型/思考档位/权限模式。

`PATCH /v1/automations/:automationId`：请求体必须携带目标选择器，且至少包含一个可修改字段：
`title`、`cronExpr`、`prompt`、`modelSelection`（可传 `null` 清空）、`mode`（可传 `null` 恢复工作区默认）、
`recurring`、`maxRuns`（可传 `null`）、`endAt`（可传 `null`）、`scheduleRule`（可传 `null` 恢复普通 cron）、
`scheduleEditedByUser`。返回 `{ automation }`；不存在或不属于该 workspace 返回 404。

`POST /v1/automations/:automationId/enabled` 请求字段：目标、`enabled`（布尔）。
`POST /v1/automations/:automationId/restart` 请求字段：目标；仅 `lifecycleStatus=failed` 返回 200，
其他状态返回 409 `automation_not_failed`。

`POST /v1/automations/:automationId/run` 请求字段：目标；返回：

```json
{
  "ok": true,
  "automationId": "auto-1",
  "status": "queued",
  "runId": "auto-1:manual:...",
  "sessionId": "sess_..."
}
```

- `status`：`queued | duplicate`；重复触发返回 200 `duplicate`。
- `runId` 一定返回；`sessionId` 在同步派发成功时返回，否则可由 `GET .../runs` 对应 run 的 `sessionId` 获取。

`GET /v1/automations/:automationId/runs` 返回 `{ runs, nextCursor? }`；`DELETE .../runs/:runId` 删除运行历史。

定时任务接口只支持创建新会话的定时任务，不暴露 `targetTaskId` 绑定已有会话、`intervalUnit`/`interval`
长间隔 carrier 或 `additionalDirectories`；需要长间隔时直接传 `scheduleRule`。

## 调用示例

```bash
# 读取 token 和动态端口（跨平台：使用 Node os.homedir）
TOKEN=$(node -e "const fs=require('fs'),p=require('path'),os=require('os');console.log(JSON.parse(fs.readFileSync(p.join(os.homedir(),'.zcode/v2/local-api.json'),'utf8')).token)")
BASE=$(node -e "const fs=require('fs'),p=require('path'),os=require('os');console.log(JSON.parse(fs.readFileSync(p.join(os.homedir(),'.zcode/v2/local-api.runtime.json'),'utf8')).url)")

curl -H "Authorization: Bearer $TOKEN" "$BASE/v1/health"

# 列出本机项目，取 projectId / 主目录 / roots 状态
curl -H "Authorization: Bearer $TOKEN" "$BASE/v1/projects"

# 按项目列出会话（返回的 taskId 即会话 ID）
curl -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/sessions?projectId=<projectId>&limit=50"

# 按项目创建会话（idempotencyKey 让重试复用同一会话）
curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<projectId>","content":"总结当前仓库结构","idempotencyKey":"job-2026-0001"}' \
  "$BASE/v1/sessions"

# 读取会话；waitMs 可等待本轮运行结束（进入等待用户应答时立即返回）
curl -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/sessions/<sessionId>?projectId=<projectId>&messageLimit=50&waitMs=10000"

curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<projectId>","content":"继续","inputId":"followup-0001"}' \
  "$BASE/v1/sessions/<sessionId>/messages"

curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<projectId>","model":"zai-standard-api/GLM-5.4","thoughtLevel":"max"}' \
  "$BASE/v1/sessions/<sessionId>/model"

# 创建一次性相对延迟定时任务并追踪触发会话
curl -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<projectId>","title":"仓库巡检","prompt":"检查当前仓库状态","relativeDelayMinutes":5,"mode":"guarded"}' \
  "$BASE/v1/automations"

curl -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/automations/<automationId>/runs?projectId=<projectId>&limit=20"
```

注意：`127.0.0.1` 同样必须携带 `Authorization: Bearer <token>`；没有 query/cookie 鉴权旁路。
`running=false` 表示当前轮次结束，可再次读取快照获取完整回复。

## 已支持与限制

已支持：本机与已登记远程项目列表/目录状态读取；本机与远程 workspace（SSH/WSL/Docker/Server）
会话列表/快照/运行状态与长轮询等待；创建会话（含幂等键）并发送首条消息、向已有会话发送文本消息、
停止生成、模型与思考档位切换、权限选项审批、提问应答（含多题答案结构）；
本机定时任务的创建/读取/修改/删除/启停/重启/立即运行与运行历史管理（可配置项目、模型、思考档位和权限模式）。

暂不提供：实时事件流（SSE/WebSocket，当前使用快照轮询与 `waitMs` 长轮询）、附件/图片消息、
模型目录与账户登录管理、会话重命名/删除/归档/置顶/分叉/导航、远程连接凭据管理/独立重连 UI 与远程项目写入；
远程 workspace 会话管理依赖远程来源在线并复用项目导航准备路径，离线和准备失败返回
503 `remote_workspace_unavailable`。
`GET` 快照中的 `configOptions` 已列出当前可用模型与档位，可作为模型切换的输入来源。
定时任务不提供 `targetTaskId` 既有会话绑定、`intervalUnit`/`interval` carrier、远程 workspace 调度与
`additionalDirectories`；桌面端未运行时不会触发定时调度。

## 安全规则

- 使用常量时间比较 token；错误/缺失 token 在路由和方法校验前返回 401。
- 请求体上限 1 MiB；非法 JSON 返回 400；未知路由 404；方法不匹配 405；未知字段 400。
- 不返回 `Access-Control-Allow-Origin`，不写 token 或敏感正文到日志；5xx 不向调用方透传内部错误原文。
- 收到非 loopback/私网来源请求直接 403（即使绑定在 wildcard 地址）。
- 单一静态 Bearer token 拥有当前本机 API 全部权限；暂不提供按工具/调用方分权与审计日志。

## 验收

- 单测覆盖：配置默认值/环境变量覆盖/非法公网地址拒绝；缺 token、错 token、query token 在
  `127.0.0.1` 上均 401；带正确 header 才可访问；路由校验、严格字段校验、分页游标与错误码；
  后端 create/list/get/send/cancel 的 `web-remote-replayable` 语义和请求参数；定时任务路由参数校验、
  创建默认一次性相对延迟、`runId/sessionId` 返回与 `restart` 状态校验；后端 `zcodeAgentService` 调用。
- 工作区与项目：本机 `workspacePath` 规范化、项目 root 匹配（含 Windows 正斜杠/大小写）、`projectId`
  选择器、`project_root_mismatch`；远程 identity 解析、远程项目目录/离线缓存投影、同路径多 Host 歧义拒绝；
  会话接口在远程目标下复用 remote scope Host attachment，未连接/离线返回 503 `remote_workspace_unavailable`；
  定时任务远程目标返回 400 `remote_workspace_unsupported`；会话列表与快照附带准确 `projectId`。
- 错误映射：真实服务异常中 `project.session-lineage-invalid` / `proto.sessionNotFound` 映射 404，
  `proto.commandConflict` 映射 409，校验类模型错误映射 400，未知 5xx 只返回通用错误。
- 幂等与恢复：`idempotencyKey` 创建重试复用同一 session；首条消息失败返回 `details.sessionId`；
  未知/已处理 elicitation 返回 409；冷会话取消/提问先恢复校验。
- 本地起服务使用 fake backend 实测真实 HTTP 请求；不依赖 Electron 或模型服务。
- 桌面开发版运行时验证：项目列表、会话列表/快照、创建/复用会话、模型切换、权限审批、问答、
  定时任务创建与 scheduler 自动触发、立即运行、启停、重启、修改、运行历史和删除；测试尽量复用已有会话。
- 远程 workspace 验证：远程来源在线时通过 `projectId` 或 `workspaceIdentity` 复用或按需准备
  mobile-only remote logical session，再建立 remote scope attachment 读取会话、发送/停止、模型切换与
  权限/提问应答；来源离线或无法准备时稳定返回 503。
